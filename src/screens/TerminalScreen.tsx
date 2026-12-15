import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { WebView } from 'react-native-webview'

import AppHeader from '../components/AppHeader'
import { useTheme } from '../contexts/ThemeContext'
import { useI18n } from '../contexts/I18nContext'
import { useLlm } from '../contexts/LlmContext'
import { useServer } from '../contexts/ServerContext'
import { ensureAgentInstalled, writeAgentConfig } from '../services/vm/ensureAgent'
import { syncDeviceBridgeToGuest } from '../services/device/deviceBridge'
import {
  buildShellCommand,
  startVmShell,
  stopVmShell,
  subscribeVmShellOutput,
  writeVmShellInput,
} from '../services/vm/VmBridge'
import {
  getCanvasHistory,
  pushCanvasCommand,
  subscribeBrowser,
  subscribeCanvas,
  takePendingBrowserRequest,
} from '../services/display/displayBus'
import { normalizeBrowserUrl } from '../services/display/browserUrl'
import { CANVAS_HTML } from '../services/display/canvasHtml'

type TerminalMode = 'agent' | 'linux'
type SessionMode = TerminalMode | 'canvas' | 'browser'

/**
 * 终端 / 画板 / 浏览器。
 *
 * - 智能体 / Linux：xterm.js（WebView）+ 虚拟机里的 pty（`script(1)`）。
 *   智能体是整行输入（原生 TextInput），Linux 是逐键输入。
 * - 画板：一个 1000×1600 逻辑坐标的 canvas，人可以手绘；智能体/虚拟机可以
 *   通过设备能力桥下发绘图、文字、图片、HTML 指令，相当于一个显示器。
 * - 浏览器：内置 WebView 浏览器，可打开网页应用、上网；智能体也能让它打开地址。
 */
export default function TerminalScreen({ navigation }: { navigation: any }) {
  const { theme } = useTheme()
  const { t } = useI18n()
  const { agentModel } = useLlm()
  const server = useServer()
  const colors = theme.colors
  const { width, height } = useWindowDimensions()

  const [mode, setMode] = useState<SessionMode>('agent')
  const [termMode, setTermMode] = useState<TerminalMode>('agent')
  const [epoch, setEpoch] = useState(0)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [line, setLine] = useState('')
  const [visitedCanvas, setVisitedCanvas] = useState(false)
  const [visitedBrowser, setVisitedBrowser] = useState(false)

  // Browser state
  const [browserUrl, setBrowserUrl] = useState('')
  const [browserTarget, setBrowserTarget] = useState('')
  const [browserCanGoBack, setBrowserCanGoBack] = useState(false)
  const [browserCanGoForward, setBrowserCanGoForward] = useState(false)
  const [browserLoading, setBrowserLoading] = useState(false)

  const termRef = useRef<WebView | null>(null)
  const canvasRef = useRef<WebView | null>(null)
  const browserRef = useRef<WebView | null>(null)
  const canvasReadyRef = useRef(false)
  const colsRef = useRef(80)
  const rowsRef = useRef(24)
  const startedRef = useRef(false)

  const cols = Math.max(40, Math.floor((width - 12) / 7.2))
  const rows = Math.max(12, Math.floor((height - (termMode === 'agent' ? 320 : 260)) / 16))

  useEffect(() => {
    colsRef.current = cols
    rowsRef.current = rows
  }, [cols, rows])

  const injectTerm = useCallback((js: string) => {
    termRef.current?.injectJavaScript(`${js}; true;`)
  }, [])
  const injectCanvas = useCallback((js: string) => {
    canvasRef.current?.injectJavaScript(`${js}; true;`)
  }, [])

  const startSession = useCallback(async (nextMode: TerminalMode) => {
    setReady(false)
    setError(null)
    await stopVmShell().catch(() => {})
    // 无论进智能体还是 Linux 会话，都确保 agent 资产（含 mlm-device CLI）
    // 与设备能力桥配置已就位，VM shell 里可以直接用 mlm-device。
    await ensureAgentInstalled().catch(() => {})
    await syncDeviceBridgeToGuest().catch(() => {})
    if (nextMode === 'agent') {
      // 终端里的 agent 用的是 8889 上的推理服务，先确保它在跑。
      if (!server.state.isRunning) {
        await server.startServer().catch(() => {})
      }
      // 写入当前模型/密钥，REPL 启动时读一次 config.json。
      await writeAgentConfig(agentModel).catch(() => {})
    }
    const ok = await startVmShell(
      buildShellCommand({ mode: nextMode, cols: colsRef.current, rows: rowsRef.current }),
    )
    setReady(ok)
    if (!ok) setError(t.vm.terminalStartFailed)
    // Direct keystrokes only for the Linux session.
    injectTerm(`window.mlmSetStdin && window.mlmSetStdin(${nextMode === 'linux'})`)
  }, [agentModel, injectTerm, server, t])

  // 终端 pty 输出 -> xterm
  useEffect(() => {
    const unsubscribe = subscribeVmShellOutput(chunk => {
      injectTerm(`window.mlmWrite && window.mlmWrite(${JSON.stringify(chunk)})`)
    })
    return () => {
      unsubscribe()
      stopVmShell().catch(() => {})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 画板指令总线（来自智能体/虚拟机，以及手绘记录）-> canvas WebView
  useEffect(() => {
    const unsubscribe = subscribeCanvas(cmd => {
      if (canvasReadyRef.current) {
        injectCanvas(`window.mlmCanvasCommand && window.mlmCanvasCommand(${JSON.stringify(cmd)})`)
      }
    })
    return unsubscribe
  }, [injectCanvas])

  // 浏览器指令总线：智能体要求打开某个地址时，切到浏览器标签并加载
  useEffect(() => {
    const unsubscribe = subscribeBrowser(url => {
      const normalized = normalizeBrowserUrl(url)
      if (!normalized) return
      setVisitedBrowser(true)
      setBrowserUrl(normalized)
      setBrowserTarget(normalized)
      setMode('browser')
    })
    return unsubscribe
  }, [])

  // 终端页打开时，如果之前智能体请求过打开浏览器，直接进入浏览器标签
  useEffect(() => {
    const pending = takePendingBrowserRequest()
    if (pending) {
      const normalized = normalizeBrowserUrl(pending.url)
      if (normalized) {
        setVisitedBrowser(true)
        setBrowserUrl(normalized)
        setBrowserTarget(normalized)
        setMode('browser')
      }
    }
  }, [])

  const onTermMessage = useCallback(async (event: any) => {
    let message: any
    try {
      message = JSON.parse(event.nativeEvent.data)
    } catch {
      return
    }
    if (message.type === 'input' && typeof message.data === 'string') {
      await writeVmShellInput(message.data)
      return
    }
    if (message.type === 'resize' && message.cols && message.rows) {
      colsRef.current = message.cols
      rowsRef.current = message.rows
      if (termMode === 'linux') {
        await writeVmShellInput(`stty rows ${message.rows} cols ${message.cols}\n`)
      }
      return
    }
    if (message.type === 'ready' && !startedRef.current) {
      startedRef.current = true
      await startSession(termMode)
    }
  }, [termMode, startSession])

  const onCanvasMessage = useCallback((event: any) => {
    let message: any
    try {
      message = JSON.parse(event.nativeEvent.data)
    } catch {
      return
    }
    if (message.type === 'ready') {
      canvasReadyRef.current = true
      // 重放历史：切走再回来 / 页面重建后内容不丢
      for (const cmd of getCanvasHistory()) {
        injectCanvas(`window.mlmCanvasCommand && window.mlmCanvasCommand(${JSON.stringify(cmd)})`)
      }
    } else if (message.type === 'drawn' && message.cmd) {
      pushCanvasCommand(message.cmd)
    }
  }, [injectCanvas])

  const switchMode = useCallback((nextMode: SessionMode) => {
    if (nextMode === mode) return
    if (nextMode === 'agent' || nextMode === 'linux') {
      setMode(nextMode)
      if (nextMode !== termMode) {
        setTermMode(nextMode)
        setLine('')
        // Remounting xterm gives a fresh buffer + focus for the new session.
        startedRef.current = false
        setEpoch(value => value + 1)
      }
      return
    }
    if (nextMode === 'canvas') {
      setVisitedCanvas(true)
      setMode('canvas')
      return
    }
    setVisitedBrowser(true)
    setMode('browser')
  }, [mode, termMode])

  const restartTerminal = useCallback(() => {
    startedRef.current = false
    setEpoch(value => value + 1)
  }, [])

  const submitLine = useCallback(async () => {
    const text = line
    setLine('')
    if (!ready) return
    await writeVmShellInput(`${text}\n`)
  }, [line, ready])

  const submitBrowser = useCallback(() => {
    const normalized = normalizeBrowserUrl(browserUrl)
    if (!normalized) return
    setBrowserUrl(normalized)
    if (normalized === browserTarget) {
      browserRef.current?.reload()
    } else {
      setBrowserTarget(normalized)
    }
  }, [browserUrl, browserTarget])

  const showLineInput = mode === 'agent'
  const isTerminal = mode === 'agent' || mode === 'linux'

  const modes: { value: SessionMode; label: string }[] = [
    { value: 'agent', label: t.vm.terminalAgent },
    { value: 'linux', label: t.vm.terminalLinux },
    { value: 'canvas', label: t.vm.terminalCanvas },
    { value: 'browser', label: t.vm.terminalBrowser },
  ]

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: '#000' }]} edges={['bottom']}>
      <AppHeader title={t.vm.terminal} showBackButton onBackPress={() => navigation.goBack()} />

      <KeyboardAvoidingView style={styles.flex} behavior="padding" keyboardVerticalOffset={0}>
        <View style={[styles.modeRow, { borderBottomColor: '#222' }]}>
          {modes.map(item => {
            const active = mode === item.value
            return (
              <TouchableOpacity
                key={item.value}
                style={[
                  styles.modeChip,
                  { borderColor: active ? colors.primary : '#444', backgroundColor: active ? colors.primary : 'transparent' },
                ]}
                onPress={() => switchMode(item.value)}
              >
                <Text style={[styles.modeText, { color: active ? '#fff' : '#9aa0a6' }]}>
                  {item.label}
                </Text>
              </TouchableOpacity>
            )
          })}
          <View style={styles.modeSpacer} />
          {isTerminal && (
            <TouchableOpacity onPress={restartTerminal} style={styles.modeChip}>
              <Text style={[styles.modeText, { color: colors.primary }]}>{t.vm.terminalRestart}</Text>
            </TouchableOpacity>
          )}
        </View>

        <View style={styles.termWrap}>
          {/* 终端：始终挂载，切到画板/浏览器时隐藏，pty 会话继续运行 */}
          <View style={[StyleSheet.absoluteFill, { display: isTerminal ? 'flex' : 'none' }]}>
            <WebView
              key={`${termMode}-${epoch}`}
              ref={termRef}
              source={{ uri: `file:///android_asset/terminal/index.html?cols=${cols}&rows=${rows}` }}
              originWhitelist={['*']}
              allowFileAccess
              allowFileAccessFromFileURLs
              allowUniversalAccessFromFileURLs
              javaScriptEnabled
              domStorageEnabled
              onMessage={onTermMessage}
              onLoadEnd={() => injectTerm('window.mlmFocus && window.mlmFocus()')}
              style={styles.web}
              containerStyle={styles.web}
            />
            {!ready && (
              <View style={styles.overlay} pointerEvents="none">
                <ActivityIndicator color="#22c55e" />
                <Text style={styles.overlayText}>{error || t.vm.terminalStarting}</Text>
              </View>
            )}
          </View>

          {/* 画板 */}
          {visitedCanvas && (
            <View
              style={[
                StyleSheet.absoluteFill,
                { display: mode === 'canvas' ? 'flex' : 'none', backgroundColor: '#fff' },
              ]}
            >
              <WebView
                ref={canvasRef}
                source={{ html: CANVAS_HTML }}
                originWhitelist={['*']}
                allowFileAccess
                allowFileAccessFromFileURLs
                allowUniversalAccessFromFileURLs
                javaScriptEnabled
                domStorageEnabled
                onMessage={onCanvasMessage}
                style={styles.web}
                containerStyle={styles.web}
              />
            </View>
          )}

          {/* 浏览器 */}
          {visitedBrowser && (
            <View
              style={[
                styles.flex,
                { display: mode === 'browser' ? 'flex' : 'none', backgroundColor: '#111' },
              ]}
            >
              <View style={styles.browserBar}>
                <TouchableOpacity
                  style={styles.browserBtn}
                  onPress={() => browserRef.current?.goBack()}
                  disabled={!browserCanGoBack}
                >
                  <Text style={[styles.browserBtnText, { opacity: browserCanGoBack ? 1 : 0.35 }]}>‹</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.browserBtn}
                  onPress={() => browserRef.current?.goForward()}
                  disabled={!browserCanGoForward}
                >
                  <Text style={[styles.browserBtnText, { opacity: browserCanGoForward ? 1 : 0.35 }]}>›</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.browserBtn}
                  onPress={() => browserRef.current?.reload()}
                  disabled={!browserTarget}
                >
                  <Text style={styles.browserBtnText}>⟳</Text>
                </TouchableOpacity>
                <TextInput
                  style={styles.browserInput}
                  value={browserUrl}
                  onChangeText={setBrowserUrl}
                  placeholder={t.vm.browserPlaceholder}
                  placeholderTextColor="#777"
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  returnKeyType="go"
                  onSubmitEditing={submitBrowser}
                />
                <TouchableOpacity style={styles.browserGo} onPress={submitBrowser}>
                  <Text style={styles.browserGoText}>{t.vm.browserGo}</Text>
                </TouchableOpacity>
              </View>
              {browserLoading && (
                <View style={styles.browserLoading}>
                  <ActivityIndicator size="small" color="#22c55e" />
                </View>
              )}
              {browserTarget ? (
                <WebView
                  ref={browserRef}
                  source={{ uri: browserTarget }}
                  originWhitelist={['*']}
                  javaScriptEnabled
                  domStorageEnabled
                  allowsBackForwardNavigationGestures
                  setSupportMultipleWindows={false}
                  onLoadStart={() => setBrowserLoading(true)}
                  onLoadEnd={() => setBrowserLoading(false)}
                  onNavigationStateChange={(navState: any) => {
                    setBrowserCanGoBack(!!navState.canGoBack)
                    setBrowserCanGoForward(!!navState.canGoForward)
                    if (navState.url && navState.url !== 'about:blank') {
                      setBrowserUrl(prev => (prev === navState.url ? prev : navState.url))
                    }
                  }}
                  style={styles.web}
                  containerStyle={styles.web}
                />
              ) : (
                <View style={styles.browserEmpty}>
                  <Text style={styles.browserEmptyTitle}>{t.vm.browserEmptyTitle}</Text>
                  <Text style={styles.browserEmptyText}>{t.vm.browserEmptyHint}</Text>
                </View>
              )}
            </View>
          )}
        </View>

        {showLineInput && (
          <View style={[styles.inputRow, { borderTopColor: '#222' }]}>
            <Text style={styles.prompt}>›</Text>
            <TextInput
              style={styles.input}
              value={line}
              onChangeText={setLine}
              placeholder={t.vm.terminalLinePlaceholder}
              placeholderTextColor="#666"
              autoCapitalize="none"
              autoCorrect={false}
              multiline
              blurOnSubmit={false}
              onSubmitEditing={submitLine}
              editable={ready}
            />
            <TouchableOpacity
              style={[styles.sendBtn, { backgroundColor: ready ? '#22c55e' : '#333' }]}
              onPress={submitLine}
              disabled={!ready}
            >
              <Text style={styles.sendText}>↵</Text>
            </TouchableOpacity>
          </View>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  flex: { flex: 1 },
  modeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderBottomWidth: 1,
  },
  modeChip: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 4 },
  modeText: { fontSize: 12, fontWeight: '600' },
  modeSpacer: { flex: 1 },
  termWrap: { flex: 1, backgroundColor: '#000' },
  web: { flex: 1, backgroundColor: '#000' },
  overlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    backgroundColor: '#000',
  },
  overlayText: { color: '#888', fontSize: 12 },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    borderTopWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
    gap: 8,
  },
  prompt: { color: '#22c55e', fontFamily: 'monospace', fontSize: 15, paddingBottom: 4 },
  input: {
    flex: 1,
    color: '#e8eaed',
    fontSize: 13,
    fontFamily: 'monospace',
    maxHeight: 96,
    paddingVertical: 4,
  },
  sendBtn: { width: 34, height: 30, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  sendText: { color: '#000', fontSize: 15, fontWeight: '700' },
  browserBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 6,
    backgroundColor: '#1b1b1b',
    borderBottomWidth: 1,
    borderBottomColor: '#2a2a2a',
  },
  browserBtn: { width: 28, height: 32, alignItems: 'center', justifyContent: 'center' },
  browserBtnText: { color: '#e8eaed', fontSize: 20, fontWeight: '600' },
  browserInput: {
    flex: 1,
    color: '#e8eaed',
    backgroundColor: '#2a2a2a',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 13,
  },
  browserGo: {
    backgroundColor: '#22c55e',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  browserGoText: { color: '#000', fontSize: 12, fontWeight: '700' },
  browserLoading: {
    position: 'absolute',
    top: 52,
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 5,
  },
  browserEmpty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 8 },
  browserEmptyTitle: { color: '#e8eaed', fontSize: 16, fontWeight: '600' },
  browserEmptyText: { color: '#888', fontSize: 12, textAlign: 'center', lineHeight: 18 },
})

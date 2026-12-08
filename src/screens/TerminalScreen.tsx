import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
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
import { ensureAgentRunning } from '../services/vm/ensureAgent'
import {
  buildShellCommand,
  startVmShell,
  stopVmProcess,
  stopVmShell,
  subscribeVmShellOutput,
  writeVmShellInput,
} from '../services/vm/VmBridge'

type SessionMode = 'agent' | 'linux'

/**
 * Terminal for the guest.
 *
 * xterm.js (in a WebView) renders the output; the pty comes from `script(1)`
 * inside the VM. Input differs per session because the two programs do:
 *
 *  - Linux: keystrokes go straight to the pty (readline, vim, htop…).
 *  - Agent: the REPL reads whole lines in canonical mode, and the kernel's
 *    canonical erase cannot delete double-width CJK glyphs, so typing is done
 *    in a native TextInput and submitted line by line.
 */
export default function TerminalScreen({ navigation }: { navigation: any }) {
  const { theme } = useTheme()
  const { t } = useI18n()
  const { agentModel } = useLlm()
  const server = useServer()
  const colors = theme.colors
  const { width, height } = useWindowDimensions()

  const [mode, setMode] = useState<SessionMode>('agent')
  const [epoch, setEpoch] = useState(0)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [line, setLine] = useState('')
  const webRef = useRef<WebView | null>(null)
  const colsRef = useRef(80)
  const rowsRef = useRef(24)
  const startedRef = useRef(false)

  const cols = Math.max(40, Math.floor((width - 12) / 7.2))
  const rows = Math.max(12, Math.floor((height - (mode === 'agent' ? 320 : 260)) / 16))

  useEffect(() => {
    colsRef.current = cols
    rowsRef.current = rows
  }, [cols, rows])

  const inject = useCallback((js: string) => {
    webRef.current?.injectJavaScript(`${js}; true;`)
  }, [])

  const startSession = useCallback(async (nextMode: SessionMode) => {
    setReady(false)
    setError(null)
    await stopVmShell().catch(() => {})
    if (nextMode === 'agent') {
      // The REPL calls mLm's own OpenAI-compatible server, so it must be up.
      if (!server.state.isRunning) {
        await server.startServer().catch(() => {})
      }
      // `zeroclaw agent` needs exclusive ownership of the config state.
      await stopVmProcess().catch(() => {})
      await new Promise(resolve => setTimeout(resolve, 400))
    }
    const ok = await startVmShell(
      buildShellCommand({ mode: nextMode, cols: colsRef.current, rows: rowsRef.current }),
    )
    setReady(ok)
    if (!ok) setError(t.vm.terminalStartFailed)
    // Direct keystrokes only for the Linux session.
    inject(`window.mlmSetStdin && window.mlmSetStdin(${nextMode === 'linux'})`)
  }, [inject, server, t])

  useEffect(() => {
    const unsubscribe = subscribeVmShellOutput(chunk => {
      inject(`window.mlmWrite && window.mlmWrite(${JSON.stringify(chunk)})`)
    })
    return () => {
      unsubscribe()
      stopVmShell().catch(() => {})
      ensureAgentRunning(agentModel).catch(() => {})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const onMessage = useCallback(async (event: any) => {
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
      if (mode === 'linux') {
        await writeVmShellInput(`stty rows ${message.rows} cols ${message.cols}\n`)
      }
      return
    }
    if (message.type === 'ready' && !startedRef.current) {
      startedRef.current = true
      await startSession(mode)
    }
  }, [mode, startSession])

  const switchMode = useCallback(async (nextMode: SessionMode) => {
    if (nextMode === mode) return
    setMode(nextMode)
    setLine('')
    if (mode === 'agent') {
      ensureAgentRunning(agentModel).catch(() => {})
    }
    // Remounting the WebView gives a fresh xterm (clean buffer + focus) instead
    // of trying to reset a live one, which used to leave an unfocused terminal
    // that swallowed every keystroke.
    startedRef.current = false
    setEpoch(value => value + 1)
  }, [agentModel, mode])

  const restart = useCallback(async () => {
    startedRef.current = false
    setEpoch(value => value + 1)
  }, [])

  const submitLine = useCallback(async () => {
    const text = line
    setLine('')
    if (!ready) return
    await writeVmShellInput(`${text}\n`)
  }, [line, ready])

  const showLineInput = mode === 'agent'

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: '#000' }]} edges={['bottom']}>
      <AppHeader title={t.vm.terminal} showBackButton onBackPress={() => navigation.goBack()} />

      <KeyboardAvoidingView style={styles.flex} behavior="padding" keyboardVerticalOffset={0}>
      <View style={[styles.modeRow, { borderBottomColor: '#222' }]}>
        {(['agent', 'linux'] as SessionMode[]).map(value => {
          const active = mode === value
          return (
            <TouchableOpacity
              key={value}
              style={[
                styles.modeChip,
                { borderColor: active ? colors.primary : '#444', backgroundColor: active ? colors.primary : 'transparent' },
              ]}
              onPress={() => switchMode(value)}
            >
              <Text style={[styles.modeText, { color: active ? '#fff' : '#9aa0a6' }]}>
                {value === 'agent' ? t.vm.terminalAgent : t.vm.terminalLinux}
              </Text>
            </TouchableOpacity>
          )
        })}
        <View style={styles.modeSpacer} />
        <TouchableOpacity onPress={restart} style={styles.modeChip}>
          <Text style={[styles.modeText, { color: colors.primary }]}>{t.vm.terminalRestart}</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.termWrap}>
        <WebView
          key={`${mode}-${epoch}`}
          ref={webRef}
          source={{ uri: `file:///android_asset/terminal/index.html?cols=${cols}&rows=${rows}` }}
          originWhitelist={['*']}
          allowFileAccess
          allowFileAccessFromFileURLs
          allowUniversalAccessFromFileURLs
          javaScriptEnabled
          domStorageEnabled
          onMessage={onMessage}
          onLoadEnd={() => inject('window.mlmFocus && window.mlmFocus()')}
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
})
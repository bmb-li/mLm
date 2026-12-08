import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { WebView } from 'react-native-webview'

import AppHeader from '../components/AppHeader'
import { useTheme } from '../contexts/ThemeContext'
import { useI18n } from '../contexts/I18nContext'
import {
  buildShellCommand,
  startVmShell,
  stopVmProcess,
  stopVmShell,
  subscribeVmShellOutput,
  writeVmShellInput,
} from '../services/vm/VmBridge'
import { ensureAgentRunning } from '../services/vm/ensureAgent'
import { useLlm } from '../contexts/LlmContext'

type SessionMode = 'agent' | 'linux'

/**
 * Real terminal for the guest.
 *
 * xterm.js renders the output inside a WebView (that is what makes vim/htop and
 * the agent REPL actually usable), while the PTY comes from `script(1)` inside
 * the VM so the session has a genuine tty.
 */
export default function TerminalScreen({ navigation }: { navigation: any }) {
  const { theme } = useTheme()
  const { t } = useI18n()
  const { activeModelId } = useLlm()
  const colors = theme.colors
  const { width, height } = useWindowDimensions()

  const [mode, setMode] = useState<SessionMode>('agent')
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const webRef = useRef<WebView | null>(null)
  const colsRef = useRef(80)
  const rowsRef = useRef(24)
  const startedRef = useRef(false)

  // Character cell is ~7.2x16 px at fontSize 12; the PTY is created with the
  // same numbers so wrapping matches what xterm shows.
  const cols = Math.max(40, Math.floor((width - 12) / 7.2))
  const rows = Math.max(12, Math.floor((height - 260) / 16))

  useEffect(() => {
    colsRef.current = cols
    rowsRef.current = rows
  }, [cols, rows])

  const startSession = useCallback(async (nextMode: SessionMode) => {
    setReady(false)
    setError(null)
    await stopVmShell().catch(() => {})
    // `zeroclaw agent` needs exclusive ownership of the config state, so the
    // gateway must step aside while the REPL runs (it is restarted on exit).
    if (nextMode === 'agent') {
      await stopVmProcess().catch(() => {})
      await new Promise(resolve => setTimeout(resolve, 400))
    }
    const ok = await startVmShell(
      buildShellCommand({ mode: nextMode, cols: colsRef.current, rows: rowsRef.current }),
    )
    setReady(ok)
    if (!ok) setError(t.vm.terminalStartFailed)
  }, [t])

  // PTY output -> xterm
  useEffect(() => {
    const unsubscribe = subscribeVmShellOutput(chunk => {
      const payload = JSON.stringify(chunk)
      webRef.current?.injectJavaScript(`window.mlmWrite && window.mlmWrite(${payload}); true;`)
    })
    return () => {
      unsubscribe()
      stopVmShell().catch(() => {})
      // Bring the gateway back so the dashboard keeps working after leaving.
      ensureAgentRunning(activeModelId || 'default').catch(() => {})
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
      // The pty already exists; stty applies the new size to it.
      await writeVmShellInput(`stty rows ${message.rows} cols ${message.cols}\n`)
      return
    }
    if (message.type === 'ready' && !startedRef.current) {
      startedRef.current = true
      await startSession(mode)
    }
  }, [activeModelId, mode, startSession])

  const switchMode = useCallback(async (nextMode: SessionMode) => {
    if (nextMode === mode) return
    if (mode === 'agent') {
      // Leaving the REPL: hand the config back to the gateway.
      ensureAgentRunning(activeModelId || 'default').catch(() => {})
    }
    setMode(nextMode)
    webRef.current?.injectJavaScript('window.mlmClear && window.mlmClear(); true;')
    await startSession(nextMode)
  }, [mode, startSession])

  const restart = useCallback(async () => {
    webRef.current?.injectJavaScript('window.mlmClear && window.mlmClear(); true;')
    await startSession(mode)
  }, [mode, startSession])

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: '#000' }]} edges={['bottom']}>
      <AppHeader title={t.vm.terminal} showBackButton onBackPress={() => navigation.goBack()} />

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
          ref={webRef}
          source={{ uri: `file:///android_asset/terminal/index.html?cols=${cols}&rows=${rows}` }}
          originWhitelist={['*']}
          allowFileAccess
          allowFileAccessFromFileURLs
          allowUniversalAccessFromFileURLs
          javaScriptEnabled
          domStorageEnabled
          onMessage={onMessage}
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
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1 },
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
})
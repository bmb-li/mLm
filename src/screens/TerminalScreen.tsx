import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import AppHeader from '../components/AppHeader'
import { useTheme } from '../contexts/ThemeContext'
import { useI18n } from '../contexts/I18nContext'
import {
  startVmShell,
  stopVmShell,
  subscribeVmShellOutput,
  writeVmShellInput,
} from '../services/vm/VmBridge'

/** Marker the shell prints after every command so we know it finished. */
const DONE_PREFIX = '__MLM_DONE__'

const QUICK_COMMANDS = ['ls -la', 'pwd', 'uname -a', 'df -h', 'free -h', 'apt-get update']

/**
 * A persistent shell inside the guest.
 *
 * There is no PTY (Android exposes none to apps without native tricks), so this
 * is a plain pipe: commands run sequentially and output is streamed back. Full
 * screen TUIs are not supported, everything else works.
 */
export default function TerminalScreen() {
  const { theme } = useTheme()
  const { t } = useI18n()
  const colors = theme.colors

  const [lines, setLines] = useState<string>('')
  const [command, setCommand] = useState('')
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [exitCode, setExitCode] = useState<number | null>(null)
  const scrollRef = useRef<ScrollView | null>(null)
  const bufferRef = useRef('')

  const append = useCallback((chunk: string) => {
    bufferRef.current += chunk
    // Hide our sentinel and record the exit status instead of printing it.
    let display = bufferRef.current
    const match = new RegExp(`${DONE_PREFIX}(-?\\d+)`).exec(display)
    if (match) {
      setExitCode(Number(match[1]))
      display = display.replace(match[0], '')
      bufferRef.current = display
      setBusy(false)
    }
    setLines(display)
  }, [])

  const boot = useCallback(async () => {
    setReady(false)
    bufferRef.current = ''
    setLines('')
    setExitCode(null)
    const ok = await startVmShell()
    setReady(ok)
    if (ok) {
      append(`${t.vm.terminalWelcome}\n`)
    }
  }, [append, t])

  useEffect(() => {
    const unsubscribe = subscribeVmShellOutput(append)
    boot().catch(() => setReady(false))
    return () => {
      unsubscribe()
      stopVmShell().catch(() => {})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const run = useCallback(async (value: string) => {
    const cmd = value.trim()
    if (!cmd || busy) return
    setBusy(true)
    setCommand('')
    append(`$ ${cmd}\n`)
    const ok = await writeVmShellInput(`${cmd}\nprintf '\\n${DONE_PREFIX}%s\\n' "$?"\n`)
    if (!ok) {
      setBusy(false)
      append('\n[shell is not running]\n')
    }
  }, [append, busy])

  const onContentSizeChange = () => {
    scrollRef.current?.scrollToEnd({ animated: false })
  }

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: '#000' }]} edges={['bottom']}>
      <AppHeader title={t.vm.terminal} />
      <ScrollView
        ref={scrollRef}
        style={styles.output}
        contentContainerStyle={styles.outputContent}
        onContentSizeChange={onContentSizeChange}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.mono} selectable>
          {lines || (ready ? '' : t.vm.terminalStarting)}
        </Text>
        {busy && ready ? <ActivityIndicator size="small" color="#22c55e" style={styles.spinner} /> : null}
      </ScrollView>

      <View style={styles.quickRow}>
        {QUICK_COMMANDS.map(cmd => (
          <TouchableOpacity
            key={cmd}
            style={[styles.quickChip, { borderColor: '#333' }]}
            onPress={() => run(cmd)}
            disabled={busy || !ready}
          >
            <Text style={styles.quickText}>{cmd}</Text>
          </TouchableOpacity>
        ))}
      </View>

      <View style={[styles.inputRow, { borderTopColor: '#222' }]}>
        <Text style={styles.prompt}>$</Text>
        <TextInput
          style={styles.input}
          value={command}
          onChangeText={setCommand}
          placeholder={t.vm.terminalPlaceholder}
          placeholderTextColor="#666"
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="send"
          onSubmitEditing={() => run(command)}
          editable={ready}
        />
        <TouchableOpacity
          style={[styles.sendBtn, { backgroundColor: ready && !busy ? '#22c55e' : '#333' }]}
          onPress={() => run(command)}
          disabled={!ready || busy}
        >
          <Text style={styles.sendText}>{busy ? '…' : '↵'}</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.statusRow}>
        <Text style={styles.statusText}>
          {ready ? t.vm.terminalConnected : t.vm.terminalDisconnected}
          {exitCode !== null ? ` · exit ${exitCode}` : ''}
        </Text>
        <TouchableOpacity onPress={() => { stopVmShell().finally(boot) }}>
          <Text style={[styles.statusText, { color: colors.primary }]}>{t.vm.terminalRestart}</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  output: { flex: 1, paddingHorizontal: 12 },
  outputContent: { paddingVertical: 8 },
  mono: { color: '#d0d0d0', fontSize: 12, lineHeight: 17, fontFamily: 'monospace' },
  spinner: { marginTop: 6, alignSelf: 'flex-start' },
  quickRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    paddingHorizontal: 12,
    paddingBottom: 6,
  },
  quickChip: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 4 },
  quickText: { color: '#9aa0a6', fontSize: 11, fontFamily: 'monospace' },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
    gap: 6,
  },
  prompt: { color: '#22c55e', fontFamily: 'monospace', fontSize: 14 },
  input: { flex: 1, color: '#e8eaed', fontSize: 13, fontFamily: 'monospace', paddingVertical: 4 },
  sendBtn: { width: 34, height: 30, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  sendText: { color: '#000', fontSize: 15, fontWeight: '700' },
  statusRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  statusText: { color: '#777', fontSize: 11, fontFamily: 'monospace' },
})
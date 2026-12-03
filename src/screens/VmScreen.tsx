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
import SettingsSection from '../components/SettingsSection'
import { useTheme } from '../contexts/ThemeContext'
import { useI18n } from '../contexts/I18nContext'
import {
  AGENT_CONFIG_PATH,
  buildAgentStartCommand,
  buildSelfCheckCommand,
  buildZeroclawConfig,
} from '../services/vm/agentConfig'
import { useLlm } from '../contexts/LlmContext'
import { loadServerSettings } from '../services/tcp/serverSettings'
import { ensureAgentRunning } from '../services/vm/ensureAgent'
import {
  getVmStatus,
  installVm,
  isVmSupported,
  readVmLog,
  runInVm,
  startVmProcess,
  stopVmProcess,
  subscribeVmProgress,
  writeVmFile,
} from '../services/vm/VmBridge'
import type { VmStatus } from '../services/vm/types'

export default function VmScreen() {
  const { theme } = useTheme()
  const { t } = useI18n()
  const { activeModelId } = useLlm()
  const colors = theme.colors

  const [status, setStatus] = useState<VmStatus | null>(null)
  const [busy, setBusy] = useState<'install' | 'start' | 'stop' | 'check' | 'run' | null>(null)
  const [progress, setProgress] = useState(0)
  const [log, setLog] = useState('')
  const [command, setCommand] = useState('uname -a')
  const [consoleOut, setConsoleOut] = useState('')
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const mounted = useRef(true)

  const refresh = useCallback(async () => {
    const next = await getVmStatus()
    if (mounted.current) setStatus(next)
    return next
  }, [])

  useEffect(() => {
    mounted.current = true
    refresh().catch(() => {})
    const unsubscribe = subscribeVmProgress(event => {
      if (!mounted.current) return
      setProgress(event.percent)
    })
    return () => {
      mounted.current = false
      unsubscribe()
    }
  }, [refresh])

  const handleInstall = useCallback(async () => {
    setBusy('install')
    setMessage(null)
    setProgress(0)
    try {
      const next = await installVm()
      setStatus(next)
      // Booting the VM implies booting the agent.
      const agent = await ensureAgentRunning(activeModelId || 'default')
      await refresh()
      setMessage(
        agent.running
          ? { kind: 'ok', text: t.vm.running }
          : { kind: 'ok', text: t.vm.installed },
      )
    } catch (error: any) {
      setMessage({ kind: 'error', text: error?.message || String(error) })
    } finally {
      setBusy(null)
    }
  }, [activeModelId, refresh, t])

  const handleStart = useCallback(async () => {
    setBusy('start')
    setMessage(null)
    try {
      const model = activeModelId || 'default'
      // Point the agent back at mLm's own OpenAI-compatible server so the
      // local/remote switch keeps working without touching VM config.
      const serverSettings = await loadServerSettings()
      const config = buildZeroclawConfig({
        endpointUrl: 'http://127.0.0.1:8889/v1/chat/completions',
        model,
        apiKey: serverSettings.apiKey,
      })
      await writeVmFile(AGENT_CONFIG_PATH, config)
      await startVmProcess(buildAgentStartCommand({
        endpointUrl: 'http://127.0.0.1:8889/v1/chat/completions',
        model,
      }))
      await refresh()
      setMessage({ kind: 'ok', text: t.vm.running })
    } catch (error: any) {
      setMessage({ kind: 'error', text: error?.message || String(error) })
    } finally {
      setBusy(null)
    }
  }, [activeModelId, refresh, t])

  const handleStop = useCallback(async () => {
    setBusy('stop')
    try {
      await stopVmProcess()
      await refresh()
    } finally {
      setBusy(null)
    }
  }, [refresh])

  const handleSelfCheck = useCallback(async () => {
    setBusy('check')
    setMessage(null)
    try {
      const result = await runInVm(buildSelfCheckCommand(), 60_000)
      setConsoleOut(result.output)
      setMessage(
        result.exitCode === 0
          ? { kind: 'ok', text: t.vm.checkOk }
          : { kind: 'error', text: `${t.vm.checkFail} (exit ${result.exitCode})` },
      )
    } catch (error: any) {
      setMessage({ kind: 'error', text: error?.message || String(error) })
    } finally {
      setBusy(null)
    }
  }, [t])

  const handleRun = useCallback(async () => {
    const value = command.trim()
    if (!value) return
    setBusy('run')
    try {
      const result = await runInVm(value, 120_000)
      setConsoleOut(previous => {
        const header = `$ ${value}\n`
        const body = result.output || `(exit ${result.exitCode})`
        return `${previous ? `${previous}\n\n` : ''}${header}${body}`
      })
    } catch (error: any) {
      setMessage({ kind: 'error', text: error?.message || String(error) })
    } finally {
      setBusy(null)
    }
  }, [command])

  const handleLog = useCallback(async () => {
    const text = await readVmLog(200)
    setLog(text || '(empty)')
  }, [])

  if (!isVmSupported()) {
    return (
      <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={['bottom']}>
        <AppHeader title={t.vm.title} />
        <Text style={[styles.hint, { color: colors.textSecondary }]}>{t.vm.unavailable}</Text>
      </SafeAreaView>
    )
  }

  const installed = !!status?.installed
  const agentRunning = !!status?.agentRunning

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={['bottom']}>
      <AppHeader title={t.vm.title} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={[styles.subtitle, { color: colors.textSecondary }]}>{t.vm.subtitle}</Text>

        <SettingsSection title={t.vm.title}>
          <View style={styles.row}>
            <Text style={[styles.value, { color: colors.text }]}>
              {installed ? `● ${t.vm.installed}` : `○ ${t.vm.notInstalled}`}
            </Text>
            <Text style={[styles.value, { color: colors.textSecondary }]}>
              {installed ? `${t.vm.size}: ${formatBytes(status?.sizeBytes || 0)}` : ''}
            </Text>
          </View>

          {!installed ? (
            <>
              <Text style={[styles.hint, { color: colors.textSecondary }]}>{t.vm.installHint}</Text>
              <TouchableOpacity
                style={[styles.button, { backgroundColor: colors.primary }]}
                onPress={handleInstall}
                disabled={busy === 'install'}
              >
                {busy === 'install' ? (
                  <View style={styles.busyRow}>
                    <ActivityIndicator size="small" color="#fff" />
                    <Text style={styles.buttonText}>
                      {t.vm.installing} {progress > 0 ? `${progress}%` : ''}
                    </Text>
                  </View>
                ) : (
                  <Text style={styles.buttonText}>{t.vm.install}</Text>
                )}
              </TouchableOpacity>
            </>
          ) : (
            <>
              <View style={styles.row}>
                <Text style={[styles.value, { color: colors.text }]}>
                  {agentRunning ? `● ${t.vm.running}` : `○ ${t.vm.stopped}`}
                </Text>
              </View>
              <View style={styles.actions}>
                <TouchableOpacity
                  style={[styles.button, styles.flex, { backgroundColor: agentRunning ? colors.card : colors.primary }]}
                  onPress={handleStart}
                  disabled={busy !== null || agentRunning}
                >
                  <Text style={[styles.buttonText, { color: agentRunning ? colors.textSecondary : '#fff' }]}>
                    {busy === 'start' ? t.vm.starting : t.vm.start}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.button, styles.flex, { backgroundColor: colors.card }]}
                  onPress={handleStop}
                  disabled={busy !== null || !agentRunning}
                >
                  <Text style={[styles.buttonText, { color: colors.text }]}>{t.vm.stop}</Text>
                </TouchableOpacity>
              </View>
              <Text style={[styles.hint, { color: colors.textSecondary }]}>{t.vm.agentHint}</Text>

              <View style={styles.actions}>
                <TouchableOpacity
                  style={[styles.button, styles.flex, { backgroundColor: colors.card }]}
                  onPress={handleSelfCheck}
                  disabled={busy !== null}
                >
                  <Text style={[styles.buttonText, { color: colors.text }]}>{t.vm.selfCheck}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.button, styles.flex, { backgroundColor: colors.card }]}
                  onPress={handleLog}
                  disabled={busy !== null}
                >
                  <Text style={[styles.buttonText, { color: colors.text }]}>{t.vm.logs}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.button, styles.flex, { backgroundColor: colors.card }]}
                  onPress={() => refresh()}
                >
                  <Text style={[styles.buttonText, { color: colors.text }]}>{t.vm.refresh}</Text>
                </TouchableOpacity>
              </View>
            </>
          )}

          {message && (
            <Text style={[styles.message, { color: message.kind === 'ok' ? '#22a06b' : colors.error }]}>
              {message.text}
            </Text>
          )}
        </SettingsSection>

        {installed && (
          <SettingsSection title={t.vm.console}>
            <View style={styles.consoleRow}>
              <TextInput
                style={[styles.input, { color: colors.text, borderColor: colors.border }]}
                value={command}
                onChangeText={setCommand}
                placeholder={t.vm.consolePlaceholder}
                placeholderTextColor={colors.textSecondary}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <TouchableOpacity
                style={[styles.smallButton, { backgroundColor: colors.primary }]}
                onPress={handleRun}
                disabled={busy === 'run'}
              >
                <Text style={styles.buttonText}>{t.vm.run}</Text>
              </TouchableOpacity>
            </View>
            {consoleOut ? (
              <ScrollView style={[styles.output, { borderColor: colors.border }]} nestedScrollEnabled>
                <Text style={[styles.mono, { color: colors.text }]} selectable>
                  {consoleOut}
                </Text>
              </ScrollView>
            ) : null}
            {consoleOut ? (
              <TouchableOpacity onPress={() => setConsoleOut('')} style={styles.clearRow}>
                <Text style={[styles.value, { color: colors.primary }]}>{t.vm.clear}</Text>
              </TouchableOpacity>
            ) : null}
          </SettingsSection>
        )}

        {log ? (
          <SettingsSection title={t.vm.logs}>
            <ScrollView style={[styles.output, { borderColor: colors.border }]} nestedScrollEnabled>
              <Text style={[styles.mono, { color: colors.textSecondary }]} selectable>
                {log}
              </Text>
            </ScrollView>
          </SettingsSection>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  )
}

function formatBytes(value: number): string {
  if (value <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let size = value
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit++
  }
  return `${size.toFixed(size >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 16, paddingTop: 0 },
  subtitle: { fontSize: 13, marginBottom: 12 },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 6,
  },
  value: { fontSize: 14 },
  hint: { fontSize: 12, marginTop: 8, lineHeight: 17 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 10 },
  button: {
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  flex: { flex: 1 },
  smallButton: {
    borderRadius: 10,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: { color: '#fff', fontSize: 14, fontWeight: '600' },
  busyRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  message: { fontSize: 13, marginTop: 10 },
  consoleRow: { flexDirection: 'row', gap: 8, alignItems: 'stretch' },
  input: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
  },
  output: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    marginTop: 10,
    maxHeight: 260,
  },
  mono: { fontSize: 12, lineHeight: 17, fontFamily: 'monospace' },
  clearRow: { alignItems: 'flex-end', marginTop: 8 },
})
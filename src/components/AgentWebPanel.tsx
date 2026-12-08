import React, { useCallback, useEffect, useState } from 'react'
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { WebView } from 'react-native-webview'

import { useTheme } from '../contexts/ThemeContext'
import { useI18n } from '../contexts/I18nContext'
import { useLlm } from '../contexts/LlmContext'
import { useModelContext } from '../contexts/ModelContext'
import { AGENT_WEB_URL, waitForAgentWeb } from '../services/agent/agentWeb'
import { ensureAgentRunning } from '../services/vm/ensureAgent'

/**
 * Renders the agent's own dashboard from the in-VM gateway.
 *
 * Agent conversations belong to the agent (they live in its workspace), so the
 * right UI is the dashboard it ships rather than mLm's chat list.
 */
export default function AgentWebPanel() {
  const { theme } = useTheme()
  const { t } = useI18n()
  const { activeModelId, activeProvider, agentBackend, agentModel, setAgentBackend } = useLlm()
  const { activeModelName } = useModelContext()
  const colors = theme.colors

  const [phase, setPhase] = useState<'starting' | 'ready' | 'error'>('starting')
  const [detail, setDetail] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false

    const boot = async () => {
      setPhase('starting')
      setDetail('')
      const result = await ensureAgentRunning(activeModelId || 'default')
      if (cancelled) return
      if (!result.running) {
        setPhase('error')
        setDetail(result.error || result.reason || 'agent did not start')
        return
      }
      const healthy = await waitForAgentWeb(40_000)
      if (cancelled) return
      if (!healthy) {
        setPhase('error')
        setDetail('gateway did not answer on 127.0.0.1')
        return
      }
      setPhase('ready')
    }

    boot().catch((error: any) => {
      if (cancelled) return
      setPhase('error')
      setDetail(error?.message || String(error))
    })

    return () => {
      cancelled = true
    }
  }, [attempt, activeModelId])

  const retry = useCallback(() => setAttempt(value => value + 1), [])

  // The agent calls mLm's own server, which forwards to the backend chosen
  // here. Showing it makes "which model is the agent using" obvious.
  const backendLabel = agentBackend === 'local'
    ? (activeModelName || t.chat.noModelSelected)
    : (activeProvider ? `${activeProvider.name} · ${agentModel}` : t.llm.remoteUnavailable)

  if (phase === 'ready') {
    return (
      <>
      <View style={[styles.infoBar, { borderBottomColor: colors.border }]}>
        {(['local', 'remote'] as const).map(value => {
          const active = agentBackend === value
          return (
            <TouchableOpacity
              key={value}
              style={[
                styles.backendChip,
                { borderColor: active ? colors.primary : colors.border, backgroundColor: active ? colors.primary : 'transparent' },
              ]}
              onPress={() => setAgentBackend(value).catch(() => {})}
            >
              <Text style={[styles.backendText, { color: active ? '#fff' : colors.textSecondary }]}>
                {value === 'local' ? t.llm.modeLocal : t.llm.modeRemote}
              </Text>
            </TouchableOpacity>
          )
        })}
        <Text style={[styles.infoText, { color: colors.textSecondary }]} numberOfLines={1}>
          {backendLabel}
        </Text>
      </View>
      <WebView
        key={attempt}
        source={{ uri: AGENT_WEB_URL }}
        style={styles.web}
        startInLoadingState
        renderLoading={() => (
          <View style={styles.center}>
            <ActivityIndicator color={colors.primary} />
          </View>
        )}
        renderError={() => (
          <View style={styles.center}>
            <Text style={[styles.title, { color: colors.text }]}>{t.vm.checkFail}</Text>
            <TouchableOpacity
              style={[styles.button, { backgroundColor: colors.primary }]}
              onPress={retry}
            >
              <Text style={styles.buttonText}>{t.vm.refresh}</Text>
            </TouchableOpacity>
          </View>
        )}
        allowsBackForwardNavigationGestures
        javaScriptEnabled
        domStorageEnabled
      />
      </>
    )
  }

  if (phase === 'error') {
    return (
      <View style={styles.center}>
        <Text style={[styles.title, { color: colors.text }]}>{t.vm.checkFail}</Text>
        <Text style={[styles.detail, { color: colors.textSecondary }]}>{detail}</Text>
        <TouchableOpacity
          style={[styles.button, { backgroundColor: colors.primary }]}
          onPress={retry}
        >
          <Text style={styles.buttonText}>{t.vm.refresh}</Text>
        </TouchableOpacity>
      </View>
    )
  }

  return (
    <View style={styles.center}>
      <ActivityIndicator color={colors.primary} />
      <Text style={[styles.detail, { color: colors.textSecondary }]}>{t.vm.starting}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  web: { flex: 1 },
  infoBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderBottomWidth: 1,
  },
  backendChip: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 },
  backendText: { fontSize: 11, fontWeight: '600' },
  infoText: { fontSize: 11, fontFamily: 'monospace' },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 12,
  },
  title: { fontSize: 16, fontWeight: '600' },
  detail: { fontSize: 12, textAlign: 'center' },
  button: {
    marginTop: 8,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 10,
  },
  buttonText: { color: '#fff', fontSize: 14, fontWeight: '600' },
})
import React, { useCallback, useEffect, useState } from 'react'
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { WebView } from 'react-native-webview'

import { useTheme } from '../contexts/ThemeContext'
import { useI18n } from '../contexts/I18nContext'
import { useLlm } from '../contexts/LlmContext'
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
  const { activeModelId, activeProvider } = useLlm()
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

  // The agent always calls mLm's own server (`custom.mlm`), which forwards to
  // whatever provider is selected. Surface that here so the model in use is
  // visible without opening the dashboard.
  const providerLine = activeProvider
    ? `${activeProvider.name} · ${activeProvider.defaultModel || activeProvider.models[0] || 'default'}`
    : ''

  if (phase === 'ready') {
    return (
      <>
      <View style={[styles.infoBar, { borderBottomColor: colors.border }]}>
        <Text style={[styles.infoText, { color: colors.textSecondary }]} numberOfLines={1}>
          {providerLine}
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
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderBottomWidth: 1,
  },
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
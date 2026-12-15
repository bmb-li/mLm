import React from 'react'
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'

import { useTheme } from '../contexts/ThemeContext'
import { useI18n } from '../contexts/I18nContext'
import { useLlm } from '../contexts/LlmContext'

type ModelSelectorBarProps = {
  activeModelName?: string | null
  onPress?: () => void
  /** Opens the provider manager; used when no remote provider exists yet. */
  onManageProviders?: () => void
  /** Opens the agent model picker (local / remote model choice). */
  onOpenAgentModel?: () => void
  /** Opens the VM screen (agent lifecycle). */
  onOpenAgent?: () => void
}

export default function ModelSelectorBar({
  activeModelName,
  onPress,
  onManageProviders,
  onOpenAgentModel,
  onOpenAgent,
}: ModelSelectorBarProps) {
  const { theme } = useTheme()
  const { t } = useI18n()
  const {
    mode,
    providers,
    activeProvider,
    activeLabel,
    activeModelId,
    agentBackend,
    agentModel,
  } = useLlm()
  const colors = theme.colors

  const displayName = mode === 'remote'
    ? (providers.length === 0
        ? t.llm.noProviders
        : `${activeProvider?.name || ''} · ${activeModelId || ''}`.replace(/\s·\s$/, ''))
    : mode === 'agent'
      ? (agentBackend === 'local'
          ? `${t.llm.modeLocal} · ${activeModelName || t.llm.localUnavailable}`
          : activeProvider
            ? `${activeProvider.name} · ${agentModel}`
            : t.llm.remoteUnavailable)
      : (activeLabel || activeModelName || t.chat.noModelSelected)

  const handleRowPress = () => {
    if (mode === 'remote') {
      onManageProviders?.()
      return
    }
    if (mode === 'agent') {
      if (onOpenAgentModel) onOpenAgentModel()
      else onOpenAgent?.()
      return
    }
    onPress?.()
  }

  return (
    <View
      style={[
        styles.container,
        { backgroundColor: colors.surface, borderBottomColor: colors.border },
      ]}
    >
      <TouchableOpacity
        style={styles.row}
        onPress={handleRowPress}
        activeOpacity={0.7}
        disabled={!onPress && !onManageProviders && !onOpenAgentModel && !onOpenAgent}
      >
        <View style={styles.content}>
          <Text style={[styles.label, { color: colors.textSecondary }]}>
            {mode === 'remote' ? t.llm.providers : mode === 'agent' ? t.llm.modeAgent : t.chat.activeModel}
          </Text>
          <Text
            style={[styles.modelName, { color: colors.primary }]}
            numberOfLines={1}
          >
            {displayName}
          </Text>
        </View>
        {(onPress || onManageProviders || onOpenAgentModel || onOpenAgent) && (
          <Text style={[styles.chevron, { color: colors.textSecondary }]}>›</Text>
        )}
      </TouchableOpacity>
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    borderBottomWidth: 1,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  content: {
    flex: 1,
  },
  label: {
    fontSize: 12,
    marginBottom: 2,
  },
  modelName: {
    fontSize: 15,
    fontWeight: '600',
  },
  chevron: {
    fontSize: 22,
    marginLeft: 8,
  },
})
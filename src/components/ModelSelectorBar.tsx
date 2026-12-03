import React from 'react'
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'

import { useTheme } from '../contexts/ThemeContext'
import { useI18n } from '../contexts/I18nContext'
import { useLlm } from '../contexts/LlmContext'
import type { SelectionMode } from '../services/llm'

type ModelSelectorBarProps = {
  activeModelName?: string | null
  onPress?: () => void
  /** Opens the provider manager; used when no remote provider exists yet. */
  onManageProviders?: () => void
  /** Opens the VM screen (agent lifecycle). */
  onOpenAgent?: () => void
}

const MODES: SelectionMode[] = ['local', 'remote', 'agent']

export default function ModelSelectorBar({
  activeModelName,
  onPress,
  onManageProviders,
  onOpenAgent,
}: ModelSelectorBarProps) {
  const { theme } = useTheme()
  const { t } = useI18n()
  const {
    mode,
    setMode,
    providers,
    activeProvider,
    activeLabel,
    activeModelId,
  } = useLlm()
  const colors = theme.colors

  const modeLabel = (value: SelectionMode) => {
    if (value === 'local') return t.llm.modeLocal
    if (value === 'remote') return t.llm.modeRemote
    return t.llm.modeAgent
  }

  const handleModePress = (value: SelectionMode) => {
    setMode(value).catch(() => {})
  }

  const displayName = mode === 'remote'
    ? (providers.length === 0
        ? t.llm.noProviders
        : `${activeProvider?.name || ''} · ${activeModelId || ''}`.replace(/\s·\s$/, ''))
    : mode === 'agent'
      ? `${t.llm.modeAgent} · ${t.vm.title}`
      : (activeLabel || activeModelName || t.chat.noModelSelected)

  const handleRowPress = () => {
    if (mode === 'remote') {
      onManageProviders?.()
      return
    }
    if (mode === 'agent') {
      onOpenAgent?.()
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
      <View style={styles.modeRow}>
        {MODES.map(value => {
          const active = mode === value
          const disabled = false
          return (
            <TouchableOpacity
              key={value}
              style={[
                styles.modeItem,
                {
                  backgroundColor: active ? colors.primary : 'transparent',
                  borderColor: active ? colors.primary : colors.border,
                  opacity: disabled ? 0.45 : 1,
                },
              ]}
              onPress={() => handleModePress(value)}
              activeOpacity={0.8}
            >
              <Text
                style={[
                  styles.modeText,
                  { color: active ? '#fff' : colors.textSecondary },
                ]}
              >
                {modeLabel(value)}
              </Text>
            </TouchableOpacity>
          )
        })}
      </View>

      <TouchableOpacity
        style={styles.row}
        onPress={handleRowPress}
        activeOpacity={0.7}
        disabled={!onPress && !onManageProviders && !onOpenAgent}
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
        {(onPress || onManageProviders || onOpenAgent) && (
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
  modeRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  modeItem: {
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 12,
    borderWidth: 1,
  },
  modeText: {
    fontSize: 12,
    fontWeight: '600',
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
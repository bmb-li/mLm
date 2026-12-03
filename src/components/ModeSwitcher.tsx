import React from 'react'
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native'

import { useTheme } from '../contexts/ThemeContext'
import { useI18n } from '../contexts/I18nContext'
import { useLlm } from '../contexts/LlmContext'
import type { SelectionMode } from '../services/llm'

const MODES: SelectionMode[] = ['local', 'remote', 'agent']

/**
 * Local / Remote / Agent switch, rendered inside the chat header.
 *
 * Colours are derived from the header palette (text colour inverts into the
 * background) so it stays legible on both themes without extra props.
 */
export default function ModeSwitcher() {
  const { theme } = useTheme()
  const { t } = useI18n()
  const { mode, setMode } = useLlm()
  const colors = theme.colors

  const label = (value: SelectionMode) => {
    if (value === 'local') return t.llm.modeLocal
    if (value === 'remote') return t.llm.modeRemote
    return t.llm.modeAgent
  }

  return (
    <View style={styles.row}>
      {MODES.map(value => {
        const active = mode === value
        return (
          <TouchableOpacity
            key={value}
            style={[
              styles.item,
              {
                backgroundColor: active ? colors.headerText : 'transparent',
                borderColor: active ? colors.headerText : `${colors.headerText}55`,
              },
            ]}
            onPress={() => setMode(value).catch(() => {})}
            activeOpacity={0.8}
            hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
          >
            <Text
              style={[
                styles.text,
                { color: active ? colors.headerBackground : colors.headerText },
              ]}
            >
              {label(value)}
            </Text>
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  item: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 11,
    borderWidth: 1,
  },
  text: {
    fontSize: 12,
    fontWeight: '600',
  },
})
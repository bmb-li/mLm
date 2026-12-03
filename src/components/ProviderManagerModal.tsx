import React, { useCallback, useEffect, useState } from 'react'
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'

import { useTheme } from '../contexts/ThemeContext'
import { useI18n } from '../contexts/I18nContext'
import { useLlm } from '../contexts/LlmContext'
import { PROVIDER_PRESETS, applyPreset, type ProviderPreset } from '../services/llm/presets'
import {
  createProviderId,
  fetchProviderModels,
  maskApiKey,
  normalizeBaseUrl,
  type RemoteProvider,
} from '../services/llm'

type ProviderManagerModalProps = {
  visible: boolean
  onClose: () => void
}

type Status =
  | { kind: 'idle' }
  | { kind: 'busy' }
  | { kind: 'ok'; message: string }
  | { kind: 'error'; message: string }

const emptyDraft = (): RemoteProvider => ({
  id: '',
  name: '',
  baseUrl: '',
  apiKey: '',
  models: [],
  createdAt: Date.now(),
  capabilities: { tools: true, vision: false, reasoning: true, streaming: true },
})

export default function ProviderManagerModal({ visible, onClose }: ProviderManagerModalProps) {
  const { theme } = useTheme()
  const { t } = useI18n()
  const { providers, saveProvider, deleteProvider, selection, selectProvider } = useLlm()
  const colors = theme.colors

  const [draft, setDraft] = useState<RemoteProvider | null>(null)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })

  // Leave the form when the modal is dismissed, so reopening starts on the list.
  useEffect(() => {
    if (!visible) {
      setDraft(null)
      setStatus({ kind: 'idle' })
    }
  }, [visible])

  const startCreate = useCallback(() => {
    setDraft({ ...emptyDraft(), id: createProviderId() })
    setStatus({ kind: 'idle' })
  }, [])

  const startFromPreset = useCallback((preset: ProviderPreset) => {
    setDraft(applyPreset({ ...emptyDraft(), id: createProviderId() }, preset))
    setStatus({ kind: 'idle' })
  }, [])

  const startEdit = useCallback((provider: RemoteProvider) => {
    setDraft({ ...provider, models: [...provider.models] })
    setStatus({ kind: 'idle' })
  }, [])

  const patchDraft = useCallback((patch: Partial<RemoteProvider>) => {
    setDraft(current => (current ? { ...current, ...patch } : current))
  }, [])

  const handleFetchModels = useCallback(async () => {
    if (!draft) return
    setStatus({ kind: 'busy' })
    const result = await fetchProviderModels({ ...draft, baseUrl: normalizeBaseUrl(draft.baseUrl) })
    if (result.error) {
      setStatus({ kind: 'error', message: t.llm.testFail.replace('{error}', result.error) })
      return
    }
    patchDraft({
      models: result.models,
      defaultModel: draft.defaultModel || result.models[0],
    })
    setStatus({ kind: 'ok', message: t.llm.testOk.replace('{n}', String(result.models.length)) })
  }, [draft, patchDraft, t])

  const handleSave = useCallback(async () => {
    if (!draft) return
    const name = draft.name.trim()
    const baseUrl = normalizeBaseUrl(draft.baseUrl)
    if (!name || !baseUrl) {
      setStatus({ kind: 'error', message: t.llm.requiredFields })
      return
    }
    const next: RemoteProvider = {
      ...draft,
      name,
      baseUrl,
      apiKey: draft.apiKey.trim(),
      models: draft.models.filter(Boolean),
      defaultModel: draft.defaultModel || draft.models[0],
    }
    await saveProvider(next)
    setDraft(null)
    setStatus({ kind: 'idle' })
  }, [draft, saveProvider, t])

  const handleDelete = useCallback((provider: RemoteProvider) => {
    setStatus({ kind: 'idle' })
    deleteProvider(provider.id).catch(() => {})
  }, [deleteProvider])

  const renderList = () => (
    <>
      <Text style={[styles.desc, { color: colors.textSecondary }]}>{t.llm.providersDesc}</Text>

      {providers.length === 0 ? (
        <Text style={[styles.empty, { color: colors.textSecondary }]}>{t.llm.noProviders}</Text>
      ) : (
        providers.map(provider => (
          <View
            key={provider.id}
            style={[styles.card, { borderColor: colors.border, backgroundColor: colors.background }]}
          >
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                selectProvider(provider.id, provider.defaultModel || provider.models[0])
                  .then(onClose)
                  .catch(() => {})
              }}
            >
              <View style={styles.cardHeader}>
                <Text style={[styles.cardTitle, { color: colors.text }]}>{provider.name}</Text>
                {selection.providerId === provider.id && (
                  <Text style={[styles.badge, { color: colors.primary }]}>●</Text>
                )}
              </View>
              <Text style={[styles.cardSub, { color: colors.textSecondary }]} numberOfLines={1}>
                {provider.baseUrl}
              </Text>
              <Text style={[styles.cardSub, { color: colors.textSecondary }]} numberOfLines={1}>
                {t.llm.model}: {provider.defaultModel || provider.models[0] || '-'} · {maskApiKey(provider.apiKey) || '-'}
              </Text>
            </TouchableOpacity>
            <View style={styles.cardActions}>
              <TouchableOpacity onPress={() => startEdit(provider)} style={styles.linkBtn}>
                <Text style={[styles.link, { color: colors.primary }]}>{t.llm.editProvider}</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => handleDelete(provider)} style={styles.linkBtn}>
                <Text style={[styles.link, { color: colors.error }]}>{t.llm.delete}</Text>
              </TouchableOpacity>
            </View>
          </View>
        ))
      )}

      <Text style={[styles.formLabel, { color: colors.textSecondary }]}>{t.llm.presets}</Text>
      <View style={styles.chips}>
        {PROVIDER_PRESETS.map(preset => (
          <TouchableOpacity
            key={preset.id}
            style={[styles.presetChip, { borderColor: colors.border }]}
            onPress={() => startFromPreset(preset)}
            activeOpacity={0.8}
          >
            <Text style={[styles.presetName, { color: colors.text }]}>{preset.name}</Text>
            {preset.hint ? (
              <Text style={[styles.presetHint, { color: colors.textSecondary }]} numberOfLines={1}>
                {preset.hint}
              </Text>
            ) : null}
          </TouchableOpacity>
        ))}
      </View>

      <TouchableOpacity
        style={[styles.secondaryBtn, { borderColor: colors.border, marginTop: 10 }]}
        onPress={startCreate}
      >
        <Text style={[styles.secondaryBtnText, { color: colors.text }]}>+ {t.llm.addProvider}</Text>
      </TouchableOpacity>
    </>
  )

  const renderForm = () => {
    if (!draft) return null
    return (
      <>
        <Text style={[styles.formLabel, { color: colors.textSecondary }]}>{t.llm.providerName}</Text>
        <TextInput
          style={[styles.input, { color: colors.text, borderColor: colors.border }]}
          value={draft.name}
          onChangeText={value => patchDraft({ name: value })}
          placeholder={t.llm.providerNamePlaceholder}
          placeholderTextColor={colors.textSecondary}
        />

        <Text style={[styles.formLabel, { color: colors.textSecondary }]}>{t.llm.baseUrl}</Text>
        <TextInput
          style={[styles.input, { color: colors.text, borderColor: colors.border }]}
          value={draft.baseUrl}
          onChangeText={value => patchDraft({ baseUrl: value })}
          placeholder={t.llm.baseUrlPlaceholder}
          placeholderTextColor={colors.textSecondary}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
        />

        <Text style={[styles.formLabel, { color: colors.textSecondary }]}>{t.llm.apiKey}</Text>
        <TextInput
          style={[styles.input, { color: colors.text, borderColor: colors.border }]}
          value={draft.apiKey}
          onChangeText={value => patchDraft({ apiKey: value })}
          placeholder={t.llm.apiKeyPlaceholder}
          placeholderTextColor={colors.textSecondary}
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry
        />

        <Text style={[styles.formLabel, { color: colors.textSecondary }]}>{t.llm.model}</Text>
        <TextInput
          style={[styles.input, { color: colors.text, borderColor: colors.border }]}
          value={draft.defaultModel || ''}
          onChangeText={value => patchDraft({ defaultModel: value })}
          placeholder={draft.models[0] || 'deepseek-chat'}
          placeholderTextColor={colors.textSecondary}
          autoCapitalize="none"
          autoCorrect={false}
        />

        {draft.models.length > 0 && (
          <>
            <Text style={[styles.formLabel, { color: colors.textSecondary }]}>
              {t.llm.modelCount.replace('{n}', String(draft.models.length))}
            </Text>
            <View style={styles.chips}>
              {draft.models.slice(0, 12).map(model => (
                <TouchableOpacity
                  key={model}
                  style={[
                    styles.chip,
                    {
                      borderColor: draft.defaultModel === model ? colors.primary : colors.border,
                      backgroundColor: draft.defaultModel === model ? colors.primary : 'transparent',
                    },
                  ]}
                  onPress={() => patchDraft({ defaultModel: model })}
                >
                  <Text
                    style={[
                      styles.chipText,
                      { color: draft.defaultModel === model ? '#fff' : colors.textSecondary },
                    ]}
                    numberOfLines={1}
                  >
                    {model}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </>
        )}

        <View style={styles.switchRow}>
          <Text style={[styles.formLabel, { color: colors.textSecondary, marginTop: 0 }]}>
            {t.llm.modeLocal}/{t.llm.modeRemote} · vision
          </Text>
          <Switch
            value={!!draft.capabilities?.vision}
            onValueChange={value =>
              patchDraft({ capabilities: { ...draft.capabilities, vision: value } })
            }
            thumbColor={draft.capabilities?.vision ? colors.primary : colors.textSecondary}
          />
        </View>

        {status.kind === 'busy' && (
          <View style={styles.statusRow}>
            <ActivityIndicator size="small" color={colors.primary} />
            <Text style={[styles.statusText, { color: colors.textSecondary }]}>{t.llm.testing}</Text>
          </View>
        )}
        {status.kind === 'ok' && (
          <Text style={[styles.statusText, { color: '#22a06b' }]}>{status.message}</Text>
        )}
        {status.kind === 'error' && (
          <Text style={[styles.statusText, { color: '#e5484d' }]}>{status.message}</Text>
        )}

        <View style={styles.formActions}>
          <TouchableOpacity
            style={[styles.secondaryBtn, { borderColor: colors.border }]}
            onPress={() => { setDraft(null); setStatus({ kind: 'idle' }) }}
          >
            <Text style={[styles.secondaryBtnText, { color: colors.text }]}>{t.llm.cancel}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.secondaryBtn, { borderColor: colors.border }]}
            onPress={handleFetchModels}
            disabled={status.kind === 'busy'}
          >
            <Text style={[styles.secondaryBtnText, { color: colors.text }]}>{t.llm.fetchModels}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.primaryBtn, styles.flexBtn, { backgroundColor: colors.primary }]}
            onPress={handleSave}
          >
            <Text style={styles.primaryBtnText}>{t.llm.save}</Text>
          </TouchableOpacity>
        </View>
      </>
    )
  }

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { backgroundColor: colors.surface }]}>
          <View style={styles.header}>
            <Text style={[styles.title, { color: colors.text }]}>
              {draft ? t.llm.editProvider : t.llm.manageProviders}
            </Text>
            <TouchableOpacity onPress={onClose} hitSlop={12}>
              <Text style={[styles.close, { color: colors.textSecondary }]}>✕</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.body} keyboardShouldPersistTaps="handled">
            {draft ? renderForm() : renderList()}
          </ScrollView>
        </View>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  sheet: {
    maxHeight: '88%',
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingBottom: 24,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  title: {
    fontSize: 17,
    fontWeight: '700',
  },
  close: {
    fontSize: 18,
  },
  body: {
    paddingHorizontal: 16,
  },
  desc: {
    fontSize: 13,
    marginBottom: 12,
  },
  empty: {
    fontSize: 14,
    textAlign: 'center',
    paddingVertical: 24,
  },
  card: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    marginBottom: 10,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  badge: {
    fontSize: 12,
  },
  cardSub: {
    fontSize: 12,
    marginTop: 2,
  },
  cardActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginTop: 8,
    gap: 16,
  },
  linkBtn: {
    paddingVertical: 2,
  },
  link: {
    fontSize: 13,
    fontWeight: '600',
  },
  primaryBtn: {
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: 6,
    marginBottom: 8,
  },
  primaryBtnText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '600',
  },
  flexBtn: {
    flex: 1,
    marginTop: 0,
    marginBottom: 0,
  },
  formLabel: {
    fontSize: 12,
    marginTop: 12,
    marginBottom: 6,
  },
  input: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  chip: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 4,
    maxWidth: '100%',
  },
  chipText: {
    fontSize: 12,
  },
  presetChip: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    minWidth: 150,
    flexGrow: 1,
  },
  presetName: {
    fontSize: 14,
    fontWeight: '600',
  },
  presetHint: {
    fontSize: 11,
    marginTop: 2,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 12,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
  },
  statusText: {
    fontSize: 13,
    marginTop: 12,
  },
  formActions: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 16,
  },
  secondaryBtn: {
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 14,
    alignItems: 'center',
  },
  secondaryBtnText: {
    fontSize: 14,
    fontWeight: '600',
  },
})
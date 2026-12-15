import React, { useCallback, useEffect, useMemo, useState } from 'react'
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
  applyFetchedModels,
  createProviderId,
  fetchProviderModels,
  normalizeBaseUrl,
  resolveModel,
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
  const {
    mode,
    agentBackend,
    providers,
    saveProvider,
    deleteProvider,
    selection,
    selectProvider,
    refreshProviderModels,
  } = useLlm()
  const colors = theme.colors

  const [draft, setDraft] = useState<RemoteProvider | null>(null)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const [detailId, setDetailId] = useState<string | null>(null)
  const [listStatus, setListStatus] = useState<Status>({ kind: 'idle' })
  const [modelFilter, setModelFilter] = useState('')
  const [draftFilter, setDraftFilter] = useState('')

  // Leave the form when the modal is dismissed, so reopening starts on the list.
  useEffect(() => {
    if (!visible) {
      setDraft(null)
      setStatus({ kind: 'idle' })
      setDetailId(null)
      setListStatus({ kind: 'idle' })
      setModelFilter('')
      setDraftFilter('')
    }
  }, [visible])

  const startCreate = useCallback(() => {
    setDraft({ ...emptyDraft(), id: createProviderId() })
    setStatus({ kind: 'idle' })
    setDraftFilter('')
  }, [])

  const startFromPreset = useCallback((preset: ProviderPreset) => {
    setDraft(applyPreset({ ...emptyDraft(), id: createProviderId() }, preset))
    setStatus({ kind: 'idle' })
    setDraftFilter('')
  }, [])

  const startEdit = useCallback((provider: RemoteProvider) => {
    setDraft({ ...provider, models: [...provider.models] })
    setStatus({ kind: 'idle' })
    setDraftFilter('')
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
    const updated = applyFetchedModels(draft, result.models)
    patchDraft({ models: updated.models, defaultModel: updated.defaultModel })
    // Editing a saved provider: persist the refreshed list right away so the
    // provider card and the chat selector update without pressing Save first.
    const saved = providers.find(p => p.id === draft.id)
    if (saved) {
      const keepDefault =
        draft.defaultModel && result.models.includes(draft.defaultModel)
          ? draft.defaultModel
          : saved.defaultModel
      await saveProvider(
        applyFetchedModels(
          { ...saved, defaultModel: keepDefault },
          result.models,
        ),
      )
    }
    setStatus({ kind: 'ok', message: t.llm.testOk.replace('{n}', String(result.models.length)) })
  }, [draft, patchDraft, providers, saveProvider, t])

  const handleSave = useCallback(async () => {
    if (!draft) return
    const name = draft.name.trim()
    const baseUrl = normalizeBaseUrl(draft.baseUrl)
    if (!name || !baseUrl || !draft.id) {
      setStatus({ kind: 'error', message: t.llm.requiredFields })
      return
    }
    const models = Array.from(new Set(draft.models.map(m => m.trim()).filter(Boolean)))
    const typed = (draft.defaultModel || '').trim()
    if (typed && !models.includes(typed)) models.unshift(typed)
    const next: RemoteProvider = {
      ...draft,
      name,
      baseUrl,
      apiKey: draft.apiKey.trim(),
      models,
      defaultModel: typed || models[0],
    }
    await saveProvider(next)
    setDraft(null)
    setStatus({ kind: 'idle' })
  }, [draft, saveProvider, t])

  const handleDelete = useCallback((provider: RemoteProvider) => {
    setStatus({ kind: 'idle' })
    setDetailId(null)
    deleteProvider(provider.id).catch(() => {})
  }, [deleteProvider])

  const handleRefreshSaved = useCallback(async (provider: RemoteProvider) => {
    setListStatus({ kind: 'busy' })
    const result = await refreshProviderModels(provider.id)
    if (result.error) {
      setListStatus({ kind: 'error', message: t.llm.testFail.replace('{error}', result.error) })
      return
    }
    setListStatus({ kind: 'ok', message: t.llm.testOk.replace('{n}', String(result.models.length)) })
  }, [refreshProviderModels, t])

  const renderStatus = (value: Status) => (
    <>
      {value.kind === 'busy' && (
        <View style={styles.statusRow}>
          <ActivityIndicator size="small" color={colors.primary} />
          <Text style={[styles.statusText, { color: colors.textSecondary }]}>{t.llm.testing}</Text>
        </View>
      )}
      {value.kind === 'ok' && (
        <Text style={[styles.statusText, { color: '#22a06b' }]}>{value.message}</Text>
      )}
      {value.kind === 'error' && (
        <Text style={[styles.statusText, { color: '#e5484d' }]}>{value.message}</Text>
      )}
    </>
  )

  const renderList = () => (
    <>
      <Text style={[styles.desc, { color: colors.textSecondary }]}>{t.llm.providersDesc}</Text>
      {renderStatus(listStatus)}

      {providers.length === 0 ? (
        <Text style={[styles.empty, { color: colors.textSecondary }]}>{t.llm.noProviders}</Text>
      ) : (
        providers.map(provider => {
          const activeModel = resolveModel(provider, selection)
          const isCurrent = selection.providerId === provider.id && (mode !== 'agent' || agentBackend === 'remote')
          return (
            <View
              key={provider.id}
              style={[styles.card, { borderColor: colors.border, backgroundColor: colors.background }]}
            >
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => {
                  setModelFilter('')
                  setListStatus({ kind: 'idle' })
                  setDetailId(provider.id)
                }}
              >
                <View style={styles.cardHeader}>
                  <Text style={[styles.cardTitle, { color: colors.text }]}>{provider.name}</Text>
                  {isCurrent && (
                    <Text style={[styles.badge, { color: colors.primary }]}>●</Text>
                  )}
                </View>
                <Text style={[styles.cardSub, { color: colors.textSecondary }]} numberOfLines={1}>
                  {provider.baseUrl}
                </Text>
                <Text style={[styles.cardSub, { color: colors.textSecondary }]} numberOfLines={1}>
                  {t.llm.model}: {isCurrent ? activeModel : provider.defaultModel || provider.models[0] || '-'}
                  {provider.models.length > 0 ? ` · ${t.llm.modelCount.replace('{n}', String(provider.models.length))}` : ''}
                </Text>
              </TouchableOpacity>
              <View style={styles.cardActions}>
                <TouchableOpacity
                  onPress={() => handleRefreshSaved(provider)}
                  style={styles.linkBtn}
                  disabled={listStatus.kind === 'busy'}
                >
                  <Text style={[styles.link, { color: colors.primary }]}>{t.llm.fetchModels}</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => startEdit(provider)} style={styles.linkBtn}>
                  <Text style={[styles.link, { color: colors.primary }]}>{t.llm.editProvider}</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => handleDelete(provider)} style={styles.linkBtn}>
                  <Text style={[styles.link, { color: colors.error }]}>{t.llm.delete}</Text>
                </TouchableOpacity>
              </View>
            </View>
          )
        })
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

  const renderDetail = () => {
    const provider = providers.find(p => p.id === detailId)
    if (!provider) return null
    const activeModel = resolveModel(provider, selection)
    const isCurrent = selection.providerId === provider.id && (mode !== 'agent' || agentBackend === 'remote')
    const query = modelFilter.trim().toLowerCase()
    const models = query
      ? provider.models.filter(m => m.toLowerCase().includes(query))
      : provider.models
    return (
      <>
        <TouchableOpacity
          style={styles.backRow}
          onPress={() => setDetailId(null)}
        >
          <Text style={[styles.backText, { color: colors.primary }]}>‹ {t.llm.providers}</Text>
        </TouchableOpacity>
        <Text style={[styles.detailTitle, { color: colors.text }]}>{provider.name}</Text>
        <Text style={[styles.cardSub, { color: colors.textSecondary }]} numberOfLines={1}>
          {provider.baseUrl}
        </Text>
        <View style={styles.detailActions}>
          <TouchableOpacity
            style={[styles.secondaryBtn, { borderColor: colors.border, flex: 1 }]}
            onPress={() => handleRefreshSaved(provider)}
            disabled={listStatus.kind === 'busy'}
          >
            <Text style={[styles.secondaryBtnText, { color: colors.text }]}>{t.llm.fetchModels}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.secondaryBtn, { borderColor: colors.border, flex: 1 }]}
            onPress={() => startEdit(provider)}
          >
            <Text style={[styles.secondaryBtnText, { color: colors.text }]}>{t.llm.editProvider}</Text>
          </TouchableOpacity>
        </View>
        {renderStatus(listStatus)}

        {provider.models.length > 8 && (
          <TextInput
            style={[styles.input, { color: colors.text, borderColor: colors.border, marginTop: 10 }]}
            value={modelFilter}
            onChangeText={setModelFilter}
            placeholder={t.llm.searchModel}
            placeholderTextColor={colors.textSecondary}
            autoCapitalize="none"
            autoCorrect={false}
          />
        )}
        <Text style={[styles.formLabel, { color: colors.textSecondary }]}>
          {t.llm.modelCount.replace('{n}', String(provider.models.length))}
        </Text>
        {provider.models.length === 0 ? (
          <Text style={[styles.empty, { color: colors.textSecondary }]}>{t.llm.noModelsFetched}</Text>
        ) : (
          models.map(model => {
            const selected = isCurrent && activeModel === model
            const isDefault = provider.defaultModel === model
            return (
              <TouchableOpacity
                key={model}
                style={[
                  styles.modelRow,
                  {
                    borderColor: selected ? colors.primary : colors.border,
                    backgroundColor: selected ? colors.primary + '18' : 'transparent',
                  },
                ]}
                onPress={() => {
                  selectProvider(provider.id, model).then(onClose).catch(() => {})
                }}
              >
                <Text
                  style={[styles.modelRowText, { color: selected ? colors.primary : colors.text }]}
                  numberOfLines={1}
                >
                  {model}
                </Text>
                {selected ? (
                  <Text style={[styles.modelTag, { color: colors.primary }]}>✓ {t.llm.selected}</Text>
                ) : isDefault ? (
                  <Text style={[styles.modelTag, { color: colors.textSecondary }]}>{t.llm.defaultModel}</Text>
                ) : null}
              </TouchableOpacity>
            )
          })
        )}
      </>
    )
  }

  const draftModels = useMemo(() => {
    if (!draft) return []
    const query = draftFilter.trim().toLowerCase()
    return query
      ? draft.models.filter(m => m.toLowerCase().includes(query))
      : draft.models
  }, [draft, draftFilter])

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
            {draft.models.length > 8 && (
              <TextInput
                style={[styles.input, { color: colors.text, borderColor: colors.border, marginBottom: 8 }]}
                value={draftFilter}
                onChangeText={setDraftFilter}
                placeholder={t.llm.searchModel}
                placeholderTextColor={colors.textSecondary}
                autoCapitalize="none"
                autoCorrect={false}
              />
            )}
            <ScrollView style={styles.modelList} nestedScrollEnabled keyboardShouldPersistTaps="handled">
              <View style={styles.chips}>
                {draftModels.map(model => (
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
            </ScrollView>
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

        {renderStatus(status)}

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
              {draft ? t.llm.editProvider : detailId ? t.llm.models : t.llm.manageProviders}
            </Text>
            <TouchableOpacity onPress={onClose} hitSlop={12}>
              <Text style={[styles.close, { color: colors.textSecondary }]}>✕</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.body} keyboardShouldPersistTaps="handled">
            {draft ? renderForm() : detailId ? renderDetail() : renderList()}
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
  modelList: {
    maxHeight: 220,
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
  backRow: {
    paddingVertical: 6,
  },
  backText: {
    fontSize: 14,
    fontWeight: '600',
  },
  detailTitle: {
    fontSize: 16,
    fontWeight: '700',
    marginTop: 4,
  },
  detailActions: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 12,
  },
  modelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 6,
    gap: 8,
  },
  modelRowText: {
    flex: 1,
    fontSize: 13,
  },
  modelTag: {
    fontSize: 11,
    fontWeight: '600',
  },
})

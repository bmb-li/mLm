import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'

import { useTheme } from '../contexts/ThemeContext'
import { useI18n } from '../contexts/I18nContext'
import { useLlm } from '../contexts/LlmContext'
import { useModelContext } from '../contexts/ModelContext'
import { useStoredCustomModels } from '../hooks/useStoredSetting'
import { resolveModel } from '../services/llm'
import type { CustomModel } from '../utils/storage'

type AgentModelPickerModalProps = {
  visible: boolean
  onClose: () => void
  onManageProviders: () => void
  onOpenVm: () => void
}

/**
 * Picks which model the VM agent talks to: either a local llama.rn model or a
 * remote provider + model. Kept separate from ProviderManagerModal so the
 * agent backend can be switched without leaving agent mode.
 */
export default function AgentModelPickerModal({
  visible,
  onClose,
  onManageProviders,
  onOpenVm,
}: AgentModelPickerModalProps) {
  const { theme } = useTheme()
  const { t } = useI18n()
  const colors = theme.colors
  const {
    providers,
    selection,
    activeProvider,
    agentBackend,
    agentModel,
    selectAgentLocal,
    selectAgentProvider,
    refreshProviderModels,
  } = useLlm()
  const {
    activeModelName,
    isModelReady,
    isLoading,
    initProgress,
    loadModel,
  } = useModelContext()
  const { value: customModels, reload: reloadModels } = useStoredCustomModels()

  const [providerView, setProviderView] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const [status, setStatus] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState<string | null>(null)
  /** Model currently being loaded into llama.rn. */
  const [loadingLocal, setLoadingLocal] = useState<string | null>(null)

  useEffect(() => {
    if (!visible) {
      setProviderView(null)
      setFilter('')
      setStatus(null)
      setLoadingLocal(null)
    } else {
      reloadModels().catch(() => {})
    }
  }, [visible, reloadModels])

  const localModels = useMemo(() => {
    const list = (customModels || []).filter(m => (m.localPath || '').includes('/llm/'))
    if (activeModelName && !list.some(m => m.id === activeModelName)) {
      // The loaded model is not in the scan (e.g. imported elsewhere): still show it.
      list.unshift({
        id: activeModelName,
        repo: 'local',
        filename: `${activeModelName}.gguf`,
        quantization: 'Unknown',
        addedAt: 0,
      } as CustomModel)
    }
    return list
  }, [customModels, activeModelName])

  const handlePickLocal = useCallback(async (model: CustomModel) => {
    try {
      const alreadyLoaded = isModelReady && activeModelName === model.id
      if (!alreadyLoaded) {
        if (!model.localPath) {
          Alert.alert(t.common.error, t.llm.localUnavailable)
          return
        }
        setLoadingLocal(model.id)
        setStatus(null)
        await loadModel(
          model.localPath,
          model.id,
          model.mmprojLocalPath,
          (model as any).vocoderLocalPath,
        )
      }
      await selectAgentLocal()
      setLoadingLocal(null)
      onClose()
    } catch (error: any) {
      setLoadingLocal(null)
      Alert.alert(t.common.error, error?.message || String(error))
    }
  }, [isModelReady, activeModelName, loadModel, selectAgentLocal, onClose, t])

  const handlePickRemoteModel = useCallback(async (providerId: string, model: string) => {
    await selectAgentProvider(providerId, model)
    onClose()
  }, [selectAgentProvider, onClose])

  const handleRefresh = useCallback(async (providerId: string) => {
    setRefreshing(providerId)
    setStatus(null)
    const result = await refreshProviderModels(providerId)
    setRefreshing(null)
    if (result.error) {
      setStatus(t.llm.testFail.replace('{error}', result.error))
    } else {
      setStatus(t.llm.testOk.replace('{n}', String(result.models.length)))
    }
  }, [refreshProviderModels, t])

  const renderProviderDetail = (providerId: string) => {
    const provider = providers.find(p => p.id === providerId)
    if (!provider) return null
    const query = filter.trim().toLowerCase()
    const models = query
      ? provider.models.filter(m => m.toLowerCase().includes(query))
      : provider.models
    const activeModel = selection.providerId === provider.id
      ? (selection.model || resolveModel(provider, selection))
      : null
    return (
      <>
        <TouchableOpacity style={styles.backRow} onPress={() => { setProviderView(null); setFilter(''); setStatus(null) }}>
          <Text style={[styles.backText, { color: colors.primary }]}>{t.llm.providers}</Text>
        </TouchableOpacity>
        <Text style={[styles.providerTitle, { color: colors.text }]}>{provider.name}</Text>
        <Text style={[styles.providerSub, { color: colors.textSecondary }]} numberOfLines={1}>
          {provider.baseUrl}
        </Text>
        <TouchableOpacity
          style={[styles.secondaryBtn, { borderColor: colors.border, marginTop: 10 }]}
          onPress={() => handleRefresh(provider.id)}
          disabled={refreshing === provider.id}
        >
          {refreshing === provider.id ? (
            <ActivityIndicator size="small" color={colors.primary} />
          ) : (
            <Text style={[styles.secondaryBtnText, { color: colors.text }]}>{t.llm.fetchModels}</Text>
          )}
        </TouchableOpacity>
        {status ? (
          <Text style={[styles.statusText, { color: colors.textSecondary }]}>{status}</Text>
        ) : null}
        {provider.models.length > 8 && (
          <TextInput
            style={[styles.input, { color: colors.text, borderColor: colors.border, marginTop: 10 }]}
            value={filter}
            onChangeText={setFilter}
            placeholder={t.llm.searchModel}
            placeholderTextColor={colors.textSecondary}
            autoCapitalize="none"
            autoCorrect={false}
          />
        )}
        <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>
          {t.llm.modelCount.replace('{n}', String(provider.models.length))}
        </Text>
        {provider.models.length === 0 ? (
          <Text style={[styles.empty, { color: colors.textSecondary }]}>{t.llm.noModelsFetched}</Text>
        ) : (
          models.map(model => {
            const selected = agentBackend === 'remote' && activeModel === model
            const isDefault = provider.defaultModel === model
            return (
              <TouchableOpacity
                key={model}
                style={[
                  styles.row,
                  {
                    borderColor: selected ? colors.primary : colors.border,
                    backgroundColor: selected ? colors.primary + '18' : 'transparent',
                  },
                ]}
                onPress={() => handlePickRemoteModel(provider.id, model).catch(() => {})}
              >
                <Text
                  style={[styles.rowText, { color: selected ? colors.primary : colors.text }]}
                  numberOfLines={1}
                >
                  {model}
                </Text>
                {selected ? (
                  <Text style={[styles.tag, { color: colors.primary }]}>✓ {t.llm.selected}</Text>
                ) : isDefault ? (
                  <Text style={[styles.tag, { color: colors.textSecondary }]}>{t.llm.defaultModel}</Text>
                ) : null}
              </TouchableOpacity>
            )
          })
        )}
      </>
    )
  }

  const renderRoot = () => (
    <>
      <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>{t.llm.modeLocal}</Text>
      {localModels.length === 0 ? (
        <Text style={[styles.empty, { color: colors.textSecondary }]}>{t.llm.localUnavailable}</Text>
      ) : (
        localModels.map(model => {
          const selected = agentBackend === 'local' && activeModelName === model.id && isModelReady
          const loadingThis = loadingLocal === model.id || (isLoading && loadingLocal === model.id)
          return (
            <TouchableOpacity
              key={model.id}
              style={[
                styles.row,
                {
                  borderColor: selected ? colors.primary : colors.border,
                  backgroundColor: selected ? colors.primary + '18' : 'transparent',
                },
              ]}
              onPress={() => handlePickLocal(model)}
              disabled={isLoading}
            >
              <Text
                style={[styles.rowText, { color: selected ? colors.primary : colors.text }]}
                numberOfLines={1}
              >
                {model.id}
              </Text>
              {loadingThis ? (
                <View style={styles.loadingRow}>
                  <ActivityIndicator size="small" color={colors.primary} />
                  <Text style={[styles.tag, { color: colors.primary }]}>
                    {isLoading ? `${initProgress}%` : '…'}
                  </Text>
                </View>
              ) : selected ? (
                <Text style={[styles.tag, { color: colors.primary }]}>✓ {t.llm.selected}</Text>
              ) : isModelReady && activeModelName === model.id ? (
                <Text style={[styles.tag, { color: colors.textSecondary }]}>{t.models.loaded}</Text>
              ) : null}
            </TouchableOpacity>
          )
        })
      )}
      {isLoading && loadingLocal === null ? (
        <View style={styles.loadingRow}>
          <ActivityIndicator size="small" color={colors.primary} />
          <Text style={[styles.tag, { color: colors.primary }]}>
            {t.models.initializing} {initProgress}%
          </Text>
        </View>
      ) : null}

      <Text style={[styles.sectionLabel, { color: colors.textSecondary, marginTop: 16 }]}>
        {t.llm.modeRemote}
      </Text>
      {providers.length === 0 ? (
        <Text style={[styles.empty, { color: colors.textSecondary }]}>{t.llm.remoteUnavailable}</Text>
      ) : (
        providers.map(provider => {
          const selected = agentBackend === 'remote' && selection.providerId === provider.id
          const model = selection.providerId === provider.id
            ? (selection.model || resolveModel(provider, selection))
            : (provider.defaultModel || provider.models[0] || '-')
          return (
            <TouchableOpacity
              key={provider.id}
              style={[
                styles.row,
                {
                  borderColor: selected ? colors.primary : colors.border,
                  backgroundColor: selected ? colors.primary + '18' : 'transparent',
                },
              ]}
              onPress={() => { setFilter(''); setStatus(null); setProviderView(provider.id) }}
            >
              <View style={styles.providerText}>
                <Text style={[styles.rowTitle, { color: colors.text }]} numberOfLines={1}>
                  {provider.name}
                </Text>
                <Text style={[styles.providerSub, { color: colors.textSecondary }]} numberOfLines={1}>
                  {model}
                </Text>
              </View>
              {selected ? (
                <Text style={[styles.tag, { color: colors.primary }]}>✓ {t.llm.selected}</Text>
              ) : (
                <Text style={[styles.chevron, { color: colors.textSecondary }]}>›</Text>
              )}
            </TouchableOpacity>
          )
        })
      )}

      <View style={styles.footer}>
        <TouchableOpacity
          style={[styles.secondaryBtn, { borderColor: colors.border, flex: 1 }]}
          onPress={() => { onClose(); onManageProviders() }}
        >
          <Text style={[styles.secondaryBtnText, { color: colors.text }]}>{t.llm.manageProviders}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.secondaryBtn, { borderColor: colors.border, flex: 1 }]}
          onPress={() => { onClose(); onOpenVm() }}
        >
          <Text style={[styles.secondaryBtnText, { color: colors.text }]}>{t.vm.title}</Text>
        </TouchableOpacity>
      </View>
      {activeProvider && agentBackend === 'remote' ? (
        <Text style={[styles.hint, { color: colors.textSecondary }]}>
          {t.llm.modeAgent}: {activeProvider.name} · {agentModel}
        </Text>
      ) : null}
    </>
  )

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { backgroundColor: colors.surface }]}>
          <View style={styles.header}>
            <Text style={[styles.title, { color: colors.text }]}>
              {providerView ? t.llm.models : `${t.llm.modeAgent} · ${t.llm.model}`}
            </Text>
            <TouchableOpacity onPress={onClose} hitSlop={12}>
              <Text style={[styles.close, { color: colors.textSecondary }]}>✕</Text>
            </TouchableOpacity>
          </View>
          <ScrollView style={styles.body} keyboardShouldPersistTaps="handled">
            {providerView ? renderProviderDetail(providerView) : renderRoot()}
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
  sectionLabel: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 6,
    marginBottom: 8,
  },
  row: {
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
  rowText: {
    flex: 1,
    fontSize: 14,
  },
  rowTitle: {
    fontSize: 14,
    fontWeight: '600',
  },
  providerText: {
    flex: 1,
  },
  providerTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  providerSub: {
    fontSize: 12,
    marginTop: 2,
  },
  tag: {
    fontSize: 11,
    fontWeight: '600',
  },
  chevron: {
    fontSize: 20,
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  empty: {
    fontSize: 13,
    paddingVertical: 12,
    textAlign: 'center',
  },
  footer: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 16,
  },
  secondaryBtn: {
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 11,
    paddingHorizontal: 10,
    alignItems: 'center',
  },
  secondaryBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  backRow: {
    paddingVertical: 4,
  },
  backText: {
    fontSize: 14,
    fontWeight: '600',
  },
  input: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  statusText: {
    fontSize: 12,
    marginTop: 8,
  },
  hint: {
    fontSize: 11,
    marginTop: 10,
    textAlign: 'center',
  },
})

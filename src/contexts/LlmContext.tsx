/**
 * Keeps the active backend (local llama.rn / remote provider / VM agent) in one
 * place so every screen asks the same question: "give me a client".
 */

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

import { useModelContext } from './ModelContext'
import { useServer } from './ServerContext'
import { ensureAgentRunning } from '../services/vm/ensureAgent'
import { setActiveSelection } from '../services/llm/activeSelection'
import { createMlmAgentClient } from '../services/agent/mlmAgentClient'
import {
  DEFAULT_AGENT_SETTINGS,
  loadAgentSettings,
  type AgentSettings,
} from '../services/agent/agentSettings'
import {
  applyFetchedModels,
  createLocalClient,
  createRemoteClient,
  fetchProviderModels,
  loadProviders,
  loadSelection,
  providerCapabilities,
  reconcileSelectionForProvider,
  removeProvider as removeProviderFromList,
  resolveModel,
  saveProviders,
  saveSelection,
  upsertProvider,
  DEFAULT_SELECTION,
  type FetchModelsResult,
  type LlmClient,
  type LlmSelection,
  type RemoteProvider,
  type SelectionMode,
} from '../services/llm'

export interface LlmState {
  ready: boolean
  mode: SelectionMode
  selection: LlmSelection
  /** Client for the current mode; null when nothing usable is configured yet. */
  client: LlmClient | null
  providers: RemoteProvider[]
  activeProvider: RemoteProvider | null
  /** Model id that will be sent to a remote provider. */
  activeModelId: string | null
  /** Human readable label for the model bar. */
  activeLabel: string
  /** Backend the VM agent should use. */
  agentBackend: 'local' | 'remote'
  /** Model id the agent will request from mLm's server. */
  agentModel: string
  setAgentBackend: (backend: 'local' | 'remote') => Promise<void>
  /** Pick the local llama.rn model for the agent (keeps agent mode). */
  selectAgentLocal: () => Promise<void>
  /** Pick a remote provider (and model) for the agent (keeps agent mode). */
  selectAgentProvider: (providerId: string, model?: string) => Promise<void>
  setMode: (mode: SelectionMode) => Promise<void>
  selectProvider: (providerId: string, model?: string) => Promise<void>
  selectModel: (model: string) => Promise<void>
  saveProvider: (provider: RemoteProvider) => Promise<void>
  deleteProvider: (providerId: string) => Promise<void>
  /** Fetch `/models` for a saved provider and persist the refreshed list. */
  refreshProviderModels: (providerId: string) => Promise<FetchModelsResult>
  reload: () => Promise<void>
}

const LlmContext = createContext<LlmState | null>(null)

export function LlmProvider({ children }: { children: React.ReactNode }) {
  const { context, activeModelName, multimodalSupport } = useModelContext()
  const server = useServer()

  const [ready, setReady] = useState(false)
  const [providers, setProviders] = useState<RemoteProvider[]>([])
  const [selection, setSelection] = useState<LlmSelection>({ ...DEFAULT_SELECTION })
  const [agentSettings, setAgentSettings] = useState<AgentSettings>({ ...DEFAULT_AGENT_SETTINGS })
  // 智能体进程是共享的，客户端要保持同一个实例（它会记录启动状态）。
  const mlmAgentRef = useRef<ReturnType<typeof createMlmAgentClient> | null>(null)
  const selectionRef = useRef(selection)
  selectionRef.current = selection
  const providersRef = useRef(providers)
  providersRef.current = providers

  const applySelection = useCallback(async (next: LlmSelection) => {
    setSelection(next)
    selectionRef.current = next
    await saveSelection(next)
  }, [])

  const reload = useCallback(async () => {
    const [savedProviders, savedSelection, savedAgent] = await Promise.all([
      loadProviders(),
      loadSelection(),
      loadAgentSettings(),
    ])
    setProviders(savedProviders)
    setSelection(savedSelection)
    selectionRef.current = savedSelection
    setAgentSettings(savedAgent)
    setReady(true)
  }, [])

  useEffect(() => {
    reload().catch(() => setReady(true))
  }, [reload])

  // The TCP server reads this snapshot per request (it cannot use hooks).
  useEffect(() => {
    setActiveSelection({ mode: selection.mode, providers, selection })
  }, [selection, providers])

  // The provider manager shows which provider is selected even while another
  // mode is active, so resolve it regardless of the current mode.
  const activeProvider = useMemo(() => {
    const explicit = providers.find(p => p.id === selection.providerId)
    return explicit || providers[0] || null
  }, [providers, selection.providerId])

  const client = useMemo<LlmClient | null>(() => {
    if (selection.mode === 'remote') {
      if (!activeProvider) return null
      return createRemoteClient({
        provider: activeProvider,
        model: resolveModel(activeProvider, selection),
        capabilities: providerCapabilities(activeProvider),
      })
    }
    if (selection.mode === 'agent') {
      // mLm-agent 跑在 VM 里，通过 stdin/stdout 管道通信：没有端口，
      // 模型请求由它自己打到 127.0.0.1:8889。
      if (!mlmAgentRef.current) {
        mlmAgentRef.current = createMlmAgentClient({ label: 'mLm-agent' })
      }
      return mlmAgentRef.current
    }
    if (!context) return null
    return createLocalClient({
      context,
      modelName: activeModelName,
      vision: !!multimodalSupport?.vision,
    })
  }, [selection, activeProvider, context, activeModelName, multimodalSupport, agentSettings])

  const agentBackend: 'local' | 'remote' = selection.agentBackend || (activeProvider ? 'remote' : 'local')

  /** Model id the agent should use, following the agent backend setting. */
  const agentModel = useMemo(() => {
    if (agentBackend === 'remote') {
      return activeProvider ? resolveModel(activeProvider, selection) : 'default'
    }
    return activeModelName || 'default'
  }, [agentBackend, activeProvider, selection, activeModelName])

  const setAgentBackend = useCallback(async (backend: 'local' | 'remote') => {
    await applySelection({ ...selectionRef.current, agentBackend: backend })
  }, [applySelection])

  const selectAgentLocal = useCallback(async () => {
    await applySelection({ ...selectionRef.current, agentBackend: 'local' })
  }, [applySelection])

  const selectAgentProvider = useCallback(async (providerId: string, model?: string) => {
    const provider = providersRef.current.find(p => p.id === providerId) || providersRef.current[0]
    if (!provider) return
    const current = selectionRef.current
    await applySelection({
      ...current,
      agentBackend: 'remote',
      providerId: provider.id,
      model: model || resolveModel(provider, { ...current, providerId: provider.id }),
    })
  }, [applySelection])

  // Switching to agent mode is the user's "boot the VM" gesture: make sure the
  // agent runtime is actually running and pointed at this app's server.
  useEffect(() => {
    if (selection.mode !== 'agent') return
    let cancelled = false
    void (async () => {
      // The agent is a separate process, so it can only reach the model through
      // the local API. Plain local chat never needs this. Start it on demand
      // instead of asking the user to flip a switch on another tab.
      if (!server.state.isRunning) {
        try {
          await server.startServer()
        } catch (error: any) {
          console.warn('[llm] could not start the local API server:', error?.message || error)
        }
      }
      const result = await ensureAgentRunning(agentModel)
      if (!cancelled && result.reason === 'failed') {
        console.warn('[llm] agent auto-start failed:', result.error)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [selection.mode, agentModel, server.state.isRunning])

  const setMode = useCallback(async (mode: SelectionMode) => {
    const current = selectionRef.current
    if (mode === 'remote') {
      const provider = providers.find(p => p.id === current.providerId) || providers[0]
      await applySelection({
        mode,
        providerId: provider?.id,
        model: provider ? resolveModel(provider, { mode, providerId: provider.id }) : undefined,
      })
      return
    }
    await applySelection({ mode })
  }, [applySelection, providers])

  const selectProvider = useCallback(async (providerId: string, model?: string) => {
    const current = selectionRef.current
    const provider = providersRef.current.find(p => p.id === providerId)
    const nextModel = model || (provider ? resolveModel(provider, { ...current, providerId }) : undefined)
    // Picking a provider while the agent is active keeps agent mode and just
    // switches the agent's backend to that remote provider.
    if (current.mode === 'agent') {
      await applySelection({ ...current, agentBackend: 'remote', providerId, model: nextModel })
      return
    }
    await applySelection({ mode: 'remote', providerId, model: nextModel })
  }, [applySelection])

  const selectModel = useCallback(async (model: string) => {
    const current = selectionRef.current
    await applySelection({ ...current, model })
  }, [applySelection])

  const saveProvider = useCallback(async (provider: RemoteProvider) => {
    const existing = providersRef.current
    const isNew = !existing.some(p => p.id === provider.id)
    // Keep the saved default inside the model list so the bar never shows a stale id.
    const models = Array.from(new Set((provider.models || []).filter(Boolean)))
    const normalized: RemoteProvider = {
      ...provider,
      models,
      defaultModel:
        provider.defaultModel && (!models.length || models.includes(provider.defaultModel))
          ? provider.defaultModel
          : models[0],
    }
    const next = upsertProvider(existing, normalized)
    providersRef.current = next
    setProviders(next)
    await saveProviders(next)

    const current = selectionRef.current
    if (!current.providerId && isNew) {
      // Auto-select the first provider so a mode has a target, but never pull
      // local/agent mode over to remote just because a provider was saved.
      await applySelection({
        ...current,
        providerId: normalized.id,
        model: current.model || resolveModel(normalized, current),
      })
      return
    }
    // Editing the active provider and changing its default model: follow the
    // new default so the chat's selector bar updates after Save/fetch.
    const previous = existing.find(p => p.id === normalized.id)
    if (
      current.providerId === normalized.id &&
      previous &&
      previous.defaultModel !== normalized.defaultModel &&
      normalized.defaultModel
    ) {
      await applySelection({ ...current, model: normalized.defaultModel })
      return
    }
    // Editing the active provider: if its model list changed, drop a pinned
    // model that disappeared so the selector bar updates immediately.
    const reconciled = reconcileSelectionForProvider(current, normalized)
    if (reconciled) await applySelection(reconciled)
  }, [applySelection])

  const refreshProviderModels = useCallback(async (providerId: string): Promise<FetchModelsResult> => {
    const provider = providersRef.current.find(p => p.id === providerId)
    if (!provider) return { models: [], error: 'provider not found' }
    const result = await fetchProviderModels(provider)
    if (result.error) return result
    await saveProvider(applyFetchedModels(provider, result.models))
    return result
  }, [saveProvider])

  const deleteProvider = useCallback(async (providerId: string) => {
    const next = removeProviderFromList(providers, providerId)
    setProviders(next)
    await saveProviders(next)
    const current = selectionRef.current
    if (current.providerId === providerId) {
      const fallback = next[0]
      await applySelection(
        fallback
          ? { mode: current.mode, providerId: fallback.id, model: resolveModel(fallback, current) }
          : { mode: 'local' },
      )
    }
  }, [providers, applySelection])

  const activeModelId = useMemo(() => {
    if (selection.mode !== 'remote') return activeModelName
    if (!activeProvider) return null
    return resolveModel(activeProvider, selection)
  }, [selection, activeProvider, activeModelName])

  const activeLabel = useMemo(() => {
    if (selection.mode === 'remote') {
      if (!activeProvider) return ''
      return `${activeProvider.name} · ${activeModelId || ''}`.trim()
    }
    if (selection.mode === 'agent') return ''
    return activeModelName || ''
  }, [selection.mode, activeProvider, activeModelId, activeModelName])

  return (
    <LlmContext.Provider value={{
      ready, mode: selection.mode, selection, client, providers, activeProvider,
      activeModelId, activeLabel,
      agentBackend, agentModel, setAgentBackend, selectAgentLocal, selectAgentProvider,
      setMode, selectProvider, selectModel, saveProvider, deleteProvider, refreshProviderModels, reload,
    }}>
      {children}
    </LlmContext.Provider>
  )
}

export function useLlm(): LlmState {
  const ctx = useContext(LlmContext)
  if (!ctx) throw new Error('useLlm must be used within LlmProvider')
  return ctx
}
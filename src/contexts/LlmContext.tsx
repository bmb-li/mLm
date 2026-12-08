/**
 * Keeps the active backend (local llama.rn / remote provider / VM agent) in one
 * place so every screen asks the same question: "give me a client".
 */

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

import { useModelContext } from './ModelContext'
import { useServer } from './ServerContext'
import { ensureAgentRunning } from '../services/vm/ensureAgent'
import { setActiveSelection } from '../services/llm/activeSelection'
import { AcpClient } from '../services/agent/AcpClient'
import { createAgentClient } from '../services/agent/agentClient'
import { createStdioSocket } from '../services/agent/stdioTransport'
import {
  DEFAULT_AGENT_SETTINGS,
  loadAgentSettings,
  type AgentSettings,
} from '../services/agent/agentSettings'
import {
  createLocalClient,
  createRemoteClient,
  loadProviders,
  loadSelection,
  providerCapabilities,
  removeProvider as removeProviderFromList,
  resolveModel,
  saveProviders,
  saveSelection,
  upsertProvider,
  DEFAULT_SELECTION,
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
  setMode: (mode: SelectionMode) => Promise<void>
  selectProvider: (providerId: string, model?: string) => Promise<void>
  selectModel: (model: string) => Promise<void>
  saveProvider: (provider: RemoteProvider) => Promise<void>
  deleteProvider: (providerId: string) => Promise<void>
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
  const acpRef = useRef<AcpClient | null>(null)
  const selectionRef = useRef(selection)
  selectionRef.current = selection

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
      // One socket per endpoint; the client keeps the ACP session id, so it
      // must stay stable across renders.
      if (!acpRef.current) {
        acpRef.current = new AcpClient({
          url: agentSettings.url,
          token: agentSettings.token,
          // ACP rides on the agent process' stdio; the gateway WebSocket is
          // only used when a custom URL is configured.
          socketFactory: agentSettings.url.startsWith('ws://127.0.0.1')
            ? createStdioSocket
            : undefined,
        })
      }
      return createAgentClient({
        acp: acpRef.current,
        cwd: agentSettings.cwd,
        label: 'Agent',
      })
    }
    if (!context) return null
    return createLocalClient({
      context,
      modelName: activeModelName,
      vision: !!multimodalSupport?.vision,
    })
  }, [selection, activeProvider, context, activeModelName, multimodalSupport, agentSettings])

  const agentBackend: 'local' | 'remote' = selection.agentBackend || 'remote'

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
    const provider = providers.find(p => p.id === providerId)
    await applySelection({
      mode: 'remote',
      providerId,
      model: model || (provider ? resolveModel(provider, { mode: 'remote', providerId }) : undefined),
    })
  }, [applySelection, providers])

  const selectModel = useCallback(async (model: string) => {
    const current = selectionRef.current
    await applySelection({ ...current, model })
  }, [applySelection])

  const saveProvider = useCallback(async (provider: RemoteProvider) => {
    const next = upsertProvider(providers, provider)
    setProviders(next)
    await saveProviders(next)
    // Auto-select a freshly added provider so "远程" always has a target.
    const current = selectionRef.current
    if (!current.providerId || current.providerId === provider.id) {
      await applySelection({
        mode: 'remote',
        providerId: provider.id,
        model: resolveModel(provider, { mode: 'remote', providerId: provider.id }),
      })
    }
  }, [providers, applySelection])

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
      agentBackend, agentModel, setAgentBackend,
      setMode, selectProvider, selectModel, saveProvider, deleteProvider, reload,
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
/**
 * Remote provider registry + active selection, persisted in AsyncStorage.
 *
 * Deliberately dependency free apart from AsyncStorage so the module can be
 * unit tested with a mocked storage.
 */

import AsyncStorage from '@react-native-async-storage/async-storage'

import type { LlmCapabilities, LlmMode } from './types'

export const PROVIDERS_KEY = '@llm_providers'
export const SELECTION_KEY = '@llm_selection'

export type SelectionMode = LlmMode

export interface RemoteProvider {
  id: string
  /** Display name, e.g. "DeepSeek". */
  name: string
  /** Base URL without the trailing `/chat/completions`, e.g. https://api.deepseek.com/v1 */
  baseUrl: string
  apiKey: string
  /** Model ids known to this provider (cached from /models or entered by hand). */
  models: string[]
  /** Model used when the selection does not pin one. */
  defaultModel?: string
  /** Extra headers (some gateways need e.g. HTTP-Referer). */
  headers?: Record<string, string>
  capabilities?: Partial<LlmCapabilities>
  createdAt: number
}

export interface LlmSelection {
  mode: SelectionMode
  providerId?: string
  model?: string
  /**
   * Which backend the agent (VM runtime) should use. Kept separate from `mode`
   * because in agent mode the chat UI is the dashboard, yet the model may come
   * from either the local llama.rn model or a remote provider.
   */
  agentBackend?: 'local' | 'remote'
}

export const DEFAULT_SELECTION: LlmSelection = { mode: 'local' }

const DEFAULT_CAPS: LlmCapabilities = {
  tools: true,
  vision: false,
  reasoning: true,
  streaming: true,
  openaiTools: true,
}

export function providerCapabilities(provider?: RemoteProvider | null): LlmCapabilities {
  return { ...DEFAULT_CAPS, ...(provider?.capabilities || {}) }
}

/** Trim whitespace, drop trailing slashes, keep the path the user typed. */
export function normalizeBaseUrl(input: string): string {
  return (input || '').trim().replace(/\/+$/, '')
}

/** Build an endpoint URL from a provider base URL, tolerating a pasted full path. */
export function providerEndpoint(baseUrl: string, path: 'chat/completions' | 'models'): string {
  const base = normalizeBaseUrl(baseUrl)
  if (!base) return ''
  // If the user pasted the whole completions URL, strip it back to the root.
  const trimmed = base.replace(/\/chat\/completions$/, '')
  return `${trimmed}/${path}`
}

export function maskApiKey(key: string): string {
  const value = (key || '').trim()
  if (value.length <= 8) return value ? '••••' : ''
  return `${value.slice(0, 4)}••••${value.slice(-4)}`
}

export function createProviderId(): string {
  return `prov_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

export function loadProviders(): Promise<RemoteProvider[]> {
  return AsyncStorage.getItem(PROVIDERS_KEY).then(raw => {
    if (!raw) return []
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed.filter(isRemoteProvider) : []
    } catch {
      return []
    }
  })
}

function isRemoteProvider(value: any): value is RemoteProvider {
  return !!value && typeof value === 'object' && typeof value.id === 'string' && typeof value.baseUrl === 'string'
}

export function saveProviders(providers: RemoteProvider[]): Promise<void> {
  return AsyncStorage.setItem(PROVIDERS_KEY, JSON.stringify(providers))
}

export function upsertProvider(
  providers: RemoteProvider[],
  provider: RemoteProvider,
): RemoteProvider[] {
  const idx = providers.findIndex(p => p.id === provider.id)
  if (idx === -1) return [...providers, provider]
  const next = [...providers]
  next[idx] = provider
  return next
}

export function removeProvider(providers: RemoteProvider[], id: string): RemoteProvider[] {
  return providers.filter(p => p.id !== id)
}

export function loadSelection(): Promise<LlmSelection> {
  return AsyncStorage.getItem(SELECTION_KEY).then(raw => {
    if (!raw) return { ...DEFAULT_SELECTION }
    try {
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_SELECTION }
      const mode: SelectionMode = parsed.mode === 'remote' || parsed.mode === 'agent' ? parsed.mode : 'local'
      return {
        mode,
        providerId: typeof parsed.providerId === 'string' ? parsed.providerId : undefined,
        model: typeof parsed.model === 'string' ? parsed.model : undefined,
        agentBackend:
          parsed.agentBackend === 'local' || parsed.agentBackend === 'remote'
            ? parsed.agentBackend
            : undefined,
      }
    } catch {
      return { ...DEFAULT_SELECTION }
    }
  })
}

export function saveSelection(selection: LlmSelection): Promise<void> {
  return AsyncStorage.setItem(SELECTION_KEY, JSON.stringify(selection))
}

/**
 * Resolve which model id a request should use: the pinned selection wins,
 * then the provider default, then the first known model.
 */
export function resolveModel(
  provider: RemoteProvider | null | undefined,
  selection: LlmSelection,
): string {
  return selection.model || provider?.defaultModel || provider?.models?.[0] || 'default'
}

/** Pick the default model after a refresh: keep the old one if it still exists. */
export function pickDefaultModel(models: string[], current?: string): string | undefined {
  const known = models.filter(Boolean)
  if (current && known.includes(current)) return current
  return known[0] || current
}

/**
 * Apply a fresh `/models` result to a provider. Keeps the current default when
 * it is still offered, otherwise falls back to the first returned model.
 */
export function applyFetchedModels(
  provider: RemoteProvider,
  models: string[],
): RemoteProvider {
  const unique = Array.from(new Set(models.filter(Boolean)))
  return {
    ...provider,
    models: unique,
    defaultModel: pickDefaultModel(unique, provider.defaultModel),
  }
}

/**
 * If the provider's model list changed and the pinned selection points at a
 * model that no longer exists, return the corrected selection. Returns null
 * when nothing needs to change.
 */
export function reconcileSelectionForProvider(
  selection: LlmSelection,
  provider: RemoteProvider,
): LlmSelection | null {
  if (selection.providerId !== provider.id) return null
  const known = provider.models || []
  const next = pickDefaultModel(known, selection.model || provider.defaultModel)
  if (!next || next === selection.model) return null
  return { ...selection, model: next }
}

export interface FetchModelsResult {
  models: string[]
  error?: string
}

/** Ask the provider for its model list (`GET {base}/models`). */
export async function fetchProviderModels(provider: RemoteProvider): Promise<FetchModelsResult> {
  const url = providerEndpoint(provider.baseUrl, 'models')
  if (!url) return { models: [], error: 'missing base URL' }

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        ...(provider.headers || {}),
        ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
      },
    })
    if (!res.ok) {
      return { models: [], error: `HTTP ${res.status}` }
    }
    const json = await res.json()
    const list: any[] = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : []
    const models = list
      .map(item => (typeof item === 'string' ? item : item?.id))
      .filter((id: any): id is string => typeof id === 'string' && id.length > 0)
    return { models: Array.from(new Set(models)) }
  } catch (error: any) {
    return { models: [], error: error?.message || 'request failed' }
  }
}
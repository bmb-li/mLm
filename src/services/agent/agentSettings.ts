/**
 * Persisted settings for the in-VM agent endpoint (ACP over WebSocket).
 */

import AsyncStorage from '@react-native-async-storage/async-storage'

import { DEFAULT_AGENT_PORT } from '../vm/agentConfig'

export const AGENT_SETTINGS_KEY = '@llm_agent'

export interface AgentSettings {
  /** WebSocket URL of the agent gateway's ACP surface. */
  url: string
  /** Bearer token, when the gateway requires pairing. */
  token?: string
  /** Working directory offered to the agent inside the guest. */
  cwd: string
}

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  url: `ws://127.0.0.1:${DEFAULT_AGENT_PORT}/acp`,
  cwd: '/root',
}

export async function loadAgentSettings(): Promise<AgentSettings> {
  try {
    const raw = await AsyncStorage.getItem(AGENT_SETTINGS_KEY)
    if (!raw) return { ...DEFAULT_AGENT_SETTINGS }
    const parsed = JSON.parse(raw)
    return {
      url: typeof parsed?.url === 'string' && parsed.url ? parsed.url : DEFAULT_AGENT_SETTINGS.url,
      token: typeof parsed?.token === 'string' ? parsed.token : undefined,
      cwd: typeof parsed?.cwd === 'string' && parsed.cwd ? parsed.cwd : DEFAULT_AGENT_SETTINGS.cwd,
    }
  } catch {
    return { ...DEFAULT_AGENT_SETTINGS }
  }
}

export async function saveAgentSettings(settings: AgentSettings): Promise<void> {
  await AsyncStorage.setItem(AGENT_SETTINGS_KEY, JSON.stringify(settings))
}
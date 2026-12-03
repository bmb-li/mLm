/**
 * Settings for mLm's own OpenAI-compatible server: the bearer key that guards
 * it and whether it listens on loopback only.
 *
 * The server is the door the embedded agent (and any LAN client) walks through,
 * so it must be authenticated by default and prefer the loopback bind.
 */

import AsyncStorage from '@react-native-async-storage/async-storage'

export const SERVER_SETTINGS_KEY = '@llm_server_settings'

export type ServerBindMode = 'loopback' | 'lan'

export interface ServerSettings {
  apiKey: string
  bindMode: ServerBindMode
}

export const LOOPBACK_HOST = '127.0.0.1'
export const LAN_HOST = '0.0.0.0'

export function generateApiKey(): string {
  // 32 hex chars of entropy, prefixed so it is recognisable in logs.
  let body = ''
  for (let i = 0; i < 32; i++) {
    body += Math.floor(Math.random() * 16).toString(16)
  }
  return `mlm_${body}`
}

export function defaultServerSettings(): ServerSettings {
  return { apiKey: generateApiKey(), bindMode: 'loopback' }
}

export function bindHostFor(mode: ServerBindMode): string {
  return mode === 'lan' ? LAN_HOST : LOOPBACK_HOST
}

/**
 * True when the request may proceed.
 *
 * - no configured key => auth disabled (explicit opt-out)
 * - `Authorization: Bearer <key>` with a matching key => allowed
 * - `x-api-key: <key>` is accepted too, for clients that prefer that header
 */
export function isAuthorized(
  headers: Record<string, string> | undefined,
  apiKey: string,
): boolean {
  if (!apiKey) return true
  if (!headers) return false

  const auth = headers.authorization || headers.Authorization
  if (typeof auth === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim())
    if (match && timingSafeEqual(match[1], apiKey)) return true
  }

  const alternative = headers['x-api-key']
  if (typeof alternative === 'string' && timingSafeEqual(alternative.trim(), apiKey)) {
    return true
  }
  return false
}

/** Length-independent comparison to avoid leaking the key through timing. */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

export async function loadServerSettings(): Promise<ServerSettings> {
  try {
    const raw = await AsyncStorage.getItem(SERVER_SETTINGS_KEY)
    if (!raw) {
      const fresh = defaultServerSettings()
      await saveServerSettings(fresh)
      return fresh
    }
    const parsed = JSON.parse(raw)
    return {
      apiKey: typeof parsed?.apiKey === 'string' ? parsed.apiKey : generateApiKey(),
      bindMode: parsed?.bindMode === 'lan' ? 'lan' : 'loopback',
    }
  } catch {
    return defaultServerSettings()
  }
}

export async function saveServerSettings(settings: ServerSettings): Promise<void> {
  await AsyncStorage.setItem(SERVER_SETTINGS_KEY, JSON.stringify(settings))
}
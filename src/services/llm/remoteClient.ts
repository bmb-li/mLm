/**
 * Remote backend: any OpenAI-compatible chat-completions endpoint.
 *
 * Streaming uses XMLHttpRequest because React Native's `fetch` cannot expose a
 * streaming body; `responseText` grows while the request is in flight and is
 * fed through the SSE parser. Non-streaming requests fall back to `fetch`.
 */

import { isDoneSentinel, parseSseBuffer } from './sse'
import { OpenAIStreamAccumulator, resultFromCompletion, toOpenAiBody } from './openaiStream'
import { providerEndpoint, providerCapabilities, type RemoteProvider } from './providers'
import type { LlmCapabilities, LlmClient, LlmRequest, LlmResult, LlmTokenHandler } from './types'

export interface RemoteClientOptions {
  provider: RemoteProvider
  model: string
  /** Override the per-provider capability defaults. */
  capabilities?: LlmCapabilities
  /** Abort the request after this many ms with no completion. 0 disables. */
  timeoutMs?: number
}

export const DEFAULT_REMOTE_TIMEOUT_MS = 10 * 60 * 1000

function authHeaders(provider: RemoteProvider): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
    ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
    ...(provider.headers || {}),
  }
}

/**
 * Remote providers report token usage but no timings, while the chat UI shows
 * prompt/generation speed from `timings` only. Derive the same shape from wall
 * clock measurements so both backends look identical.
 */
export function attachTimings(
  result: LlmResult,
  startedAt: number,
  firstTokenAt: number,
): LlmResult {
  const finishedAt = Date.now()
  const promptMs = Math.max(0, (firstTokenAt || finishedAt) - startedAt)
  const generationMs = firstTokenAt ? Math.max(0, finishedAt - firstTokenAt) : 0
  const promptTokens = result.usage?.prompt_tokens ?? 0
  const predictedTokens = result.usage?.completion_tokens ?? 0

  return {
    ...result,
    timings: {
      prompt_n: promptTokens,
      predicted_n: predictedTokens,
      prompt_ms: promptMs,
      predicted_ms: generationMs,
      prompt_per_second: promptMs > 0 ? (promptTokens * 1000) / promptMs : 0,
      predicted_per_second: generationMs > 0 ? (predictedTokens * 1000) / generationMs : 0,
    },
  }
}

function errorMessageFromBody(raw: string): string {
  if (!raw) return ''
  try {
    const json = JSON.parse(raw)
    const message = json?.error?.message || json?.message || json?.error
    if (typeof message === 'string') return message
  } catch {
    // not JSON, fall through
  }
  return raw.slice(0, 300)
}

export function createRemoteClient(options: RemoteClientOptions): LlmClient {
  const { provider, model } = options
  const capabilities = options.capabilities || providerCapabilities(provider)
  const timeoutMs = options.timeoutMs ?? DEFAULT_REMOTE_TIMEOUT_MS

  return {
    mode: 'remote',
    label: `${provider.name} · ${model}`,
    capabilities,

    async start(req: LlmRequest, onToken?: LlmTokenHandler) {
      const url = providerEndpoint(provider.baseUrl, 'chat/completions')
      const stream = capabilities.streaming !== false && req.stream !== false
      const body = toOpenAiBody(req, { model, stream })

      if (!stream) {
        return startNonStreaming({ url, provider, body, onToken })
      }
      return startStreaming({ url, provider, body, onToken, timeoutMs })
    },

    async chat(req: LlmRequest, onToken?: LlmTokenHandler) {
      const { promise } = await this.start(req, onToken)
      return promise
    },
  }
}

interface StreamArgs {
  url: string
  provider: RemoteProvider
  body: Record<string, any>
  onToken?: LlmTokenHandler
  timeoutMs: number
}

function startStreaming({ url, provider, body, onToken, timeoutMs }: StreamArgs): {
  promise: Promise<LlmResult>
  stop: () => void
} {
  const accumulator = new OpenAIStreamAccumulator()
  const startedAt = Date.now()
  let firstTokenAt = 0
  let settled = false
  let interrupted = false
  let received = 0
  let pending = ''
  let resolvePromise!: (value: LlmResult) => void
  let rejectPromise!: (reason: Error) => void

  const promise = new Promise<LlmResult>((resolve, reject) => {
    resolvePromise = resolve
    rejectPromise = reject
  })

  const xhr = new XMLHttpRequest()
  xhr.open('POST', url)
  for (const [key, value] of Object.entries(authHeaders(provider))) {
    try {
      xhr.setRequestHeader(key, value)
    } catch {
      // Some platforms reject exotic header names; ignore rather than fail the call.
    }
  }
  if (timeoutMs > 0) xhr.timeout = timeoutMs

  const finishOk = () => {
    if (settled) return
    settled = true
    // Flush a trailing event that arrived without its blank-line terminator.
    settleFromBuffer(true)
    resolvePromise(attachTimings(accumulator.finish({ interrupted }), startedAt, firstTokenAt))
  }

  const settleFromBuffer = (flush: boolean) => {
    const raw = flush ? pending + '\n\n' : pending
    const { events, rest } = parseSseBuffer(raw)
    pending = rest
    for (const event of events) {
      if (isDoneSentinel(event.data)) continue
      let payload: any
      try {
        payload = JSON.parse(event.data)
      } catch {
        continue
      }
      const delta = accumulator.push(payload)
      if (!firstTokenAt && (delta.content || delta.reasoning_content)) {
        firstTokenAt = Date.now()
      }
      if (onToken && (delta.content || delta.reasoning_content)) onToken(delta)
    }
  }

  xhr.onprogress = () => {
    const text = xhr.responseText || ''
    if (text.length <= received) return
    pending += text.slice(received)
    received = text.length
    settleFromBuffer(false)
  }

  xhr.onload = () => {
    if (settled) return
    if (xhr.status >= 200 && xhr.status < 300) {
      const text = xhr.responseText || ''
      if (text.length > received) {
        pending += text.slice(received)
        received = text.length
      }
      finishOk()
      return
    }
    settled = true
    const detail = errorMessageFromBody(xhr.responseText || '')
    rejectPromise(new Error(`${provider.name} HTTP ${xhr.status}${detail ? `: ${detail}` : ''}`))
  }

  xhr.onerror = () => {
    if (settled) return
    settled = true
    rejectPromise(new Error(`${provider.name} network error`))
  }

  xhr.ontimeout = () => {
    if (settled) return
    settled = true
    rejectPromise(new Error(`${provider.name} request timed out`))
  }

  xhr.onabort = () => {
    if (settled) return
    settled = true
    resolvePromise(attachTimings(accumulator.finish({ interrupted: true }), startedAt, firstTokenAt))
  }

  xhr.send(JSON.stringify(body))

  return {
    promise,
    stop: () => {
      if (settled) return
      interrupted = true
      try {
        xhr.abort()
      } catch {
        // already closed
      }
    },
  }
}

interface NonStreamingArgs {
  url: string
  provider: RemoteProvider
  body: Record<string, any>
  onToken?: LlmTokenHandler
}

function startNonStreaming({ url, provider, body, onToken }: NonStreamingArgs): {
  promise: Promise<LlmResult>
  stop: () => void
} {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  let aborted = false

  const promise = (async () => {
    const res = await fetch(url, {
      method: 'POST',
      headers: authHeaders(provider),
      body: JSON.stringify(body),
      signal: controller?.signal as any,
    })
    const raw = await res.text()
    if (!res.ok) {
      throw new Error(`${provider.name} HTTP ${res.status}: ${errorMessageFromBody(raw)}`)
    }
    let payload: any
    try {
      payload = JSON.parse(raw)
    } catch {
      throw new Error(`${provider.name} returned malformed JSON`)
    }
    const result = resultFromCompletion(payload)
    if (onToken && result.text) onToken({ content: result.text, token: result.text })
    return result
  })()

  return {
    promise: promise.catch((error: any) => {
      if (aborted) {
        return { text: '', content: '', interrupted: true } as LlmResult
      }
      throw error
    }),
    stop: () => {
      aborted = true
      controller?.abort()
    },
  }
}
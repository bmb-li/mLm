/**
 * Local backend: wraps the llama.rn context the app already loads.
 *
 * Keeping the wrapper this thin means the migration from
 * `context.parallel.completion(...)` to `client.start(...)` is mechanical and
 * every existing behaviour (slot management, `stop()`, mmproj vision, tool
 * calling, `n_predict`, `reasoning_format`) is preserved exactly.
 */

import type { LlmCapabilities, LlmClient, LlmRequest, LlmResult, LlmTokenHandler } from './types'
import { normalizeResult } from './types'

export interface LocalClientOptions {
  /** llama.rn LlamaContext instance (typed loosely to avoid a hard dependency). */
  context: any
  /** Display name of the loaded model. */
  modelName?: string | null
  /** True when an mmproj was loaded alongside the model. */
  vision?: boolean
}

const LOCAL_CAPABILITIES: LlmCapabilities = {
  tools: true,
  vision: false,
  reasoning: true,
  streaming: true,
  openaiTools: true,
}

/** llama.rn's `parallel.completion` rejects request keys it does not know. */
const LOCAL_ALLOWED_KEYS = new Set([
  'messages',
  'tools',
  'tool_choice',
  'temperature',
  'top_p',
  'top_k',
  'n_predict',
  'repeat_penalty',
  'seed',
  'stop',
  'ignore_eos',
  'enable_thinking',
  'chat_template_kwargs',
  'response_format',
  'reasoning_format',
  'n_probs',
  'min_p',
  'typical_p',
  'penalty_freq',
  'penalty_present',
  'grammar',
  'json_schema',
])

/**
 * Convert the generic request into llama.rn parameters: drop remote-only keys
 * and map `max_tokens` onto `n_predict`.
 */
export function toLocalParams(req: LlmRequest): Record<string, any> {
  const params: Record<string, any> = {}
  for (const [key, value] of Object.entries(req)) {
    if (key === 'max_tokens') continue
    if (!LOCAL_ALLOWED_KEYS.has(key)) continue
    if (value === undefined) continue
    params[key] = value
  }
  if (params.n_predict === undefined && typeof req.max_tokens === 'number') {
    params.n_predict = req.max_tokens
  }
  return params
}

export function createLocalClient(options: LocalClientOptions): LlmClient {
  const { context, modelName } = options

  const capabilities: LlmCapabilities = {
    ...LOCAL_CAPABILITIES,
    vision: !!options.vision,
  }

  return {
    mode: 'local',
    label: modelName || 'Local model',
    capabilities,

    async start(req: LlmRequest, onToken?: LlmTokenHandler) {
      if (!context) {
        throw new Error('No local model is loaded')
      }
      const params = toLocalParams(req)
      const { promise, stop } = await context.parallel.completion(
        params,
        (_reqId: number, data: any) => {
          if (!onToken) return
          onToken({
            token: data?.token,
            content: data?.content,
            reasoning_content: data?.reasoning_content,
          })
        },
      )
      const result: Promise<LlmResult> = Promise.resolve(promise).then(normalizeResult)
      return { promise: result, stop }
    },

    async chat(req: LlmRequest, onToken?: LlmTokenHandler) {
      const { promise } = await this.start(req, onToken)
      return promise
    },
  }
}
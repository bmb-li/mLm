/**
 * Shared LLM client abstraction.
 *
 * mLm can talk to three kinds of backends:
 *  - local  : llama.rn context running in-process
 *  - remote : any OpenAI-compatible HTTP provider
 *  - agent  : (later) an agent runtime living inside the embedded VM, driven
 *             over ACP; it reuses whichever provider mode is active
 *
 * The interface is shaped to match the existing llama.rn call convention
 * (`const { promise, stop } = await ctx.parallel.completion(params, onToken)`)
 * so screens can migrate with minimal changes.
 */

import type { LLMMessage } from '../../utils/llmMessages'

export type LlmMode = 'local' | 'remote' | 'agent'

export type LlmTokenHandler = (delta: LlmDelta) => void

/** Streaming delta, mirroring llama.rn's callback payload. */
export interface LlmDelta {
  /** Raw token (may be a partial UTF-8 chunk or a piece of markup). */
  token?: string
  /** Accumulated-or-partial visible content, same semantics as llama.rn. */
  content?: string
  reasoning_content?: string
}

export interface LlmRequest {
  /**
   * Chat messages. Typed loosely because llama.rn also accepts multimodal
   * content parts (image_url / input_audio) that the shared LLMMessage type
   * does not model yet.
   */
  messages: any[]
  tools?: any
  tool_choice?: any
  temperature?: number
  top_p?: number
  top_k?: number
  /** llama.rn spelling of the max output token budget. */
  n_predict?: number
  /** OpenAI spelling; remote clients accept both. */
  max_tokens?: number
  repeat_penalty?: number
  seed?: number
  stop?: string[]
  ignore_eos?: boolean
  enable_thinking?: boolean
  chat_template_kwargs?: Record<string, any>
  response_format?: any
  reasoning_format?: 'auto' | 'none'
  /** Anything else is forwarded verbatim to the local backend. */
  [key: string]: any
}

export interface LlmUsage {
  prompt_tokens?: number
  completion_tokens?: number
  total_tokens?: number
}

export interface LlmResult {
  /** Final assistant text. */
  text: string
  /** Alias kept for llama.rn call sites. */
  content: string
  reasoning_content?: string
  tool_calls?: any[]
  timings?: any
  interrupted?: boolean
  usage?: LlmUsage
  finish_reason?: string
}

export interface LlmCapabilities {
  tools: boolean
  vision: boolean
  reasoning: boolean
  streaming: boolean
  /** true when the backend exposes an OpenAI-ish tools protocol. */
  openaiTools?: boolean
}

export interface LlmClient {
  readonly mode: LlmMode
  /** Human readable label shown in the model bar. */
  readonly label: string
  readonly capabilities: LlmCapabilities
  /**
   * Start a completion. Resolves once the request is accepted, returning the
   * pending result plus a `stop` function (same contract as llama.rn).
   */
  start(req: LlmRequest, onToken?: LlmTokenHandler): Promise<{
    promise: Promise<LlmResult>
    stop: () => void
  }>
  /** Convenience helper that awaits the full result. */
  chat(req: LlmRequest, onToken?: LlmTokenHandler): Promise<LlmResult>
}

export function emptyResult(overrides: Partial<LlmResult> = {}): LlmResult {
  return {
    text: '',
    content: '',
    ...overrides,
  }
}

/**
 * llama.rn hands back both `text` and `content`; remote providers only give
 * text. Keep the two fields in sync and fall back sensibly.
 */
export function normalizeResult(raw: any): LlmResult {
  const text = typeof raw?.content === 'string'
    ? raw.content
    : typeof raw?.text === 'string'
      ? raw.text
      : ''
  return {
    text,
    content: text,
    reasoning_content: raw?.reasoning_content,
    tool_calls: raw?.tool_calls,
    timings: raw?.timings,
    interrupted: raw?.interrupted,
    usage: raw?.usage,
    finish_reason: raw?.finish_reason,
  }
}
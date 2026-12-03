/**
 * Turns OpenAI chat-completion payloads (streamed or not) into the
 * `LlmResult` shape the app already understands, accumulating tool-call
 * fragments along the way.
 *
 * Pure logic only, so it can be unit tested without a network or a device.
 */

import type { LlmDelta, LlmResult, LlmUsage } from './types'

export interface AccumulatedToolCall {
  index: number
  id?: string
  type?: string
  function: {
    name: string
    arguments: string
  }
}

interface StreamChoiceDelta {
  content?: string | null
  reasoning_content?: string | null
  /** Some gateways use `reasoning` instead of `reasoning_content`. */
  reasoning?: string | null
  tool_calls?: Array<{
    index?: number
    id?: string
    type?: string
    function?: { name?: string | null; arguments?: string | null }
  }> | null
}

export interface StreamChoice {
  index?: number
  delta?: StreamChoiceDelta
  message?: StreamChoiceDelta & { role?: string }
  finish_reason?: string | null
  text?: string
}

export class OpenAIStreamAccumulator {
  private content = ''
  private reasoning = ''
  private finishReason: string | undefined
  private usage: LlmUsage | undefined
  private readonly toolCalls = new Map<number, AccumulatedToolCall>()

  /** Feed one decoded SSE JSON payload; returns the delta to surface to the UI. */
  push(payload: any): LlmDelta {
    if (!payload || typeof payload !== 'object') return {}
    if (payload.usage) this.usage = { ...this.usage, ...payload.usage }

    const choice: StreamChoice | undefined = Array.isArray(payload.choices)
      ? payload.choices[0]
      : undefined
    if (!choice) return {}

    if (choice.finish_reason) this.finishReason = choice.finish_reason
    const piece = choice.delta || choice.message

    // Non-streaming payloads carry `text` instead of a delta.
    if (!piece && typeof choice.text === 'string') {
      const text = choice.text
      this.content += text
      return { token: text, content: this.content }
    }
    if (!piece) return {}

    const delta: LlmDelta = {}

    const reasoningPiece = piece.reasoning_content ?? piece.reasoning
    if (typeof reasoningPiece === 'string' && reasoningPiece.length > 0) {
      this.reasoning += reasoningPiece
      delta.reasoning_content = this.reasoning
    }

    if (typeof piece.content === 'string' && piece.content.length > 0) {
      this.content += piece.content
      delta.content = this.content
      delta.token = piece.content
    }

    if (Array.isArray(piece.tool_calls)) {
      this.absorbToolCalls(piece.tool_calls)
    }

    return delta
  }

  private absorbToolCalls(fragments: NonNullable<StreamChoiceDelta['tool_calls']>): void {
    for (const fragment of fragments) {
      const index = typeof fragment.index === 'number' ? fragment.index : 0
      const current = this.toolCalls.get(index) || {
        index,
        function: { name: '', arguments: '' },
      }
      if (fragment.id) current.id = fragment.id
      if (fragment.type) current.type = fragment.type
      const name = fragment.function?.name
      if (typeof name === 'string' && name.length > 0) {
        // Providers stream the name once, but be defensive about splits.
        current.function.name = current.function.name + name
      }
      const args = fragment.function?.arguments
      if (typeof args === 'string') current.function.arguments += args
      this.toolCalls.set(index, current)
    }
  }

  get text(): string {
    return this.content
  }

  get reasoningText(): string {
    return this.reasoning
  }

  finish(extra: { interrupted?: boolean } = {}): LlmResult {
    const toolCalls = [...this.toolCalls.values()]
      .sort((a, b) => a.index - b.index)
      .map((call, i) => ({
        id: call.id || `call_${i}`,
        type: call.type || 'function',
        function: call.function,
      }))

    return {
      text: this.content,
      content: this.content,
      reasoning_content: this.reasoning || undefined,
      tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
      usage: this.usage,
      finish_reason: this.finishReason,
      interrupted: extra.interrupted,
    }
  }
}

/** Convert a non-streamed `/chat/completions` response (or its error) into LlmResult. */
export function resultFromCompletion(payload: any): LlmResult {
  const choice = Array.isArray(payload?.choices) ? payload.choices[0] : undefined
  const message = choice?.message || {}
  const text = typeof message.content === 'string' ? message.content : ''
  const reasoning = message.reasoning_content ?? message.reasoning

  const rawToolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : []
  const toolCalls = rawToolCalls.map((call: any, i: number) => ({
    id: call?.id || `call_${i}`,
    type: call?.type || 'function',
    function: {
      name: call?.function?.name || '',
      arguments: typeof call?.function?.arguments === 'string'
        ? call.function.arguments
        : JSON.stringify(call?.function?.arguments ?? {}),
    },
  }))

  return {
    text,
    content: text,
    reasoning_content: typeof reasoning === 'string' ? reasoning : undefined,
    tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
    usage: payload?.usage,
    finish_reason: choice?.finish_reason || undefined,
  }
}

/**
 * Map the app's llama.rn-flavoured request options onto the OpenAI request
 * body. Unknown keys are not forwarded so a local-only flag never leaks.
 */
export function toOpenAiBody(
  req: Record<string, any>,
  opts: { model: string; stream: boolean },
): Record<string, any> {
  const body: Record<string, any> = {
    model: opts.model,
    messages: req.messages,
    stream: opts.stream,
  }

  if (opts.stream) body.stream_options = { include_usage: true }
  if (req.tools) body.tools = req.tools
  if (req.tool_choice != null) body.tool_choice = req.tool_choice
  if (req.response_format != null) body.response_format = req.response_format

  const maxTokens = req.max_tokens ?? req.n_predict
  if (typeof maxTokens === 'number' && maxTokens > 0) body.max_tokens = maxTokens
  if (typeof req.temperature === 'number') body.temperature = req.temperature
  if (typeof req.top_p === 'number') body.top_p = req.top_p
  if (typeof req.seed === 'number') body.seed = req.seed
  if (typeof req.repeat_penalty === 'number') body.frequency_penalty = req.repeat_penalty
  if (Array.isArray(req.stop) && req.stop.length > 0) body.stop = req.stop

  return body
}
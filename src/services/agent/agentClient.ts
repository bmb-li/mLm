/**
 * Adapts the ACP client to the app's `LlmClient` interface so "agent" behaves
 * like any other backend in the chat screen: one `start()` call per turn,
 * streaming text through `onToken`, cancelling through `stop()`.
 */

import type { LlmCapabilities, LlmClient, LlmRequest, LlmResult, LlmTokenHandler } from '../llm/types'
import type { AcpClient, AcpUpdate } from './AcpClient'

export interface AgentClientOptions {
  acp: AcpClient
  /** Working directory offered to the agent (inside the VM). */
  cwd?: string
  label?: string
  /** Optional system preamble prepended to the first user turn. */
  systemPreamble?: string
}

const AGENT_CAPABILITIES: LlmCapabilities = {
  tools: true,
  vision: false,
  reasoning: true,
  streaming: true,
  openaiTools: false,
}

export interface AgentStreamState {
  text: string
  thought: string
  toolNames: string[]
}

export function emptyAgentState(): AgentStreamState {
  return { text: '', thought: '', toolNames: [] }
}

/**
 * Fold an ACP update into the accumulated state.
 *
 * Agents stream either deltas or growing snapshots depending on the runtime, so
 * a chunk that starts with what we already have is treated as a snapshot and
 * only the suffix is emitted.
 */
export function applyAgentUpdate(state: AgentStreamState, update: AcpUpdate): {
  state: AgentStreamState
  delta: string
  thought?: string
} {
  const next: AgentStreamState = {
    text: state.text,
    thought: state.thought,
    toolNames: [...state.toolNames],
  }
  let delta = ''

  if (update.text) {
    if (update.text.startsWith(state.text)) {
      delta = update.text.slice(state.text.length)
      next.text = update.text
    } else {
      delta = update.text
      next.text = state.text + update.text
    }
  }

  let thoughtDelta: string | undefined
  if (update.thought) {
    if (update.thought.startsWith(state.thought)) {
      thoughtDelta = update.thought.slice(state.thought.length)
      next.thought = update.thought
    } else {
      thoughtDelta = update.thought
      next.thought = state.thought + update.thought
    }
  }

  if (update.toolName && !next.toolNames.includes(update.toolName)) {
    next.toolNames.push(update.toolName)
  }

  return { state: next, delta, thought: thoughtDelta }
}

/** Turn the chat history into the single prompt the agent expects. */
export function buildAgentPrompt(req: LlmRequest, preamble?: string): string {
  const messages: any[] = Array.isArray(req.messages) ? req.messages : []
  const system = messages.filter(m => m.role === 'system').map(m => textOf(m.content)).filter(Boolean)
  const conversation = messages
    .filter(m => m.role === 'user' || m.role === 'assistant')
    .map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${textOf(m.content)}`)
    .filter(line => line.length > 8)

  const head = preamble || system.join('\n\n')
  const body = conversation.length > 0 ? conversation.join('\n\n') : ''
  return [head, body].filter(Boolean).join('\n\n---\n\n')
}

function textOf(content: any): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map(part => (typeof part?.text === 'string' ? part.text : '')).join('')
  }
  return ''
}

export function createAgentClient(options: AgentClientOptions): LlmClient {
  const { acp } = options
  const cwd = options.cwd || '/root'
  let sessionId: string | null = null

  const ensureSession = async (): Promise<string> => {
    if (!acp.connected) await acp.connect()
    if (!sessionId) sessionId = await acp.newSession(cwd)
    return sessionId
  }

  return {
    mode: 'agent',
    label: options.label || 'Agent',
    capabilities: AGENT_CAPABILITIES,

    async start(req: LlmRequest, onToken?: LlmTokenHandler) {
      let cancelled = false
      let state = emptyAgentState()
      const id = await ensureSession()

      const unsubscribe = acp.onUpdate(update => {
        const applied = applyAgentUpdate(state, update)
        state = applied.state
        if (onToken && (applied.delta || applied.thought)) {
          onToken({
            token: applied.delta,
            content: applied.state.text,
            reasoning_content: applied.thought,
          })
        }
      })

      const promptText = buildAgentPrompt(req, options.systemPreamble)
      const promise: Promise<LlmResult> = acp
        .prompt(id, promptText)
        .then(result => {
          unsubscribe()
          return finish(state, result)
        })
        .catch(error => {
          unsubscribe()
          // Reset so the next turn re-negotiates (the socket may have died).
          sessionId = null
          acp.disconnect()
          if (cancelled) return { text: state.text, content: state.text, interrupted: true }
          throw error
        })

      return {
        promise,
        stop: () => {
          cancelled = true
          acp.cancel(id)
        },
      }
    },

    async chat(req: LlmRequest, onToken?: LlmTokenHandler) {
      const { promise } = await this.start(req, onToken)
      return promise
    },
  }
}

function finish(state: AgentStreamState, result: any): LlmResult {
  const text = firstText(
    result?.text,
    result?.content,
    result?.message,
    state.text,
  )
  return {
    text,
    content: text,
    reasoning_content: state.thought || undefined,
    finish_reason: typeof result?.stopReason === 'string' ? result.stopReason : undefined,
  }
}

function firstText(...values: any[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) return value
  }
  return ''
}
/**
 * mLm-agent 的 stdio 协议（v1）——纯函数，方便单测。
 *
 * 传输层是 App 与 agent 进程之间的两条匿名管道：stdin 收一行一个 JSON，
 * stdout 每行一个事件。没有任何端口参与。
 *
 * 详细约定见 mLm-agent 仓库的 `docs/协议.md`。
 */

/** agent 在 VM（proot rootfs）里的主目录。 */
export const AGENT_HOME = '/root/.mlm/agent'
export const AGENT_BINARY = `${AGENT_HOME}/mlm-agent`

export type AgentEventType =
  | 'delta'
  | 'tool'
  | 'tool_result'
  | 'usage'
  | 'done'
  | 'error'
  | 'tools_changed'
  | 'restart_required'
  | 'memory_list'
  | 'memory_selected'
  | 'session'

export interface AgentEvent {
  v: number
  type: AgentEventType | string
  /** delta：本次新增的可见文字 */
  text?: string
  /** tool / tool_result：调用 id 与工具名 */
  id?: string
  name?: string
  /** tool_result：是否成功、输出文本 */
  ok?: boolean
  output?: string
  error?: string
  /** usage：本次模型请求耗时与字符数 */
  ms?: number
  content_chars?: number
  /** error：错误说明 */
  message?: string
  /** 其它事件可能带的数据 */
  [key: string]: unknown
}

/** 启动 agent 进程的命令行（在 VM 里执行）。 */
export interface AgentCommandInput {
  /** 覆盖二进制路径，测试或自定义构建用。 */
  binary?: string
  /** 会话 id，默认 default。 */
  session?: string
  /** 主记忆名，默认 main。 */
  memory?: string
}

/**
 * `--stdio` 让 agent 走管道协议；端点与模型来自 `<home>/config.json`，
 * 所以密钥不会出现在命令行（`ps` 里看不到）。
 */
export function buildAgentCommand(input: AgentCommandInput = {}): string {
  const binary = input.binary || AGENT_BINARY
  const parts = [binary, '--stdio']
  if (input.session) parts.push('--session', input.session)
  if (input.memory) parts.push('--memory', input.memory)
  return parts.join(' ')
}

/** memory 名称与 endpoint/model 写进 config.json，由 agent 自己读取。 */
export interface AgentConfigInput {
  /** mlm 的 OpenAI 兼容端点，例如 http://127.0.0.1:8889/v1/chat/completions */
  endpoint: string
  model: string
  /** 服务器的 API Key（未启用鉴权时为空）。 */
  apiKey?: string
  memory?: string
  autonomy?: number
  maxSteps?: number
}

export function buildAgentConfig(input: AgentConfigInput): string {
  return JSON.stringify(
    {
      endpoint: input.endpoint,
      model: input.model,
      api_key: input.apiKey || '',
      memory: input.memory || 'main',
      stream: true,
      autonomy: input.autonomy ?? 2,
      max_steps: input.maxSteps ?? 24,
      timeout_ms: 180000,
    },
    null,
    2,
  )
}

/** App → agent 的帧（已带换行，可直接写管道）。 */
export function frameUser(text: string): string {
  return `${JSON.stringify({ v: 1, type: 'user', text })}\n`
}

export function frameCancel(): string {
  return `${JSON.stringify({ v: 1, type: 'cancel' })}\n`
}

export function frameSessionNew(id: string): string {
  return `${JSON.stringify({ v: 1, type: 'session_new', id })}\n`
}

/** 解析一行 stdout；非 JSON（例如编译告警）返回 null，调用方应忽略。 */
export function parseAgentEvent(line: string): AgentEvent | null {
  const text = line.trim()
  if (!text || text[0] !== '{') return null
  try {
    const value = JSON.parse(text)
    if (!value || typeof value !== 'object' || typeof value.type !== 'string') return null
    return value as AgentEvent
  } catch {
    return null
  }
}

/** 累积一轮对话的状态。 */
export interface AgentTurnState {
  text: string
  tools: Array<{ id: string; name: string; ok?: boolean; output?: string }>
}

export function emptyTurnState(): AgentTurnState {
  return { text: '', tools: [] }
}

/**
 * 把一个事件折叠进状态，返回本轮新增的可见文字。
 *
 * agent 的 `delta` 已经是增量，所以直接追加；`tool`/`tool_result` 只记录，
 * 用于 UI 展示"⚙ 工具名"和折叠输出。
 */
export function foldAgentEvent(state: AgentTurnState, event: AgentEvent): {
  state: AgentTurnState
  delta: string
} {
  const next: AgentTurnState = { text: state.text, tools: [...state.tools] }
  let delta = ''

  if (event.type === 'delta' && typeof event.text === 'string' && event.text) {
    delta = event.text
    next.text += delta
  } else if (event.type === 'tool') {
    const id = String(event.id || '')
    if (!next.tools.some(tool => tool.id === id)) {
      next.tools.push({ id, name: String(event.name || '?') })
    }
  } else if (event.type === 'tool_result') {
    const id = String(event.id || '')
    const entry = next.tools.find(tool => tool.id === id)
    if (entry) {
      entry.ok = event.ok === true
      entry.output = typeof event.output === 'string' ? event.output : event.error
    }
  }

  return { state: next, delta }
}

/** 取最后一条 user 消息的文字：历史由 agent 自己维护，App 每次只发新输入。 */
export function lastUserText(messages: unknown): string {
  const list = Array.isArray(messages) ? messages : []
  for (let i = list.length - 1; i >= 0; i--) {
    const message = list[i] as { role?: string; content?: unknown }
    if (message?.role !== 'user') continue
    return contentText(message.content)
  }
  return ''
}

export function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map(part => (part && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''))
      .join('')
  }
  return ''
}

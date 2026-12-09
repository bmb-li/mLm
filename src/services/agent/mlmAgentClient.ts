/**
 * 把 mLm-agent 的 stdio 协议接到 App 的 `LlmClient` 接口上。
 *
 * 和 ACP 那条路一样，agent 是 App 的子进程：下行写 stdin，上行读 stdout，
 * 没有任何端口。区别只在于协议——这里是一行一个 `{"v":1,"type":...}`，不是
 * JSON-RPC。
 *
 * 历史由 App 负责：每次把完整对话（system + 历史 + 新输入）拼成一段提示词，
 * 并用一个新的会话 id 让 agent 从干净状态开始。长期记忆（main / HANDOFF）
 * 保存在 agent 的 home 目录里，不受会话影响。
 */

import type { LlmCapabilities, LlmClient, LlmRequest, LlmResult, LlmTokenHandler } from '../llm/types'
import { ensureAgentInstalled } from '../vm/agentAssets'
import {
  isVmProcessRunning,
  startAgentStdio,
  stopVmProcess,
  subscribeAgentExit,
  subscribeAgentStdout,
  writeAgentStdin,
} from '../vm/VmBridge'
import {
  buildAgentCommand,
  contentText,
  emptyTurnState,
  foldAgentEvent,
  frameCancel,
  frameSessionNew,
  frameUser,
  parseAgentEvent,
  type AgentEvent,
  type AgentTurnState,
} from './mlmAgentProtocol'

export interface AgentTransport {
  /** 确保二进制在位、进程已启动（native 侧幂等：已在运行则直接返回）。 */
  prepare(): Promise<void>
  /** 写一行到 agent 的 stdin；返回 Promise 时，写入失败会走 reject。 */
  send(line: string): void | Promise<void>
  /** 订阅 agent 的 stdout；返回取消订阅函数。 */
  subscribe(handler: (line: string) => void): () => void
  /** 结束进程（取消一次生成时用）。 */
  stop(): Promise<void>
  /** 进程是否还活着（配置变更后可能被外部重启）。 */
  isRunning(): Promise<boolean>
  /** 进程自己退出时回调（主动 stop 不触发）。 */
  subscribeExit(handler: () => void): () => void
}

/** 默认传输：真实的 VM 管道。 */
export function createVmTransport(): AgentTransport {
  return {
    async prepare() {
      // 资产来自 APK（vm/agent.tgz）；第一次进智能体模式时解包。
      const installed = await ensureAgentInstalled()
      if (!installed) {
        throw new Error('虚拟机未安装，或 APK 里缺少 vm/agent.tgz（先执行 scripts/build-agent.sh）')
      }
      const result = await startAgentStdio(buildAgentCommand())
      if (!result?.running) throw new Error('agent process did not start')
    },
    async send(line: string) {
      // 不吞错误：进程挂了要让这一轮报错，而不是永远转圈。
      await writeAgentStdin(line)
    },
    subscribe(handler: (line: string) => void) {
      return subscribeAgentStdout(line => {
        if (line) handler(line)
      })
    },
    async stop() {
      await stopVmProcess().catch(() => {})
    },
    async isRunning() {
      try {
        return await isVmProcessRunning()
      } catch {
        return false
      }
    },
    subscribeExit(handler: () => void) {
      return subscribeAgentExit(handler)
    },
  }
}

export interface MlmAgentClientOptions {
  label?: string
  /** 覆盖进程启动逻辑（测试）。 */
  prepare?: () => Promise<void>
  /** 注入传输层（测试）。 */
  transport?: AgentTransport
  /** 每个事件的旁路回调：UI 想展示工具调用时用。 */
  onEvent?: (event: AgentEvent) => void
}

const AGENT_CAPABILITIES: LlmCapabilities = {
  tools: true,
  vision: false,
  reasoning: true,
  streaming: true,
  openaiTools: false,
}

interface PendingTurn {
  /** 工具调用的可读轨迹：App 把它放在"推理/过程"面板里，避免长时间静默。 */
  trace: string
  state: AgentTurnState
  onToken?: LlmTokenHandler
  resolve: (result: LlmResult) => void
  reject: (error: unknown) => void
  cancelled: boolean
}

let sessionCounter = 0

export function createMlmAgentClient(options: MlmAgentClientOptions = {}): LlmClient {
  const transport = options.transport || createVmTransport()
  const emitter = options.onEvent

  let started = false
  let starting: Promise<void> | null = null
  let unsubscribe: (() => void) | null = null
  let unsubscribeExit: (() => void) | null = null
  let pending: PendingTurn | null = null

  const emit = (event: AgentEvent) => {
    try {
      emitter?.(event)
    } catch {
      // 旁路回调不该影响对话
    }
  }

  /** 一次拿到结果、一次失败：都清掉 pending，避免重复 settle。 */
  const settle = (result: LlmResult | null, error?: unknown) => {
    const turn = pending
    if (!turn) return
    pending = null
    if (error !== undefined) turn.reject(error)
    else turn.resolve(result as LlmResult)
  }

  const handleLine = (line: string) => {
    const event = parseAgentEvent(line)
    if (!event) return // 编译告警之类的噪音
    emit(event)

    if (event.type === 'restart_required') {
      // self_build 换掉了二进制，进程已不能再用；下一轮重新启动。
      started = false
      settle({ text: pending?.state.text || '', content: pending?.state.text || '', interrupted: true })
      return
    }

    const turn = pending
    if (!turn) return

    const folded = foldAgentEvent(turn.state, event)
    turn.state = folded.state

    if (event.type === 'tool') {
      turn.trace += `${turn.trace ? '\n' : ''}⚙ ${event.name || '?'}\n`
      turn.onToken?.({ token: '', content: turn.state.text, reasoning_content: turn.trace })
      return
    }
    if (event.type === 'tool_result') {
      const output = String(event.output ?? event.error ?? '').trim()
      const clipped = output.length > 600 ? `${output.slice(0, 600)}\n…` : output
      turn.trace += clipped ? `${clipped.split('\n').map(line => `   ${line}`).join('\n')}\n` : ''
      turn.onToken?.({ token: '', content: turn.state.text, reasoning_content: turn.trace })
      return
    }
    if (event.type === 'delta') {
      if (folded.delta && turn.onToken) {
        turn.onToken({ token: folded.delta, content: turn.state.text })
      }
      return
    }
    if (event.type === 'error') {
      settle(null, new Error(event.message || 'agent error'))
      return
    }
    if (event.type === 'done') {
      settle({
        text: turn.state.text,
        content: turn.state.text,
        reasoning_content: turn.trace || undefined,
        interrupted: turn.cancelled || undefined,
      })
    }
  }

  /** 进程自己没了：这一轮不能一直转圈，按错误收尾。 */
  const handleExit = () => {
    started = false
    if (!pending) return
    if (pending.cancelled) {
      settle({ text: pending.state.text, content: pending.state.text, interrupted: true })
    } else {
      settle(null, new Error('智能体进程已退出，请重试'))
    }
  }

  const ensureStarted = async (): Promise<void> => {
    if (started) {
      // 配置变更（换模型）会把进程重启，这里要能发现并重新拉起。
      if (await transport.isRunning()) return
      started = false
    }
    if (starting) return starting
    unsubscribe = unsubscribe || transport.subscribe(handleLine)
    unsubscribeExit = unsubscribeExit || transport.subscribeExit(handleExit)
    starting = transport
      .prepare()
      .then(() => {
        started = true
      })
      .finally(() => {
        starting = null
      })
    return starting
  }

  /**
   * 写一帧；写入失败（进程已死）时按错误收尾，并标记需要重新启动。
   */
  const write = (line: string, onError?: (error: unknown) => void) => {
    const fail = (error: unknown) => {
      if (!onError) return
      started = false
      onError(error)
    }
    try {
      const result = transport.send(line)
      if (result && typeof (result as Promise<void>).then === 'function') {
        ;(result as Promise<void>).catch(fail)
      }
    } catch (error) {
      fail(error)
    }
  }

  /** 新会话：agent 的 transcript 清空，长期记忆保留。 */
  const newSession = (id: string, onError?: (error: unknown) => void) =>
    write(frameSessionNew(id), onError)

  return {
    mode: 'agent',
    label: options.label || 'mLm-agent',
    capabilities: AGENT_CAPABILITIES,

    async start(req: LlmRequest, onToken?: LlmTokenHandler) {
      // 上一轮还没结束就再发一次：先把上一轮按中断结束掉。
      if (pending) settle({ text: pending.state.text, content: pending.state.text, interrupted: true })

      await ensureStarted()

      const text = promptFromRequest(req)
      const turn: PendingTurn = {
        trace: '',
        state: emptyTurnState(),
        onToken,
        resolve: () => {},
        reject: () => {},
        cancelled: false,
      }
      const promise = new Promise<LlmResult>((resolve, reject) => {
        turn.resolve = resolve
        turn.reject = reject
      })
      // 写入失败可能同步发生（管道已断），先挂一个空 catch 防止
      // "unhandled rejection" 在网络/进程刚挂的瞬间把 App 带崩。
      promise.catch(() => {})
      // 先登记 pending 再写：万一管道已经断了，这一轮要 reject，而不是悬着。
      pending = turn

      sessionCounter += 1
      const sessionId = `app-${Date.now().toString(36)}-${sessionCounter.toString(36)}`
      newSession(sessionId, error => settle(null, error))
      write(frameUser(text), error => settle(null, error))

      return {
        promise,
        stop: () => {
          if (!pending) return
          pending.cancelled = true
          // agent 的读取是阻塞的，`cancel` 帧要到这一轮结束才会被处理；
          // 直接结束进程更彻底，状态都在磁盘上，下一轮会重新启动。
          write(frameCancel())
          void transport.stop().finally(() => {
            started = false
            settle({ text: pending?.state.text || '', content: pending?.state.text || '', interrupted: true })
          })
        },
      }
    },

    async chat(req: LlmRequest, onToken?: LlmTokenHandler) {
      const { promise } = await this.start(req, onToken)
      return promise
    },
  }
}

/**
 * 把完整对话压成一段提示词。agent 自己另有一段系统提示词，这里只负责把
 * system（用户自定义的）和闲聊历史带过去，保持和 ACP 模式一致的行为。
 */
export function promptFromRequest(req: LlmRequest): string {
  const messages = Array.isArray(req.messages) ? req.messages : []
  const system = messages
    .filter(m => m.role === 'system')
    .map(m => contentText(m.content))
    .filter(Boolean)
  const conversation = messages
    .filter(m => m.role === 'user' || m.role === 'assistant')
    .map(m => `${m.role === 'user' ? '用户' : '助手'}：${contentText(m.content)}`)
    .filter(line => line.trim().length > 0)
  const head = system.length > 0 ? `## 用户设定的系统提示\n${system.join('\n\n')}` : ''
  const body = conversation.length > 0 ? conversation.join('\n\n') : ''
  return [head, body].filter(Boolean).join('\n\n---\n\n')
}

/** 供调试/测试：重置内部的启动状态（不会动磁盘上的会话）。 */
export async function resetAgentProcess(): Promise<void> {
  await stopVmProcess().catch(() => {})
}

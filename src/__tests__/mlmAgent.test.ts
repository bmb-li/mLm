/**
 * mLm-agent 的协议与客户端测试：用假传输层替代 VM 管道，
 * 验证"一行进、一行出"的帧和 LlmClient 的收尾语义。
 */
import {
  buildAgentCommand,
  buildAgentConfig,
  emptyTurnState,
  foldAgentEvent,
  frameCancel,
  frameSessionNew,
  frameUser,
  lastUserText,
  parseAgentEvent,
} from '../services/agent/mlmAgentProtocol'
import { createMlmAgentClient, promptFromRequest, type AgentTransport } from '../services/agent/mlmAgentClient'

class FakeTransport implements AgentTransport {
  started: number = 0
  sent: string[] = []
  stopped = 0
  private handler: ((line: string) => void) | null = null
  private exitHandler: (() => void) | null = null
  private alive = false
  /** 模拟管道已断（进程被杀）。 */
  failSend = false

  async prepare(): Promise<void> {
    this.started += 1
    this.alive = true
  }

  send(line: string): void {
    if (this.failSend) throw new Error('agent is not running')
    this.sent.push(line)
  }

  subscribe(handler: (line: string) => void): () => void {
    this.handler = handler
    return () => {
      this.handler = null
    }
  }

  async stop(): Promise<void> {
    this.stopped += 1
    this.alive = false
  }

  /** 模拟进程被外部（配置变更）重启。 */
  kill(): void {
    this.alive = false
  }

  async isRunning(): Promise<boolean> {
    return this.alive
  }

  /** 模拟 agent 进程自己退出。 */
  crash(): void {
    this.alive = false
    this.exitHandler?.()
  }

  subscribeExit(handler: () => void): () => void {
    this.exitHandler = handler
    return () => {
      this.exitHandler = null
    }
  }

  /** 模拟 agent 在 stdout 上吐一行。 */
  emit(payload: unknown): void {
    this.handler?.(typeof payload === 'string' ? payload : JSON.stringify(payload))
  }

  frames(): any[] {
    return this.sent.map(line => JSON.parse(line))
  }
}

describe('agent 协议', () => {
  test('启动命令走 stdio，不包含端点与密钥', () => {
    const cmd = buildAgentCommand()
    expect(cmd).toContain('/root/.mlm/agent/mlm-agent')
    expect(cmd).toContain('--stdio')
    expect(cmd).not.toContain('http://')
    expect(cmd).not.toContain('Bearer')
  })

  test('config.json 带端点、模型和可选的 api key', () => {
    const config = JSON.parse(
      buildAgentConfig({ endpoint: 'http://127.0.0.1:8889/v1/chat/completions', model: 'Qwen4-35B-A3B' }),
    )
    expect(config.endpoint).toBe('http://127.0.0.1:8889/v1/chat/completions')
    expect(config.model).toBe('Qwen4-35B-A3B')
    expect(config.api_key).toBe('')
    expect(config.stream).toBe(true)
  })

  test('帧都是一行，且带 v=1', () => {
    expect(frameUser('你好')).toBe('{"v":1,"type":"user","text":"你好"}\n')
    expect(frameCancel()).toBe('{"v":1,"type":"cancel"}\n')
    expect(frameSessionNew('s1')).toBe('{"v":1,"type":"session_new","id":"s1"}\n')
  })

  test('非 JSON 的噪音被忽略', () => {
    expect(parseAgentEvent('')).toBeNull()
    expect(parseAgentEvent('warning: unused variable')).toBeNull()
    expect(parseAgentEvent('{"v":1,"no_type":true}')).toBeNull()
    expect(parseAgentEvent('{"v":1,"type":"done"}')?.type).toBe('done')
  })

  test('delta 累加，工具调用按 id 归并', () => {
    let state = emptyTurnState()
    const first = foldAgentEvent(state, { v: 1, type: 'delta', text: '你' })
    state = first.state
    const second = foldAgentEvent(state, { v: 1, type: 'delta', text: '好' })
    state = second.state
    expect(state.text).toBe('你好')

    const tool = foldAgentEvent(state, { v: 1, type: 'tool', id: 'call_1', name: 'shell' })
    const result = foldAgentEvent(tool.state, {
      v: 1,
      type: 'tool_result',
      id: 'call_1',
      ok: true,
      output: 'ok',
    })
    expect(result.state.tools).toEqual([{ id: 'call_1', name: 'shell', ok: true, output: 'ok' }])
    expect(result.delta).toBe('')
  })

  test('只取最后一条用户消息', () => {
    expect(
      lastUserText([
        { role: 'user', content: '一' },
        { role: 'assistant', content: '二' },
        { role: 'user', content: [{ type: 'text', text: '三' }] },
      ]),
    ).toBe('三')
  })

  test('提示词包含系统设定与历史', () => {
    const prompt = promptFromRequest({
      messages: [
        { role: 'system', content: '你是助手' },
        { role: 'user', content: '你好呀' },
        { role: 'assistant', content: '在的' },
        { role: 'user', content: '看看目录' },
      ],
    } as any)
    expect(prompt).toContain('你是助手')
    expect(prompt).toContain('用户：看看目录')
    expect(prompt).toContain('助手：在的')
  })
})

describe('lLm 客户端', () => {
  const mkClient = () => {
    const transport = new FakeTransport()
    const client = createMlmAgentClient({ transport, label: 'test' })
    return { transport, client }
  }

  test('一轮对话：启动 → 新会话 → 用户帧 → delta → done', async () => {
    const { transport, client } = mkClient()
    const tokens: string[] = []

    const traces: string[] = []
    const { promise } = await client.start(
      { messages: [{ role: 'user', content: '看看目录' }] } as any,
      delta => {
        tokens.push(delta.token || '')
        if (delta.reasoning_content) traces.push(delta.reasoning_content)
      },
    )

    expect(transport.started).toBe(1)
    const frames = transport.frames()
    expect(frames[0].type).toBe('session_new')
    expect(frames[1]).toEqual({ v: 1, type: 'user', text: '用户：看看目录' })
    transport.emit({ v: 1, type: 'tool', id: 'call_1', name: 'shell' })
    transport.emit({ v: 1, type: 'tool_result', id: 'call_1', ok: true, output: 'Makefile' })
    transport.emit({ v: 1, type: 'delta', text: '完成' })
    transport.emit({ v: 1, type: 'done' })

    const result = await promise
    expect(tokens.filter(Boolean)).toEqual(['完成'])
    expect(result.text).toBe('完成')
    expect(traces.at(-1)).toContain('⚙ shell')
    expect(traces.at(-1)).toContain('Makefile')
    expect(result.reasoning_content).toContain('⚙ shell')
  })

  test('进程被外部重启后，下一轮会自动拉起', async () => {
    const { transport, client } = mkClient()
    await client.start({ messages: [{ role: 'user', content: '第一轮' }] } as any)
    transport.emit({ v: 1, type: 'done' })

    transport.kill() // ensureAgentRunning 换了模型，进程被停掉

    await client.start({ messages: [{ role: 'user', content: '第二轮' }] } as any)
    transport.emit({ v: 1, type: 'done' })
    expect(transport.started).toBe(2)
  })

  test('进程只启动一次，每轮都开新会话', async () => {
    const { transport, client } = mkClient()
    await client.start({ messages: [{ role: 'user', content: '第一轮' }] } as any)
    transport.emit({ v: 1, type: 'done' })
    await client.start({ messages: [{ role: 'user', content: '第二轮' }] } as any)
    transport.emit({ v: 1, type: 'done' })

    expect(transport.started).toBe(1)
    const sessions = transport.frames().filter(frame => frame.type === 'session_new')
    expect(sessions).toHaveLength(2)
    expect(sessions[0].id).not.toBe(sessions[1].id)
  })

  test('agent 报错时拒绝该轮', async () => {
    const { transport, client } = mkClient()
    const { promise } = await client.start({ messages: [{ role: 'user', content: 'x' }] } as any)
    transport.emit({ v: 1, type: 'error', message: 'model request failed' })
    await expect(promise).rejects.toThrow('model request failed')
  })

  test('管道断开时这一轮直接报错，不会永远停在流式状态', async () => {
    const transport = new FakeTransport()
    const client = createMlmAgentClient({ transport })
    await transport.prepare()
    transport.failSend = true
    const { promise } = await client.start({ messages: [{ role: 'user', content: 'x' }] } as any)
    await expect(promise).rejects.toThrow('agent is not running')
  })

  test('进程中途崩溃时这一轮报错，下一轮会重新拉起', async () => {
    const { transport, client } = mkClient()
    const { promise } = await client.start({ messages: [{ role: 'user', content: 'x' }] } as any)
    transport.emit({ v: 1, type: 'delta', text: '半句' })
    transport.crash()
    await expect(promise).rejects.toThrow('智能体进程已退出')

    await client.start({ messages: [{ role: 'user', content: 'y' }] } as any)
    transport.emit({ v: 1, type: 'done' })
    expect(transport.started).toBe(2)
  })

  test('restart_required（self_build 换二进制）按中断收尾，并允许重启', async () => {
    const { transport, client } = mkClient()
    const { promise } = await client.start({ messages: [{ role: 'user', content: 'x' }] } as any)
    transport.emit({ v: 1, type: 'delta', text: '半' })
    transport.emit({ v: 1, type: 'restart_required' })
    const result = await promise
    expect(result.interrupted).toBe(true)
    expect(result.text).toBe('半')

    await client.start({ messages: [{ role: 'user', content: 'y' }] } as any)
    expect(transport.started).toBe(2)
  })

  test('停止按钮：发送 cancel 并结束进程', async () => {
    const { transport, client } = mkClient()
    const { promise, stop } = await client.start({ messages: [{ role: 'user', content: 'x' }] } as any)
    stop()
    await expect(promise).resolves.toMatchObject({ interrupted: true })
    expect(transport.frames().some(frame => frame.type === 'cancel')).toBe(true)
    expect(transport.stopped).toBe(1)
  })
})

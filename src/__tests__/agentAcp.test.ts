import { AcpClient, normalizeUpdate, type AcpSocket } from '../services/agent/AcpClient'
import {
  applyAgentUpdate,
  buildAgentPrompt,
  createAgentClient,
  emptyAgentState,
} from '../services/agent/agentClient'

class FakeSocket implements AcpSocket {
  sent: any[] = []
  onopen: ((event: any) => void) | null = null
  onclose: ((event: any) => void) | null = null
  onerror: ((event: any) => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null

  /** Auto-responder for JSON-RPC requests. */
  responder: ((message: any) => any) | null = null

  constructor() {
    // A real socket opens asynchronously; Promise.resolve keeps this off the
    // fake-timer path so timer tests stay deterministic.
    Promise.resolve().then(() => this.onopen?.({}))
  }

  send(data: string): void {
    const message = JSON.parse(data)
    this.sent.push(message)
    const result = this.responder?.(message)
    if (result !== undefined && message.id !== undefined) {
      this.emit({ jsonrpc: '2.0', id: message.id, result })
    }
  }

  close(): void {
    this.onclose?.({})
  }

  emit(payload: any): void {
    this.onmessage?.({ data: typeof payload === 'string' ? payload : JSON.stringify(payload) })
  }
}

const makeClient = (socket: FakeSocket) =>
  new AcpClient({
    url: 'ws://127.0.0.1:42617/acp',
    socketFactory: () => socket,
    requestTimeoutMs: 1000,
  })

describe('AcpClient', () => {
  it('performs the initialize handshake on connect', async () => {
    const socket = new FakeSocket()
    socket.responder = () => ({ protocolVersion: 1 })
    const client = makeClient(socket)

    await client.connect()
    expect(socket.sent[0].method).toBe('initialize')
    expect(socket.sent[0].params.protocolVersion).toBe(1)
    expect(client.connected).toBe(true)
  })

  it('creates a session and prompts with the agent', async () => {
    const socket = new FakeSocket()
    socket.responder = message => {
      if (message.method === 'session/new') return { sessionId: 'sess-1' }
      if (message.method === 'session/prompt') return { stopReason: 'end_turn' }
      return {}
    }
    const client = makeClient(socket)
    await client.connect()

    const sessionId = await client.newSession('/root')
    expect(sessionId).toBe('sess-1')

    const result = await client.prompt(sessionId, 'hello')
    expect(result.stopReason).toBe('end_turn')

    const promptFrame = socket.sent.find(m => m.method === 'session/prompt')
    expect(promptFrame.params.sessionId).toBe('sess-1')
    expect(promptFrame.params.prompt).toEqual([{ type: 'text', text: 'hello' }])
  })

  it('streams session/update notifications to listeners', async () => {
    const socket = new FakeSocket()
    socket.responder = () => ({ sessionId: 's1' })
    const client = makeClient(socket)
    await client.connect()

    const seen: string[] = []
    client.onUpdate(update => { if (update.text) seen.push(update.text) })

    socket.emit({ jsonrpc: '2.0', method: 'session/update', params: { update: { content: { text: 'hi' } } } })
    socket.emit({ jsonrpc: '2.0', method: 'session/update', params: { update: { text: ' there' } } })
    expect(seen).toEqual(['hi', ' there'])
  })

  it('rejects pending requests when the socket closes', async () => {
    const socket = new FakeSocket()
    socket.responder = message => (message.method === 'initialize' ? {} : undefined)
    const client = makeClient(socket)
    await client.connect()

    const pending = client.newSession('/root')
    socket.close()
    await expect(pending).rejects.toThrow(/closed|not connected/)
  })

  it('times out unanswered requests', async () => {
    const socket = new FakeSocket()
    socket.responder = message => (message.method === 'initialize' ? {} : undefined)
    const client = new AcpClient({
      url: 'ws://x/acp',
      socketFactory: () => socket,
      requestTimeoutMs: 20,
    })
    await client.connect()

    await expect(client.newSession('/root')).rejects.toThrow(/timed out/)
  })

  it('sends a cancel notification', async () => {
    const socket = new FakeSocket()
    socket.responder = () => ({ sessionId: 's1' })
    const client = makeClient(socket)
    await client.connect()
    client.cancel('s1')
    const frame = socket.sent.find(m => m.method === 'session/cancel')
    expect(frame.params.sessionId).toBe('s1')
  })
})

describe('normalizeUpdate', () => {
  it('reads nested content text', () => {
    expect(normalizeUpdate({ update: { content: { text: 'abc' } } })?.text).toBe('abc')
  })

  it('joins content part arrays', () => {
    const update = normalizeUpdate({ update: { content: [{ text: 'a' }, { text: 'b' }] } })
    expect(update?.text).toBe('ab')
  })

  it('reads a tool call announcement', () => {
    const update = normalizeUpdate({ update: { toolCall: { name: 'shell', status: 'pending' } } })
    expect(update?.toolName).toBe('shell')
    expect(update?.toolStatus).toBe('pending')
  })

  it('returns null for empty payloads', () => {
    expect(normalizeUpdate(null)).toBeNull()
    expect(normalizeUpdate({})).toBeNull()
  })
})

describe('applyAgentUpdate', () => {
  it('appends deltas', () => {
    const first = applyAgentUpdate(emptyAgentState(), { raw: {}, text: 'Hel' })
    const second = applyAgentUpdate(first.state, { raw: {}, text: 'lo' })
    expect(second.state.text).toBe('Hello')
    expect(second.delta).toBe('lo')
  })

  it('treats a growing snapshot as a suffix', () => {
    const first = applyAgentUpdate(emptyAgentState(), { raw: {}, text: 'Hello' })
    const second = applyAgentUpdate(first.state, { raw: {}, text: 'Hello world' })
    expect(second.delta).toBe(' world')
    expect(second.state.text).toBe('Hello world')
  })

  it('tracks tool names once', () => {
    let state = emptyAgentState()
    state = applyAgentUpdate(state, { raw: {}, toolName: 'shell' }).state
    state = applyAgentUpdate(state, { raw: {}, toolName: 'shell' }).state
    expect(state.toolNames).toEqual(['shell'])
  })
})

describe('buildAgentPrompt', () => {
  it('keeps the system prompt and the conversation', () => {
    const prompt = buildAgentPrompt({
      messages: [
        { role: 'system', content: 'be terse' },
        { role: 'user', content: 'list files' },
        { role: 'assistant', content: 'ok' },
      ],
    })
    expect(prompt).toContain('be terse')
    expect(prompt).toContain('User: list files')
    expect(prompt).toContain('Assistant: ok')
  })

  it('accepts multipart content', () => {
    const prompt = buildAgentPrompt({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello there' }] }],
    })
    expect(prompt).toContain('hello there')
  })
})

describe('createAgentClient', () => {
  it('creates one session and streams text into the result', async () => {
    const socket = new FakeSocket()
    let promptFrames = 0
    socket.responder = message => {
      if (message.method === 'session/new') return { sessionId: 'sess-42' }
      if (message.method === 'session/prompt') {
        promptFrames++
        socket.emit({ jsonrpc: '2.0', method: 'session/update', params: { update: { text: 'done ' } } })
        socket.emit({ jsonrpc: '2.0', method: 'session/update', params: { update: { text: 'now' } } })
        return { stopReason: 'end_turn' }
      }
      return {}
    }

    const acp = makeClient(socket)
    const client = createAgentClient({ acp, cwd: '/root' })

    const chunks: string[] = []
    const result = await client.chat(
      { messages: [{ role: 'user', content: 'do it' }] },
      delta => { if (delta.content) chunks.push(delta.content) },
    )

    expect(result.text).toBe('done now')
    expect(chunks[chunks.length - 1]).toBe('done now')
    expect(promptFrames).toBe(1)
  })

  it('cancels the running turn through stop()', async () => {
    const socket = new FakeSocket()
    socket.responder = message => {
      if (message.method === 'initialize') return {}
      if (message.method === 'session/new') return { sessionId: 's' }
      return undefined // leave the prompt pending
    }
    const acp = makeClient(socket)
    const client = createAgentClient({ acp })

    const { promise, stop } = await client.start({ messages: [{ role: 'user', content: 'x' }] })
    stop()
    expect(socket.sent.some(m => m.method === 'session/cancel')).toBe(true)
    // Dropping the transport settles the turn as interrupted rather than throwing.
    socket.close()
    const result = await promise
    expect(result.interrupted).toBe(true)
  })
})
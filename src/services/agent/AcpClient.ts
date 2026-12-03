/**
 * Minimal ACP (Agent Client Protocol) client over WebSocket.
 *
 * zeroclaw exposes `/acp` as JSON-RPC 2.0: `initialize`, `session/new`,
 * `session/prompt`, `session/cancel`, plus `session/update` notifications while
 * a turn runs. The transport is injected so the client can be unit tested
 * against a fake socket.
 */

export interface AcpSocket {
  send(data: string): void
  close(): void
  onopen: ((event: any) => void) | null
  onclose: ((event: any) => void) | null
  onerror: ((event: any) => void) | null
  onmessage: ((event: { data: string }) => void) | null
}

export type AcpSocketFactory = (url: string) => AcpSocket

export interface AcpUpdate {
  /** Raw `session/update` params, useful for tool-call rendering. */
  raw: any
  /** Streaming assistant text, when the update carries any. */
  text?: string
  /** Agent reasoning / thought text, when present. */
  thought?: string
  /** Tool call name, when the update announces one. */
  toolName?: string
  /** Tool call state, e.g. `pending`, `in_progress`, `completed`. */
  toolStatus?: string
}

export interface AcpClientOptions {
  url: string
  socketFactory?: AcpSocketFactory
  /** Bearer token for the gateway (optional on a loopback bind). */
  token?: string
  /** Per-request timeout. */
  requestTimeoutMs?: number
}

interface PendingRequest {
  resolve: (value: any) => void
  reject: (reason: Error) => void
  timer: any
}

const DEFAULT_TIMEOUT = 60_000

export class AcpClient {
  private socket: AcpSocket | null = null
  private nextId = 1
  private pending = new Map<number, PendingRequest>()
  private listeners = new Set<(update: AcpUpdate) => void>()
  private readonly options: AcpClientOptions

  constructor(options: AcpClientOptions) {
    this.options = options
  }

  get connected(): boolean {
    return this.socket !== null
  }

  async connect(): Promise<void> {
    if (this.socket) return
    const factory = this.options.socketFactory || defaultSocketFactory
    const socket = factory(this.options.url)
    this.socket = socket

    const opened = new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve()
      socket.onerror = () => reject(new Error('ACP socket error'))
      socket.onclose = () => reject(new Error('ACP socket closed while connecting'))
    })

    socket.onmessage = event => this.handleMessage(event?.data)
    socket.onclose = () => this.handleClose()
    socket.onerror = () => this.handleClose()

    await opened
    // onclose/onerror above must not reject an already-resolved open promise.
    socket.onerror = () => this.handleClose()
    await this.initialize()
  }

  private async initialize(): Promise<void> {
    await this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      ...(this.options.token ? { authToken: this.options.token } : {}),
    })
  }

  async newSession(cwd: string): Promise<string> {
    const result = await this.request('session/new', { cwd })
    const sessionId = result?.sessionId || result?.session?.id
    if (!sessionId) throw new Error('ACP session/new returned no session id')
    return String(sessionId)
  }

  async prompt(sessionId: string, text: string): Promise<any> {
    return this.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text }],
    })
  }

  cancel(sessionId: string): void {
    this.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } })
  }

  onUpdate(listener: (update: AcpUpdate) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  disconnect(): void {
    this.rejectAll(new Error('ACP client disconnected'))
    try {
      this.socket?.close()
    } catch {
      // already closed
    }
    this.socket = null
  }

  private request(method: string, params: any): Promise<any> {
    const id = this.nextId++
    const timeout = this.options.requestTimeoutMs ?? DEFAULT_TIMEOUT
    return new Promise((resolve, reject) => {
      if (!this.socket) {
        reject(new Error('ACP socket is not connected'))
        return
      }
      const timer = setTimeout(() => {
        this.pending.delete(id)
        // A timed-out handshake usually means the transport is dead (stale
        // agent process, closed pipe). Drop it so the next call reconnects.
        if (!this.socket) {
          this.rejectAll(new Error('ACP transport lost'))
        }
        reject(new Error(`ACP request timed out: ${method}`))
      }, timeout)
      this.pending.set(id, { resolve, reject, timer })
      this.send({ jsonrpc: '2.0', id, method, params })
    })
  }

  private send(payload: any): void {
    if (!this.socket) return
    try {
      this.socket.send(JSON.stringify(payload))
    } catch {
      // Transport is gone; pending requests will time out.
    }
  }

  private handleMessage(raw: any): void {
    if (typeof raw !== 'string' || raw.length === 0) return
    let message: any
    try {
      message = JSON.parse(raw)
    } catch {
      return
    }

    if (typeof message.id === 'number' && (message.result !== undefined || message.error !== undefined)) {
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      clearTimeout(pending.timer)
      if (message.error) {
        pending.reject(new Error(message.error?.message || 'ACP request failed'))
      } else {
        pending.resolve(message.result)
      }
      return
    }

    if (message.method === 'session/update') {
      const update = normalizeUpdate(message.params)
      if (update) this.emit(update)
      return
    }

    // Some builds push text through plain notifications.
    const fallback = normalizeUpdate(message.params || message)
    if (fallback) this.emit(fallback)
  }

  private handleClose(): void {
    this.socket = null
    this.rejectAll(new Error('ACP connection closed'))
  }

  private rejectAll(error: Error): void {
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }

  private emit(update: AcpUpdate): void {
    for (const listener of this.listeners) {
      try {
        listener(update)
      } catch {
        // A broken listener must not take the socket down.
      }
    }
  }
}

/**
 * Extract the interesting bits from an ACP `session/update` payload.
 *
 * The spec nests content under `update` and uses different piece types, so we
 * look at a few shapes rather than assuming one.
 */
export function normalizeUpdate(params: any): AcpUpdate | null {
  if (!params || typeof params !== 'object') return null
  const update = params.update || params

  const text = firstString(
    update.content?.text,
    update.text,
    update.delta?.text,
    update.message?.content,
    Array.isArray(update.content)
      ? update.content.map((part: any) => part?.text).filter(Boolean).join('')
      : undefined,
  )

  const thought = firstString(
    update.thought,
    update.reasoning,
    update.content?.thought,
    update.delta?.thought,
  )

  const toolCall = update.toolCall || update.tool_call
  const toolName = firstString(
    toolCall?.name,
    toolCall?.title,
    update.toolName,
    update.tool_name,
  )
  const toolStatus = firstString(
    toolCall?.status,
    update.status,
    update.toolStatus,
  )

  if (!text && !thought && !toolName) return null
  return { raw: params, text, thought, toolName, toolStatus }
}

function firstString(...values: any[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) return value
  }
  return undefined
}

function defaultSocketFactory(url: string): AcpSocket {
  // React Native exposes a global WebSocket with the same surface.
  const WebSocketImpl: any = (globalThis as any).WebSocket
  if (!WebSocketImpl) throw new Error('WebSocket is not available in this runtime')
  return new WebSocketImpl(url) as AcpSocket
}
/**
 * ACP transport over the agent process' stdin/stdout.
 *
 * `zeroclaw acp` speaks JSON-RPC 2.0 line-by-line on stdio, which is both
 * simpler and safer than the HTTP gateway: no port to bind, no pairing token to
 * mint, and nothing else on the device can reach it.
 *
 * The socket returned here satisfies `AcpSocket`, so `AcpClient` is reused
 * unchanged.
 */

import type { AcpSocket } from './AcpClient'
import { stopVmProcess, subscribeAgentStdout, writeAgentStdin } from '../vm/VmBridge'

export function createStdioSocket(_url?: string): AcpSocket {
  const socket: AcpSocket = {
    onopen: null,
    onclose: null,
    onerror: null,
    onmessage: null,
    send(data: string) {
      writeAgentStdin(data).catch(() => {})
    },
    close() {
      unsubscribe()
      stopVmProcess().catch(() => {})
      socket.onclose?.({})
    },
  }

  const unsubscribe = subscribeAgentStdout(line => {
    if (!line) return
    socket.onmessage?.({ data: line })
  })

  // The process is already running by the time the client connects, so report
  // "open" on the next tick to keep the same lifecycle as a real socket.
  Promise.resolve().then(() => socket.onopen?.({}))

  return socket
}
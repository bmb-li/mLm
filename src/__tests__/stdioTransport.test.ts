import { createStdioSocket } from '../services/agent/stdioTransport'

const mockWriteAgentStdin = jest.fn().mockResolvedValue(true)
const mockStopVmProcess = jest.fn().mockResolvedValue({ running: false })
const mockStdout = { handler: null as ((line: string) => void) | null }

jest.mock('../services/vm/VmBridge', () => ({
  writeAgentStdin: (data: string) => mockWriteAgentStdin(data),
  stopVmProcess: () => mockStopVmProcess(),
  subscribeAgentStdout: (handler: (line: string) => void) => {
    mockStdout.handler = handler
    return () => {
      mockStdout.handler = null
    }
  },
}))

describe('createStdioSocket', () => {
  beforeEach(() => {
    mockWriteAgentStdin.mockClear()
    mockStopVmProcess.mockClear()
    mockStdout.handler = null
  })

  it('signals open on the next tick', async () => {
    const socket = createStdioSocket()
    const onopen = jest.fn()
    socket.onopen = onopen
    await Promise.resolve()
    expect(onopen).toHaveBeenCalled()
  })

  it('forwards sends to the agent stdin', () => {
    const socket = createStdioSocket()
    socket.send('{"jsonrpc":"2.0","id":1}')
    expect(mockWriteAgentStdin).toHaveBeenCalledWith('{"jsonrpc":"2.0","id":1}')
  })

  it('delivers agent stdout lines to onmessage', () => {
    const socket = createStdioSocket()
    const received: string[] = []
    socket.onmessage = event => received.push(event.data)
    mockStdout.handler?.('{"jsonrpc":"2.0","id":1,"result":{}}')
    expect(received).toEqual(['{"jsonrpc":"2.0","id":1,"result":{}}'])
  })

  it('stops the agent and closes listeners on close()', () => {
    const socket = createStdioSocket()
    const onclose = jest.fn()
    socket.onclose = onclose
    socket.close()
    expect(mockStopVmProcess).toHaveBeenCalled()
    expect(onclose).toHaveBeenCalled()
    expect(mockStdout.handler).toBeNull()
  })
})
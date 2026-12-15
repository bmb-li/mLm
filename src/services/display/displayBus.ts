/**
 * 画板 / 浏览器这类"屏幕"的进程内事件总线。
 *
 * 智能体（或虚拟机里的脚本）通过设备能力桥把指令送到 App，App 再把指令
 * 派发给终端页里的画板与浏览器。终端页可能没打开，所以画板保留最近一段
 * 指令历史，打开时按顺序重放；浏览器保存最近一次要打开的地址，打开
 * 终端页时可以直接进入。
 */

export interface CanvasCommand {
  op: string
  [key: string]: any
}

const MAX_CANVAS_HISTORY = 300
let canvasHistory: CanvasCommand[] = []
const canvasListeners = new Set<(cmd: CanvasCommand) => void>()

/** 追加一条画板指令（智能体下发或用户在画板上手绘都会进历史）。 */
export function pushCanvasCommand(cmd: CanvasCommand): void {
  if (!cmd || typeof cmd !== 'object' || typeof cmd.op !== 'string' || !cmd.op) return
  canvasHistory = [...canvasHistory, cmd]
  if (canvasHistory.length > MAX_CANVAS_HISTORY) {
    canvasHistory = canvasHistory.slice(-MAX_CANVAS_HISTORY)
  }
  canvasListeners.forEach(listener => {
    try {
      listener(cmd)
    } catch {}
  })
}

export function getCanvasHistory(): CanvasCommand[] {
  return canvasHistory
}

export function clearCanvasHistory(): void {
  canvasHistory = []
}

export function subscribeCanvas(handler: (cmd: CanvasCommand) => void): () => void {
  canvasListeners.add(handler)
  return () => {
    canvasListeners.delete(handler)
  }
}

export interface BrowserRequest {
  url: string
  requestedAt: number
}

let browserRequest: BrowserRequest | null = null
const browserListeners = new Set<(url: string) => void>()

/** 让浏览器打开一个地址；TerminalScreen 在挂载时会自动切到浏览器标签。 */
export function openBrowserUrl(url: string): void {
  const value = (url || '').trim()
  if (!value) return
  browserRequest = { url: value, requestedAt: Date.now() }
  browserListeners.forEach(listener => {
    try {
      listener(value)
    } catch {}
  })
}

/** 取走待处理的地址（只会被终端页消费一次）。 */
export function takePendingBrowserRequest(): BrowserRequest | null {
  const pending = browserRequest
  browserRequest = null
  return pending
}

export function getBrowserRequest(): BrowserRequest | null {
  return browserRequest
}

export function clearBrowserRequest(): void {
  browserRequest = null
}

export function subscribeBrowser(handler: (url: string) => void): () => void {
  browserListeners.add(handler)
  return () => {
    browserListeners.delete(handler)
  }
}

/**
 * 设备能力桥的纯函数：鉴权、命令整理、画板指令映射。方便单测。
 */

import type { CanvasCommand } from '../display/displayBus'

export function generateDeviceToken(): string {
  let body = ''
  for (let i = 0; i < 32; i++) body += Math.floor(Math.random() * 16).toString(16)
  return `dev_${body}`
}

/** 校验 `X-Mlm-Token` 或 `Authorization: Bearer <token>`。 */
export function isDeviceAuthorized(
  headers: Record<string, string> | undefined,
  token: string,
): boolean {
  if (!token) return false
  if (!headers) return false
  const direct = headers['x-mlm-token']
  if (typeof direct === 'string' && timingSafeEqual(direct.trim(), token)) return true
  const auth = headers.authorization || headers.Authorization
  if (typeof auth === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim())
    if (match && timingSafeEqual(match[1], token)) return true
  }
  return false
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export interface DeviceCommandRequest {
  command: string
  args: Record<string, any>
}

export function parseDeviceRequestBody(
  body: string,
): { request?: DeviceCommandRequest; error?: string } {
  let parsed: any
  try {
    parsed = body ? JSON.parse(body) : {}
  } catch {
    return { error: 'invalid JSON body' }
  }
  if (!parsed || typeof parsed !== 'object' || typeof parsed.command !== 'string' || !parsed.command) {
    return { error: 'missing command' }
  }
  const args = parsed.args && typeof parsed.args === 'object' && !Array.isArray(parsed.args)
    ? parsed.args
    : parsed.args === undefined
      ? {}
      : { value: parsed.args }
  return { request: { command: parsed.command, args } }
}

/**
 * 画板类命令 → CanvasCommand；不是画板命令返回 null。
 *   canvas.clear {}                          → {op:'clear'}
 *   canvas.draw {"type":"rect",...} 或 {"op":"rect",...} → {op:'rect',...}
 *   canvas.html {"html":"<h1>hi</h1>"}       → {op:'html', html}
 */
export function toCanvasCommand(command: string, args: Record<string, any>): CanvasCommand | null {
  if (command === 'canvas.clear') return { op: 'clear' }
  if (command === 'canvas.draw') {
    const op = typeof args.op === 'string' && args.op ? args.op : typeof args.type === 'string' ? args.type : ''
    if (!op) return null
    return { ...args, op }
  }
  if (command === 'canvas.html') {
    const html = args.html ?? args.innerHTML ?? args.text
    if (typeof html !== 'string') return null
    return { ...args, html, op: 'html' }
  }
  return null
}

/** browser.open 的地址参数。 */
export function toBrowserUrl(args: Record<string, any>): string {
  const raw = args.url ?? args.value ?? args.href ?? ''
  return typeof raw === 'string' ? raw.trim() : ''
}

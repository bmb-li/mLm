/**
 * 手机硬件能力桥：只在 127.0.0.1:8890 上监听 HTTP。
 *
 * 虚拟机（proot 与 App 同网络命名空间）与智能体通过 `mlm-device` CLI 或用
 * 自带 HTTP 客户端访问 `http://127.0.0.1:8890/command`，请求体：
 *   { "command": "battery.status", "args": { ... } }
 * 必须带 `X-Mlm-Token`（或 Authorization: Bearer）——token 只写在 VM 内的
 * /root/.mlm/device.json 里。8889 仍是 OpenAI 兼容推理服务，两者互不影响。
 */

import TcpSocket from 'react-native-tcp-socket'
import { Buffer } from 'buffer'
import AsyncStorage from '@react-native-async-storage/async-storage'
import Speech from '@mhpdev/react-native-speech'

import { parseHTTPRequest } from '../tcp/httpParser'
import { sendCORSResponse, sendJSONResponse } from '../tcp/responseUtils'
import {
  DEVICE_BRIDGE_HOST,
  DEVICE_BRIDGE_PORT,
  DEVICE_BRIDGE_URL,
  DEVICE_CAPABILITIES,
  DEVICE_GUEST_CONFIG_PATH,
  allDeviceCommands,
} from './deviceMetadata'
import {
  generateDeviceToken,
  isDeviceAuthorized,
  parseDeviceRequestBody,
  toBrowserUrl,
  toCanvasCommand,
} from './deviceProtocol'
import { executeDeviceCommand } from './deviceNative'
import { openBrowserUrl, pushCanvasCommand } from '../display/displayBus'
import { getVmStatus, writeVmFile } from '../vm/VmBridge'

const SETTINGS_KEY = '@device_bridge_settings'

export interface DeviceBridgeSettings {
  enabled: boolean
  token: string
}

export interface DeviceBridgeState {
  enabled: boolean
  running: boolean
  url: string
  token: string
}

let server: any = null
let running = false
let starting: Promise<boolean> | null = null
let currentToken = ''

export async function loadDeviceBridgeSettings(): Promise<DeviceBridgeSettings> {
  try {
    const raw = await AsyncStorage.getItem(SETTINGS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      const settings: DeviceBridgeSettings = {
        enabled: parsed?.enabled === true,
        token: typeof parsed?.token === 'string' && parsed.token ? parsed.token : generateDeviceToken(),
      }
      if (settings.token !== parsed?.token) await saveDeviceBridgeSettings(settings)
      return settings
    }
  } catch {
  }
  const fresh: DeviceBridgeSettings = { enabled: false, token: generateDeviceToken() }
  await saveDeviceBridgeSettings(fresh)
  return fresh
}

export async function saveDeviceBridgeSettings(settings: DeviceBridgeSettings): Promise<void> {
  await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
}

export function isDeviceBridgeRunning(): boolean {
  return running
}

async function writeGuestDeviceConfig(enabled: boolean, token: string): Promise<void> {
  try {
    const status = await getVmStatus()
    if (!status.installed) return
    await writeVmFile(
      DEVICE_GUEST_CONFIG_PATH,
      JSON.stringify({ enabled, url: DEVICE_BRIDGE_URL, token }, null, 2) + '\n',
    )
  } catch {
  }
}

/** 把当前开关/token 同步进虚拟机（VM 装好后调用一次即可）。 */
export async function syncDeviceBridgeToGuest(): Promise<void> {
  const settings = await loadDeviceBridgeSettings()
  currentToken = settings.token
  await writeGuestDeviceConfig(settings.enabled, settings.token)
}

async function dispatchCommand(
  command: string,
  args: Record<string, any>,
): Promise<{ ok: boolean; result?: any; error?: string }> {
  const canvasCommand = toCanvasCommand(command, args)
  if (canvasCommand) {
    pushCanvasCommand(canvasCommand)
    return { ok: true, result: { queued: true, op: canvasCommand.op } }
  }
  if (command === 'browser.open') {
    const url = toBrowserUrl(args)
    if (!url) return { ok: false, error: 'browser.open requires url' }
    openBrowserUrl(url)
    return { ok: true, result: { opened: true, url } }
  }
  if (command === 'tts.speak') {
    const text = String(args.text ?? args.value ?? '')
    if (!text) return { ok: false, error: 'tts.speak requires text' }
    const rate = typeof args.rate === 'number' ? args.rate : 1.0
    await Speech.speak(text, { rate }).catch(() => {})
    return { ok: true, result: { spoken: true, chars: text.length } }
  }
  if (command === 'tts.stop') {
    await Speech.stop().catch(() => {})
    return { ok: true, result: { stopped: true } }
  }
  try {
    const result = await executeDeviceCommand(command, args)
    return { ok: true, result }
  } catch (error: any) {
    return { ok: false, error: error?.message || String(error) }
  }
}

async function handleRequest(socket: any, request: any): Promise<void> {
  if (!request) {
    sendJSONResponse(socket, 400, { ok: false, error: 'bad request' })
    return
  }
  const method = request.method
  const path = request.path
  if (method === 'OPTIONS') {
    sendCORSResponse(socket)
    return
  }
  if (method === 'GET' && (path === '/health' || path === '/device/health')) {
    sendJSONResponse(socket, 200, { ok: true, service: 'mlm-device', url: DEVICE_BRIDGE_URL })
    return
  }
  if (method === 'GET' && (path === '/capabilities' || path === '/device/capabilities')) {
    sendJSONResponse(socket, 200, { ok: true, commands: allDeviceCommands(), capabilities: DEVICE_CAPABILITIES })
    return
  }
  if (method === 'POST' && (path === '/command' || path === '/device/command')) {
    if (!isDeviceAuthorized(request.headers, currentToken)) {
      sendJSONResponse(socket, 401, { ok: false, error: 'unauthorized' })
      return
    }
    const parsed = parseDeviceRequestBody(request.body || '')
    if (parsed.error || !parsed.request) {
      sendJSONResponse(socket, 400, { ok: false, error: parsed.error || 'bad request' })
      return
    }
    const response = await dispatchCommand(parsed.request.command, parsed.request.args)
    sendJSONResponse(socket, 200, response)
    return
  }
  sendJSONResponse(socket, 404, { ok: false, error: 'not found' })
}

export async function startDeviceBridge(): Promise<boolean> {
  if (running) return true
  if (starting) return starting
  starting = (async () => {
    const settings = await loadDeviceBridgeSettings()
    currentToken = settings.token
    if (!currentToken) {
      currentToken = generateDeviceToken()
      await saveDeviceBridgeSettings({ ...settings, token: currentToken })
    }
    if (server) {
      try {
        server.close()
      } catch {
      }
      server = null
    }
    return await new Promise<boolean>(resolve => {
      let settled = false
      const finish = (ok: boolean, srv?: any) => {
        if (settled) return
        settled = true
        running = ok
        server = ok ? srv : null
        resolve(ok)
      }
      try {
        const srv = TcpSocket.createServer((socket: any) => {
          socket.__closeAfterResponse = true
          let buffer = Buffer.alloc(0)
          let handled = false
          socket.on('error', () => {})
          socket.on('data', (chunk: any) => {
            if (handled) return
            buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)])
            const parsed = parseHTTPRequest(buffer)
            if (parsed.error) {
              handled = true
              sendJSONResponse(socket, 400, { ok: false, error: parsed.error })
              return
            }
            if (parsed.needsMoreData) return
            handled = true
            handleRequest(socket, parsed.request).catch((error: any) => {
              sendJSONResponse(socket, 500, { ok: false, error: error?.message || String(error) })
            })
          })
        })
        srv.on('error', () => finish(false))
        srv.listen({ port: DEVICE_BRIDGE_PORT, host: DEVICE_BRIDGE_HOST }, () => finish(true, srv))
        setTimeout(() => finish(false), 6000)
      } catch {
        finish(false)
      }
    })
  })()
  try {
    return await starting
  } finally {
    starting = null
  }
}

export async function stopDeviceBridge(): Promise<void> {
  const srv = server
  server = null
  running = false
  if (!srv) return
  await new Promise<void>(resolve => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      resolve()
    }
    try {
      srv.close(() => finish())
    } catch {
      finish()
    }
    setTimeout(finish, 500)
  })
}

export async function getDeviceBridgeState(): Promise<DeviceBridgeState> {
  const settings = await loadDeviceBridgeSettings()
  return { enabled: settings.enabled, running, url: DEVICE_BRIDGE_URL, token: settings.token }
}

export async function setDeviceBridgeEnabled(enabled: boolean): Promise<DeviceBridgeState> {
  const settings = await loadDeviceBridgeSettings()
  const token = settings.token || generateDeviceToken()
  await saveDeviceBridgeSettings({ enabled, token })
  currentToken = token
  let ok = false
  if (enabled) {
    ok = await startDeviceBridge()
  } else {
    await stopDeviceBridge()
  }
  await writeGuestDeviceConfig(enabled, token)
  return { enabled, running: ok, url: DEVICE_BRIDGE_URL, token }
}

/** App 启动时调用：恢复上次的开关状态。 */
export async function bootstrapDeviceBridge(): Promise<void> {
  const settings = await loadDeviceBridgeSettings()
  currentToken = settings.token
  if (settings.enabled) {
    await startDeviceBridge()
  }
  await writeGuestDeviceConfig(settings.enabled, settings.token)
}

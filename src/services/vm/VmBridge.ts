/**
 * Thin wrapper around the native VmModule.
 *
 * The module is Android-only; on any other platform (or a build without the
 * native side) every call degrades to a clear "unavailable" result instead of
 * crashing the JS thread.
 */

import { DeviceEventEmitter, NativeModules, Platform } from 'react-native'

import type { VmExecResult, VmInstallProgress, VmStatus } from './types'
import { EMPTY_STATUS } from './types'

const MODULE_NAME = 'VmModule'
export const VM_PROGRESS_EVENT = 'VmInstallProgress'
export const VM_AGENT_STDOUT_EVENT = 'VmAgentStdout'
export const VM_AGENT_EXIT_EVENT = 'VmAgentExit'
export const VM_SHELL_OUTPUT_EVENT = 'VmShellOutput'

interface NativeVmModule {
  getStatus(): Promise<VmStatus>
  install(): Promise<VmStatus>
  run(command: string, timeoutMs: number): Promise<VmExecResult>
  startDetached(command: string): Promise<{ running: boolean; pid: number }>
  startAgentStdio(command: string): Promise<{ running: boolean; pid: number }>
  writeAgentStdin(data: string): Promise<boolean>
  stopDetached(): Promise<{ running: boolean }>
  isAgentRunning(): Promise<{ running: boolean }>
  getAgentLog(lines: number): Promise<{ log: string }>
  writeGuestFile(relativePath: string, content: string, executable: boolean): Promise<string>
  readGuestFile(relativePath: string): Promise<string | null>
  installWebAssets(): Promise<boolean>
  installAgentAssets(force: boolean): Promise<boolean>
  startShell(command: string): Promise<boolean>
  writeShellInput(data: string): Promise<boolean>
  stopShell(): Promise<boolean>
}

function getModule(): NativeVmModule | null {
  if (Platform.OS !== 'android') return null
  const native = (NativeModules as Record<string, unknown>)[MODULE_NAME]
  return (native as NativeVmModule) || null
}

export function isVmSupported(): boolean {
  return getModule() !== null
}

export async function getVmStatus(): Promise<VmStatus> {
  const module = getModule()
  if (!module) return { ...EMPTY_STATUS }
  try {
    return await module.getStatus()
  } catch {
    return { ...EMPTY_STATUS }
  }
}

export async function installVm(): Promise<VmStatus> {
  const module = getModule()
  if (!module) throw new Error('VM is not available on this platform')
  return module.install()
}

export async function runInVm(command: string, timeoutMs = 120_000): Promise<VmExecResult> {
  const module = getModule()
  if (!module) {
    return { exitCode: -1, output: 'VM is not available on this platform', timedOut: false }
  }
  return module.run(command, timeoutMs)
}

export async function startVmProcess(command: string): Promise<{ running: boolean; pid: number }> {
  const module = getModule()
  if (!module) return { running: false, pid: 0 }
  return module.startDetached(command)
}

/**
 * Start the agent with stdin/stdout wired up (ACP over stdio).
 */
export async function startAgentStdio(command: string): Promise<{ running: boolean; pid: number }> {
  const module = getModule()
  if (!module) return { running: false, pid: 0 }
  return module.startAgentStdio(command)
}

export async function writeAgentStdin(data: string): Promise<boolean> {
  const module = getModule()
  if (!module) return false
  try {
    return await module.writeAgentStdin(data)
  } catch {
    return false
  }
}

/**
 * agent 进程自己退出（崩溃/被杀）时触发一次。
 * 主动 stopVmProcess() 不会触发，避免和"停止按钮"的收尾逻辑打架。
 */
export function subscribeAgentExit(handler: () => void): () => void {
  const subscription = DeviceEventEmitter.addListener(VM_AGENT_EXIT_EVENT, () => handler())
  return () => subscription.remove()
}

export function subscribeAgentStdout(handler: (line: string) => void): () => void {
  const subscription = DeviceEventEmitter.addListener(VM_AGENT_STDOUT_EVENT, (event: any) => {
    if (typeof event?.data === 'string') handler(event.data)
  })
  return () => subscription.remove()
}

export async function stopVmProcess(): Promise<{ running: boolean }> {
  const module = getModule()
  if (!module) return { running: false }
  return module.stopDetached()
}

export async function isVmProcessRunning(): Promise<boolean> {
  const module = getModule()
  if (!module) return false
  try {
    const result = await module.isAgentRunning()
    return !!result.running
  } catch {
    return false
  }
}

export async function readVmLog(lines = 200): Promise<string> {
  const module = getModule()
  if (!module) return ''
  try {
    const result = await module.getAgentLog(lines)
    return result.log || ''
  } catch {
    return ''
  }
}

export async function writeVmFile(
  relativePath: string,
  content: string,
  executable = false,
): Promise<boolean> {
  const module = getModule()
  if (!module) return false
  try {
    await module.writeGuestFile(relativePath, content, executable)
    return true
  } catch {
    return false
  }
}

/** Unpack the bundled mLm-agent binary + sources into /root/.mlm/agent. */
export async function installAgentAssets(force = false): Promise<boolean> {
  const module = getModule()
  if (!module) return false
  try {
    return await module.installAgentAssets(force)
  } catch {
    return false
  }
}

/** Unpack the bundled agent dashboard build inside the guest. */
export async function installWebAssets(): Promise<boolean> {
  const module = getModule()
  if (!module) return false
  try {
    return await module.installWebAssets()
  } catch {
    return false
  }
}

export async function readVmFile(relativePath: string): Promise<string | null> {
  const module = getModule()
  if (!module) return null
  try {
    return await module.readGuestFile(relativePath)
  } catch {
    return null
  }
}

// ── interactive shell ──────────────────────────────────────────────────────
export async function startVmShell(command: string): Promise<boolean> {
  const module = getModule()
  if (!module) return false
  try {
    return await module.startShell(command)
  } catch {
    return false
  }
}

/** Build the guest command for a PTY-backed session. */
export function buildShellCommand(opts: {
  mode: 'agent' | 'linux'
  rows: number
  cols: number
}): string {
  // 智能体用独立会话（terminal），避免和 App 里的 stdio 进程抢同一份 transcript；
  // 端点/模型来自 /root/.mlm/agent/config.json，无需在这里传密钥。
  const inner = opts.mode === 'agent'
    ? 'export HOME=/root; exec /root/.mlm/agent/mlm-agent --session terminal'
    : 'exec /bin/bash --noprofile --norc -i'
  // `script(1)` allocates a PTY, so the child sees a real tty (vim/less/agent
  // REPL work). stty runs inside the pty to give it a usable window size.
  // `iutf8` is essential: without it the tty erases one *byte* per Backspace, so
  // a 3-byte CJK character can never be deleted cleanly.
  return `/usr/bin/script -qfc 'stty rows ${opts.rows} cols ${opts.cols} iutf8 2>/dev/null; ${inner}' /dev/null`
}

export async function writeVmShellInput(data: string): Promise<boolean> {
  const module = getModule()
  if (!module) return false
  try {
    return await module.writeShellInput(data)
  } catch {
    return false
  }
}

export async function stopVmShell(): Promise<boolean> {
  const module = getModule()
  if (!module) return false
  try {
    return await module.stopShell()
  } catch {
    return false
  }
}

export function subscribeVmShellOutput(handler: (chunk: string) => void): () => void {
  const subscription = DeviceEventEmitter.addListener(VM_SHELL_OUTPUT_EVENT, (event: any) => {
    if (typeof event?.data === 'string') handler(event.data)
  })
  return () => subscription.remove()
}

export function subscribeVmProgress(handler: (progress: VmInstallProgress) => void): () => void {
  const subscription = DeviceEventEmitter.addListener(VM_PROGRESS_EVENT, handler)
  return () => subscription.remove()
}
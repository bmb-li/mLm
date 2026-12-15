/**
 * 让 mLm-agent 在 VM 里可用、可运行。
 *
 * 三件事：
 *   1. 把打包在 APK 里的 agent 资产解包到 /root/.mlm/agent（二进制 + 源码）；
 *   2. 写 config.json，让 agent 指向 mLm 自己的 OpenAI 兼容服务（8889）；
 *   3. 用 stdio 管道把它启动起来（没有端口，App 独占）。
 *
 * 8889 上那个 TCP 服务本身是给局域网用的推理接口，和这里的进程间通信互不影响。
 */

import { loadServerSettings } from '../tcp/serverSettings'
import {
  buildAgentCommand,
  buildAgentConfig,
  AGENT_HOME,
} from '../agent/mlmAgentProtocol'
import {
  getVmStatus,
  isVmSupported,
  readVmFile,
  runInVm,
  startAgentStdio,
  stopVmProcess,
  writeVmFile,
} from './VmBridge'
import { AGENT_CONFIG_GUEST_PATH, ensureAgentInstalled } from './agentAssets'
import { syncDeviceBridgeToGuest } from '../device/deviceBridge'

/** agent 通过它调用本机模型；这是 loopback，不会暴露到局域网。 */
export const MLM_ENDPOINT = 'http://127.0.0.1:8889/v1/chat/completions'

export { AGENT_CONFIG_GUEST_PATH, ensureAgentInstalled }

export interface EnsureAgentResult {
  started: boolean
  running: boolean
  reason?: 'unsupported' | 'not-installed' | 'missing-assets' | 'already-running' | 'failed'
  error?: string
}

/** 首次使用：在 VM 里装 gcc 才能自己重编，属于可选能力。 */
export async function buildAgentInVm(): Promise<{ ok: boolean; log: string }> {
  const status = await getVmStatus()
  if (!status.installed) return { ok: false, log: 'VM 未安装' }
  const result = await runInVm(`export HOME=/root; cd ${AGENT_HOME} && make 2>&1`, 180_000)
  return { ok: result.exitCode === 0, log: result.output }
}

/**
 * 写 config.json（端点 / 模型 / 密钥）。终端会话也需要它，但不该顺带
 * 启动 App 用的 stdio 进程，所以单独拆出来。
 */
export async function writeAgentConfig(model: string): Promise<boolean> {
  const server = await loadServerSettings()
  const config = buildAgentConfig({
    endpoint: MLM_ENDPOINT,
    model: model || 'default',
    apiKey: server.apiKey,
    memory: 'main',
    autonomy: 2,
  })
  const existing = await readVmFile(AGENT_CONFIG_GUEST_PATH)
  const changed = (existing || '').trim() !== config.trim()
  if (!changed) return false
  await writeVmFile(AGENT_CONFIG_GUEST_PATH, config)
  return true
}

/**
 * 串行化：切模式时 effect 会因为 server.isRunning / 模型变化连续触发，
 * 并发进入会各起一个 proot（事件重复、内存翻倍）。
 */
let tail: Promise<unknown> = Promise.resolve()

export function ensureAgentRunning(model: string): Promise<EnsureAgentResult> {
  const next = tail.then(() => startAgent(model))
  tail = next.catch(() => {})
  return next
}

async function startAgent(model: string): Promise<EnsureAgentResult> {
  if (!isVmSupported()) {
    return { started: false, running: false, reason: 'unsupported' }
  }

  const status = await getVmStatus()
  if (!status.installed) {
    return { started: false, running: false, reason: 'not-installed' }
  }

  try {
    // 二进制和源码都由 APK 提供：解包后即可运行，想在 VM 里重编再装 gcc。
    const installed = await ensureAgentInstalled()
    if (!installed) {
      return {
        started: false,
        running: false,
        reason: 'missing-assets',
        error: 'APK 里缺少 vm/agent.tgz（构建时先跑 scripts/build-agent.sh）',
      }
    }

    // 把设备能力桥的开关/token 同步到 guest，智能体和 mlm-device CLI 才读得到
    await syncDeviceBridgeToGuest().catch(() => {})
    const changed = await writeAgentConfig(model)
    if (changed && status.agentRunning) {
      // 运行中的进程已经把旧配置读进内存，换配置要重启（只停管道进程，
      // 不动终端页那个独立的 REPL）。
      await stopVmProcess().catch(() => {})
    }
    const started = await startAgentStdio(buildAgentCommand())
    return {
      started: changed || !status.agentRunning,
      running: !!started?.running,
    }
  } catch (error: any) {
    return {
      started: false,
      running: false,
      reason: 'failed',
      error: error?.message || String(error),
    }
  }
}

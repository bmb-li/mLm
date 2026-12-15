/**
 * APK 里的 agent 资产（`assets/vm/agent.tgz`）→ VM 的 /root/.mlm/agent。
 *
 * 单独一个模块，不依赖服务器设置，所以可以在任何地方（包括测试环境）安全引入。
 */

import { getVmStatus, installAgentAssets, isVmSupported } from './VmBridge'

/** config.json 在 guest 里的相对路径（相对 rootfs）。 */
export const AGENT_CONFIG_GUEST_PATH = 'root/.mlm/agent/config.json'

export async function isAgentInstalled(): Promise<boolean> {
  if (!isVmSupported()) return false
  const status = await getVmStatus()
  return !!status.installed
}

/**
 * 解包二进制 + 源码；返回二进制是否就位。
 *
 * 同一个 APK 版本内只解包一次（智能体会改自己的 src/，反复覆盖会抹掉改动）；
 * `force` 用于开发时强制刷新。
 */
let tail: Promise<unknown> = Promise.resolve()

export function ensureAgentInstalled(force = false): Promise<boolean> {
  // 解包走 native 的锁，但这里也排队，省得同一个 APK 反复读 tgz。
  const next = tail.then(async () => {
    if (!(await isAgentInstalled())) return false
    return installAgentAssets(force)
  })
  tail = next.catch(() => {})
  return next
}

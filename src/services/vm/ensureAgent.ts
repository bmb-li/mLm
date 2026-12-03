/**
 * Brings the agent up on demand.
 *
 * Called when the user switches to agent mode: the sandbox is the "VM", so
 * "start the VM" means "make sure the agent runtime is running and pointed at
 * mLm's own inference server".
 */

import { loadServerSettings } from '../tcp/serverSettings'
import {
  AGENT_CONFIG_PATH,
  DEFAULT_AGENT_PORT,
  buildAgentStartCommand,
  buildZeroclawConfig,
} from './agentConfig'
import { getVmStatus, isVmSupported, startVmProcess, writeVmFile } from './VmBridge'

export const MLM_ENDPOINT = 'http://127.0.0.1:8889/v1/chat/completions'

export interface EnsureAgentResult {
  started: boolean
  running: boolean
  reason?: 'unsupported' | 'not-installed' | 'already-running' | 'failed'
  error?: string
}

export async function ensureAgentRunning(model: string): Promise<EnsureAgentResult> {
  if (!isVmSupported()) {
    return { started: false, running: false, reason: 'unsupported' }
  }

  const status = await getVmStatus()
  if (!status.installed) {
    return { started: false, running: false, reason: 'not-installed' }
  }
  if (status.agentRunning) {
    return { started: false, running: true, reason: 'already-running' }
  }

  try {
    const server = await loadServerSettings()
    const config = buildZeroclawConfig({
      endpointUrl: MLM_ENDPOINT,
      model: model || 'default',
      apiKey: server.apiKey,
      port: DEFAULT_AGENT_PORT,
    })
    await writeVmFile(AGENT_CONFIG_PATH, config)
    await startVmProcess(
      buildAgentStartCommand({ endpointUrl: MLM_ENDPOINT, model, port: DEFAULT_AGENT_PORT }),
    )
    return { started: true, running: true }
  } catch (error: any) {
    return { started: false, running: false, reason: 'failed', error: error?.message || String(error) }
  }
}
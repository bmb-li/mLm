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
  AGENT_WEB_DIST_DIR,
  DEFAULT_AGENT_PORT,
  buildGatewayStartCommand,
  buildZeroclawConfig,
  mergeZeroclawConfig,
} from './agentConfig'
import {
  getVmStatus,
  installWebAssets,
  isVmSupported,
  readVmFile,
  startVmProcess,
  stopVmProcess,
  writeVmFile,
} from './VmBridge'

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

  try {
    const server = await loadServerSettings()
    const config = buildZeroclawConfig({
      endpointUrl: MLM_ENDPOINT,
      model: model || 'default',
      apiKey: server.apiKey,
      port: DEFAULT_AGENT_PORT,
      // The embedded dashboard is loaded straight into a WebView, so the
      // pairing handshake is skipped. The listener is loopback-only.
      requirePairing: false,
      webDistDir: AGENT_WEB_DIST_DIR,
    })
    // The native side keeps this idempotent: it only restarts when the live
    // process was not started with our pipes (e.g. an earlier gateway run).
    const existing = await readVmFile(AGENT_CONFIG_PATH)
    const next = mergeZeroclawConfig(existing, config)
    const configChanged = next !== (existing || '')
    if (configChanged) {
      await writeVmFile(AGENT_CONFIG_PATH, next)
      // A running gateway keeps its in-memory config, so apply changes by
      // restarting it (only when something actually changed).
      await stopVmProcess().catch(() => {})
    }
    // The dashboard is plain static files on disk (gateway.web_dist_dir), so it
    // can be restyled without rebuilding the Rust binary. Unpack the bundled
    // build, then run the gateway and let the WebView talk to it.
    await installWebAssets()
    await startVmProcess(
      buildGatewayStartCommand({ endpointUrl: MLM_ENDPOINT, model, port: DEFAULT_AGENT_PORT }),
    )
    return { started: !status.agentRunning, running: true }
  } catch (error: any) {
    return { started: false, running: false, reason: 'failed', error: error?.message || String(error) }
  }
}
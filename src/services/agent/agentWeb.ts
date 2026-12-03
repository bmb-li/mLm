/**
 * The agent's own web dashboard, served by the in-VM gateway.
 *
 * Agent sessions, tool calls and approvals live inside the agent, so the UI for
 * them is the dashboard the gateway serves — not mLm's chat list. We only have
 * to make sure the gateway is up and hand the WebView its URL.
 */

import { DEFAULT_AGENT_PORT } from '../vm/agentConfig'

export const AGENT_WEB_PORT = DEFAULT_AGENT_PORT
export const AGENT_WEB_URL = `http://127.0.0.1:${AGENT_WEB_PORT}/`
export const AGENT_HEALTH_URL = `http://127.0.0.1:${AGENT_WEB_PORT}/health`

/** Poll the gateway until it answers, or give up. */
export async function waitForAgentWeb(timeoutMs = 40_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
      const timer = controller ? setTimeout(() => controller.abort(), 2000) : null
      const res = await fetch(AGENT_HEALTH_URL, { signal: controller?.signal as any })
      if (timer) clearTimeout(timer)
      if (res.ok) return true
    } catch {
      // not up yet
    }
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  return false
}
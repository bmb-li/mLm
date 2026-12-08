/**
 * The currently selected backend, readable from non-React code.
 *
 * The local API server needs to know whether to answer from llama.rn or from a
 * remote provider, but it lives outside the React tree (inside the TCP server
 * callback) and must not depend on `useLlm` (that would make the providers
 * circular). `LlmProvider` pushes the selection here and the server reads it
 * per request.
 */

import type { LlmMode } from './types'
import type { LlmSelection, RemoteProvider } from './providers'

export interface ActiveSelectionSnapshot {
  mode: LlmMode
  providers: RemoteProvider[]
  selection: LlmSelection
}

let snapshot: ActiveSelectionSnapshot = {
  mode: 'local',
  providers: [],
  selection: { mode: 'local' },
}

export function setActiveSelection(next: ActiveSelectionSnapshot): void {
  snapshot = next
}

export function getActiveSelection(): ActiveSelectionSnapshot {
  return snapshot
}

/** Provider the server should use, if any. */
export function getActiveProvider(): RemoteProvider | undefined {
  const { providers, selection } = snapshot
  return providers.find(p => p.id === selection.providerId) || providers[0]
}

/**
 * True when the next completion should be served by a remote provider.
 * Agent mode follows `agentBackend`, everything else follows the mode itself.
 */
export function shouldUseRemote(): boolean {
  const { mode, selection } = snapshot
  if (mode === 'remote') return true
  if (mode === 'agent') return selection.agentBackend === 'remote'
  return false
}

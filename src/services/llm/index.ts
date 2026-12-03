/**
 * Public entry point for the LLM layer.
 *
 * Screens should depend on `useLlm()` from `src/contexts/LlmContext` rather
 * than importing a concrete client, so switching between local/remote/agent
 * never touches call sites.
 */

export * from './types'
export * from './sse'
export * from './openaiStream'
export * from './providers'
export { createLocalClient, toLocalParams, type LocalClientOptions } from './localClient'
export { createRemoteClient, DEFAULT_REMOTE_TIMEOUT_MS, type RemoteClientOptions } from './remoteClient'
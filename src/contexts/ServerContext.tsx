/**
 * App-scoped owner of the local OpenAI-compatible server.
 *
 * The server used to live inside `LocalServerScreen`, which meant its lifetime
 * depended on that screen being mounted and on the user toggling it manually.
 * Agent mode needs it as soon as it is used, so it is hoisted here and exposed
 * through a context.
 *
 * Note: plain local chat does NOT need this server — it talks to llama.rn
 * in-process. The server only exists for cross-process consumers (the agent in
 * the VM, other apps, LAN clients).
 */

import React, { createContext, useContext } from 'react'

import { useLocalServer } from '../hooks/useLocalServer'

export type ServerStateApi = ReturnType<typeof useLocalServer>

const ServerContext = createContext<ServerStateApi | null>(null)

export function ServerProvider({ children }: { children: React.ReactNode }) {
  const server = useLocalServer()
  return <ServerContext.Provider value={server}>{children}</ServerContext.Provider>
}

export function useServer(): ServerStateApi {
  const ctx = useContext(ServerContext)
  if (!ctx) throw new Error('useServer must be used within ServerProvider')
  return ctx
}
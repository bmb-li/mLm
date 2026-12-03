/**
 * Types for the embedded VM (proot + Ubuntu rootfs running inside this app).
 */

export interface VmStatus {
  /** Rootfs extracted and bash available. */
  installed: boolean
  /** A detached guest process (the agent) is alive. */
  agentRunning: boolean
  /** Bytes used by the extracted rootfs. */
  sizeBytes: number
  /** Host path of the rootfs, for diagnostics only. */
  rootDir: string
  logPath: string
}

export interface VmExecResult {
  exitCode: number
  output: string
  timedOut: boolean
}

export interface VmInstallProgress {
  stage: string
  percent: number
}

export const EMPTY_STATUS: VmStatus = {
  installed: false,
  agentRunning: false,
  sizeBytes: 0,
  rootDir: '',
  logPath: '',
}
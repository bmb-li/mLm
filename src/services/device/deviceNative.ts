/**
 * 原生设备能力模块（DeviceCapabilityModule）的薄封装。
 * 非 Android / 模块缺失时返回清晰错误而不是崩溃。
 */

import { NativeModules, Platform } from 'react-native'

const MODULE_NAME = 'DeviceCapabilityModule'

export interface DeviceHardwareStatus {
  sensors: number
  vibrator: boolean
  cameras: number
  flash: boolean
  location: boolean
  bluetooth: boolean
  torchOn: boolean
}

interface NativeDeviceModule {
  status(): Promise<DeviceHardwareStatus>
  execute(command: string, args: Record<string, any>): Promise<any>
}

function getModule(): NativeDeviceModule | null {
  if (Platform.OS !== 'android') return null
  const native = (NativeModules as Record<string, unknown>)[MODULE_NAME]
  return (native as NativeDeviceModule) || null
}

export function isDeviceNativeAvailable(): boolean {
  return getModule() !== null
}

export async function deviceHardwareStatus(): Promise<DeviceHardwareStatus> {
  const module = getModule()
  if (!module) {
    return { sensors: 0, vibrator: false, cameras: 0, flash: false, location: false, bluetooth: false, torchOn: false }
  }
  try {
    return await module.status()
  } catch {
    return { sensors: 0, vibrator: false, cameras: 0, flash: false, location: false, bluetooth: false, torchOn: false }
  }
}

export async function executeDeviceCommand(command: string, args: Record<string, any> = {}): Promise<any> {
  const module = getModule()
  if (!module) throw new Error('device capabilities are not available on this platform')
  return module.execute(command, args)
}

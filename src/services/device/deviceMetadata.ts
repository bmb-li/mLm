/**
 * 暴露给虚拟机 / 智能体的手机能力清单（参考 openclaw-termux 的 node capabilities）。
 *
 * 权限用 Android 的权限字符串，设置页用 PermissionsAndroid 申请。
 */

export type DeviceCapabilityId =
  | 'device'
  | 'battery'
  | 'vibrate'
  | 'torch'
  | 'camera'
  | 'location'
  | 'sensor'
  | 'clipboard'
  | 'notify'
  | 'speech'
  | 'display'

export interface DeviceCapability {
  id: DeviceCapabilityId
  icon: string
  commands: string[]
  /** 运行时需要授予的权限；空数组表示不需要授权。 */
  permissions: string[]
}

export const PERM = {
  CAMERA: 'android.permission.CAMERA',
  FINE_LOCATION: 'android.permission.ACCESS_FINE_LOCATION',
  COARSE_LOCATION: 'android.permission.ACCESS_COARSE_LOCATION',
  BODY_SENSORS: 'android.permission.BODY_SENSORS',
  POST_NOTIFICATIONS: 'android.permission.POST_NOTIFICATIONS',
} as const

export const DEVICE_CAPABILITIES: DeviceCapability[] = [
  { id: 'device', icon: '📱', commands: ['device.info'], permissions: [] },
  { id: 'battery', icon: '🔋', commands: ['battery.status'], permissions: [] },
  { id: 'vibrate', icon: '📳', commands: ['haptic.vibrate'], permissions: [] },
  { id: 'torch', icon: '🔦', commands: ['flash.on', 'flash.off', 'flash.toggle', 'flash.status'], permissions: [PERM.CAMERA] },
  { id: 'camera', icon: '📷', commands: ['camera.list', 'camera.snap'], permissions: [PERM.CAMERA] },
  {
    id: 'location',
    icon: '📍',
    commands: ['location.get'],
    permissions: [PERM.FINE_LOCATION, PERM.COARSE_LOCATION],
  },
  { id: 'sensor', icon: '📈', commands: ['sensor.list', 'sensor.read'], permissions: [PERM.BODY_SENSORS] },
  { id: 'clipboard', icon: '📋', commands: ['clipboard.get', 'clipboard.set'], permissions: [] },
  { id: 'notify', icon: '🔔', commands: ['notify', 'toast.show'], permissions: [PERM.POST_NOTIFICATIONS] },
  { id: 'speech', icon: '🗣️', commands: ['tts.speak', 'tts.stop'], permissions: [] },
  {
    id: 'display',
    icon: '🖼️',
    commands: ['canvas.clear', 'canvas.draw', 'canvas.html', 'browser.open'],
    permissions: [],
  },
]

export function allDeviceCommands(): string[] {
  return DEVICE_CAPABILITIES.flatMap(cap => cap.commands)
}

/** 权限去重，供设置页一次申请。 */
export function allRuntimePermissions(): string[] {
  return Array.from(new Set(DEVICE_CAPABILITIES.flatMap(cap => cap.permissions)))
}

export const DEVICE_BRIDGE_HOST = '127.0.0.1'
export const DEVICE_BRIDGE_PORT = 8890
export const DEVICE_BRIDGE_URL = `http://${DEVICE_BRIDGE_HOST}:${DEVICE_BRIDGE_PORT}`
/** guest 内的设备描述文件（CLI 与 mLm-agent 都读它）。 */
export const DEVICE_GUEST_CONFIG_PATH = 'root/.mlm/device.json'

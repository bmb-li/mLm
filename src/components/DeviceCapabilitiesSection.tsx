import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, PermissionsAndroid, Platform, StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native'

import SettingsSection from './SettingsSection'
import { useTheme } from '../contexts/ThemeContext'
import { useI18n } from '../contexts/I18nContext'
import {
  DEVICE_CAPABILITIES,
  PERM,
  allRuntimePermissions,
  type DeviceCapability,
  type DeviceCapabilityId,
} from '../services/device/deviceMetadata'
import {
  getDeviceBridgeState,
  setDeviceBridgeEnabled,
  type DeviceBridgeState,
} from '../services/device/deviceBridge'
import {
  deviceHardwareStatus,
  isDeviceNativeAvailable,
  type DeviceHardwareStatus,
} from '../services/device/deviceNative'

const ANDROID_PERMS: Record<string, any> = {
  [PERM.CAMERA]: PermissionsAndroid.PERMISSIONS.CAMERA,
  [PERM.FINE_LOCATION]: PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
  [PERM.COARSE_LOCATION]: PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION,
  [PERM.BODY_SENSORS]: PermissionsAndroid.PERMISSIONS.BODY_SENSORS,
  [PERM.POST_NOTIFICATIONS]:
    (PermissionsAndroid.PERMISSIONS as any).POST_NOTIFICATIONS || PERM.POST_NOTIFICATIONS,
}

function androidPermission(perm: string): any {
  return ANDROID_PERMS[perm] || perm
}

export default function DeviceCapabilitiesSection() {
  const { theme } = useTheme()
  const { t } = useI18n()
  const colors = theme.colors

  const [bridge, setBridge] = useState<DeviceBridgeState | null>(null)
  const [hardware, setHardware] = useState<DeviceHardwareStatus | null>(null)
  const [permissions, setPermissions] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    const state = await getDeviceBridgeState().catch(() => null)
    setBridge(state)
    const hw = await deviceHardwareStatus().catch(() => null)
    setHardware(hw)
    if (Platform.OS !== 'android') return
    const status: Record<string, boolean> = {}
    for (const perm of allRuntimePermissions()) {
      try {
        status[perm] = await PermissionsAndroid.check(androidPermission(perm))
      } catch {
        status[perm] = false
      }
    }
    setPermissions(status)
  }, [])

  useEffect(() => {
    refresh().catch(() => {})
  }, [refresh])

  const handleToggle = useCallback(async (enabled: boolean) => {
    setBusy(true)
    setMessage(null)
    try {
      const next = await setDeviceBridgeEnabled(enabled)
      setBridge(next)
      if (enabled && !next.running) {
        setMessage(t.llm.testFail.replace('{error}', `127.0.0.1:8890`))
      }
    } catch (error: any) {
      setMessage(error?.message || String(error))
    } finally {
      setBusy(false)
    }
  }, [t])

  const requestPermissions = useCallback(async (perms: string[]) => {
    if (Platform.OS !== 'android' || perms.length === 0) return
    setMessage(null)
    try {
      await PermissionsAndroid.requestMultiple(perms.map(androidPermission) as any)
      await refresh()
    } catch (error: any) {
      setMessage(t.device.requestFail + (error?.message ? `: ${error.message}` : ''))
    }
  }, [refresh, t])

  const missingPermissions = useMemo(() => {
    return allRuntimePermissions().filter(perm => permissions[perm] === false)
  }, [permissions])

  const permissionLabel = (perm: string): string => {
    if (perm === PERM.CAMERA) return t.device.perms.camera
    if (perm === PERM.FINE_LOCATION || perm === PERM.COARSE_LOCATION) return t.device.perms.location
    if (perm === PERM.BODY_SENSORS) return t.device.perms.bodySensors
    if (perm === PERM.POST_NOTIFICATIONS) return t.device.perms.notifications
    return perm
  }

  const capLabel = (cap: DeviceCapability): string => {
    const id: DeviceCapabilityId = cap.id
    return t.device.caps[id]
  }

  const enabled = !!bridge?.enabled
  const running = !!bridge?.running
  const nativeOk = isDeviceNativeAvailable()

  return (
    <SettingsSection title={t.device.title}>
      <Text style={[styles.desc, { color: colors.textSecondary }]}>{t.device.desc}</Text>

      <View style={styles.row}>
        <View style={styles.rowLeft}>
          <View style={[styles.iconBox, { backgroundColor: colors.card }]}>
            <Text style={{ fontSize: 20 }}>🧩</Text>
          </View>
          <View style={styles.rowText}>
            <Text style={[styles.title, { color: colors.text }]}>{t.device.enable}</Text>
            <Text style={[styles.sub, { color: running ? '#22a06b' : colors.textSecondary }]}>
              {bridge ? (running ? `${t.device.running} · ${bridge.url}` : t.device.stopped) : '…'}
              {!nativeOk ? ' (native module missing)' : ''}
            </Text>
          </View>
        </View>
        {busy ? (
          <ActivityIndicator size="small" color={colors.primary} />
        ) : (
          <Switch
            value={enabled}
            onValueChange={value => handleToggle(value).catch(() => {})}
            thumbColor={enabled ? colors.primary : colors.textSecondary}
          />
        )}
      </View>

      {message ? (
        <Text style={[styles.message, { color: colors.error }]}>{message}</Text>
      ) : null}

      {hardware ? (
        <View style={[styles.hardwareBox, { borderColor: colors.border }]}>
          <Text style={[styles.hardwareTitle, { color: colors.textSecondary }]}>{t.device.hardware}</Text>
          <Text style={[styles.hardwareText, { color: colors.text }]}>
            {t.device.hardwareSummary
              .replace('{sensors}', String(hardware.sensors))
              .replace('{vibrator}', hardware.vibrator ? '✓' : '—')
              .replace('{cameras}', String(hardware.cameras))
              .replace('{flash}', hardware.flash ? '✓' : '—')}
          </Text>
        </View>
      ) : null}

      <View style={styles.permHeader}>
        <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>
          {t.device.permissions}
        </Text>
        {missingPermissions.length > 0 ? (
          <TouchableOpacity onPress={() => requestPermissions(missingPermissions)}>
            <Text style={[styles.grantText, { color: colors.primary }]}>
              {t.device.grant} ({missingPermissions.length})
            </Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {DEVICE_CAPABILITIES.map(cap => {
        const missing = cap.permissions.filter(perm => permissions[perm] === false)
        const hasPerms = cap.permissions.length > 0
        return (
          <View key={cap.id} style={[styles.capRow, { borderColor: colors.border }]}>
            <Text style={styles.capIcon}>{cap.icon}</Text>
            <View style={styles.capText}>
              <Text style={[styles.capName, { color: colors.text }]}>{capLabel(cap)}</Text>
              <Text style={[styles.capCommands, { color: colors.textSecondary }]} numberOfLines={2}>
                {cap.commands.join(' · ')}
              </Text>
              {hasPerms && missing.length > 0 ? (
                <Text style={[styles.capPerm, { color: '#e59a1a' }]}>
                  {t.device.notGranted}: {missing.map(permissionLabel).join(' / ')}
                </Text>
              ) : null}
            </View>
            {!hasPerms ? (
              <Text style={[styles.permState, { color: colors.textSecondary }]}>{t.device.none}</Text>
            ) : missing.length === 0 ? (
              <Text style={[styles.permState, { color: '#22a06b' }]}>✓ {t.device.granted}</Text>
            ) : (
              <TouchableOpacity
                style={[styles.grantBtn, { borderColor: colors.primary }]}
                onPress={() => requestPermissions(cap.permissions)}
              >
                <Text style={[styles.grantText, { color: colors.primary }]}>{t.device.grant}</Text>
              </TouchableOpacity>
            )}
          </View>
        )
      })}

      <Text style={[styles.hint, { color: colors.textSecondary }]}>{t.device.cliHint}</Text>
    </SettingsSection>
  )
}

const styles = StyleSheet.create({
  desc: { fontSize: 13, lineHeight: 19, marginBottom: 10 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    gap: 8,
  },
  rowLeft: { flexDirection: 'row', alignItems: 'center', flex: 1, gap: 12 },
  iconBox: { width: 40, height: 40, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  rowText: { flex: 1 },
  title: { fontSize: 15, fontWeight: '500' },
  sub: { fontSize: 12, marginTop: 2 },
  message: { fontSize: 12, marginVertical: 6 },
  hardwareBox: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    marginTop: 8,
  },
  hardwareTitle: { fontSize: 11, marginBottom: 4 },
  hardwareText: { fontSize: 12 },
  permHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 14,
    marginBottom: 4,
  },
  sectionLabel: { fontSize: 12, fontWeight: '600' },
  capRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 9,
    gap: 10,
  },
  capIcon: { fontSize: 18, width: 24, textAlign: 'center' },
  capText: { flex: 1 },
  capName: { fontSize: 14, fontWeight: '500' },
  capCommands: { fontSize: 11, marginTop: 2 },
  capPerm: { fontSize: 11, marginTop: 3 },
  permState: { fontSize: 11, fontWeight: '600' },
  grantBtn: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  grantText: { fontSize: 12, fontWeight: '600' },
  hint: { fontSize: 11, lineHeight: 17, marginTop: 12 },
})

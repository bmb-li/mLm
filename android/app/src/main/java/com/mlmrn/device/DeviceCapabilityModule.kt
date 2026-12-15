package com.mlmrn.device

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.bluetooth.BluetoothAdapter
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.ImageFormat
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.hardware.camera2.params.StreamConfigurationMap
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.media.ImageReader
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.DisplayMetrics
import android.view.WindowManager
import android.widget.Toast
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.ReadableType
import com.facebook.react.bridge.WritableArray
import com.facebook.react.bridge.WritableMap
import com.mlmrn.vm.VmPaths
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 把手机硬件能力暴露给虚拟机 / 智能体（参考 openclaw-termux 的 node 能力）。
 *
 * 只负责执行具体命令；网络入口（127.0.0.1:8890）和权限申请在 JS 层做。
 * 每个命令都返回 { result } 给 JS 拼成统一响应。
 */
class DeviceCapabilityModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private val paths = VmPaths(reactContext)
    private val mainHandler = Handler(Looper.getMainLooper())

    @Volatile
    private var torchOn: Boolean = false

    override fun getName(): String = "DeviceCapabilityModule"

    private fun wmap(vararg pairs: Pair<String, Any?>): WritableMap {
        val map = Arguments.createMap()
        for ((key, value) in pairs) {
            when (value) {
                null -> map.putNull(key)
                is String -> map.putString(key, value)
                is Boolean -> map.putBoolean(key, value)
                is Int -> map.putInt(key, value)
                is Long -> map.putDouble(key, value.toDouble())
                is Float -> map.putDouble(key, value.toDouble())
                is Double -> map.putDouble(key, value)
                is WritableMap -> map.putMap(key, value)
                is WritableArray -> map.putArray(key, value)
                else -> map.putString(key, value.toString())
            }
        }
        return map
    }

    private fun granted(permission: String): Boolean =
        reactContext.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    private fun argString(args: ReadableMap?, key: String, fallback: String = ""): String {
        if (args == null || !args.hasKey(key)) return fallback
        return when (args.getType(key)) {
            ReadableType.String -> args.getString(key) ?: fallback
            ReadableType.Number -> args.getDouble(key).let { if (it == it.toLong().toDouble()) it.toLong().toString() else it.toString() }
            ReadableType.Boolean -> args.getBoolean(key).toString()
            else -> fallback
        }
    }

    private fun argInt(args: ReadableMap?, key: String, fallback: Int): Int {
        if (args == null || !args.hasKey(key)) return fallback
        return when (args.getType(key)) {
            ReadableType.Number -> args.getDouble(key).toInt()
            ReadableType.String -> args.getString(key)?.trim()?.toIntOrNull() ?: fallback
            else -> fallback
        }
    }

    private fun argBoolean(args: ReadableMap?, key: String, fallback: Boolean): Boolean {
        if (args == null || !args.hasKey(key)) return fallback
        return when (args.getType(key)) {
            ReadableType.Boolean -> args.getBoolean(key)
            ReadableType.String -> args.getString(key)?.lowercase() == "true"
            else -> fallback
        }
    }

    /** 快速探测各类硬件是否存在（供设置页展示）。 */
    @ReactMethod
    fun status(promise: Promise) {
        try {
            val sensors = (reactContext.getSystemService(Context.SENSOR_SERVICE) as? SensorManager)
                ?.getSensorList(Sensor.TYPE_ALL)?.size ?: 0
            val vibrator = reactContext.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            val cameraManager = reactContext.getSystemService(Context.CAMERA_SERVICE) as? CameraManager
            var cameras = 0
            var flash = false
            try {
                val ids = cameraManager?.cameraIdList ?: emptyArray()
                cameras = ids.size
                flash = ids.any { id ->
                    cameraManager?.getCameraCharacteristics(id)
                        ?.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
                }
            } catch (_: Throwable) {
            }
            val locationManager = reactContext.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
            val location = locationManager != null &&
                (locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER) ||
                    locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER))
            val bluetooth = BluetoothAdapter.getDefaultAdapter() != null
            promise.resolve(
                wmap(
                    "sensors" to sensors,
                    "vibrator" to (vibrator?.hasVibrator() == true),
                    "cameras" to cameras,
                    "flash" to flash,
                    "location" to location,
                    "bluetooth" to bluetooth,
                    "torchOn" to torchOn,
                ),
            )
        } catch (error: Throwable) {
            promise.reject("DEVICE_STATUS_FAILED", error.message, error)
        }
    }

    @ReactMethod
    fun execute(command: String, args: ReadableMap?, promise: Promise) {
        try {
            when (command) {
                "device.info" -> promise.resolve(deviceInfo())
                "battery.status" -> promise.resolve(batteryStatus())
                "haptic.vibrate" -> promise.resolve(vibrate(args))
                "clipboard.get" -> promise.resolve(clipboardGet())
                "clipboard.set" -> promise.resolve(clipboardSet(args))
                "toast.show" -> promise.resolve(toastShow(args))
                "notify" -> promise.resolve(notifyShow(args, promise))
                "location.get" -> locationGet(args, promise)
                "sensor.list" -> promise.resolve(sensorList())
                "sensor.read" -> sensorRead(args, promise)
                "flash.on" -> promise.resolve(setTorch(true))
                "flash.off" -> promise.resolve(setTorch(false))
                "flash.toggle" -> promise.resolve(setTorch(!torchOn))
                "flash.status" -> promise.resolve(flashStatus())
                "camera.list" -> promise.resolve(cameraList())
                "camera.snap" -> cameraSnap(args, promise)
                else -> promise.reject("DEVICE_UNKNOWN_COMMAND", "unknown device command: $command")
            }
        } catch (error: Throwable) {
            promise.reject("DEVICE_COMMAND_FAILED", error.message ?: "command failed", error)
        }
    }

    // ── 设备信息 ──────────────────────────────────────────────

    private fun deviceInfo(): WritableMap {
        val metrics = DisplayMetrics()
        val wm = reactContext.getSystemService(Context.WINDOW_SERVICE) as? WindowManager
        wm?.defaultDisplay?.getMetrics(metrics)
        return wmap(
            "model" to Build.MODEL,
            "manufacturer" to Build.MANUFACTURER,
            "brand" to Build.BRAND,
            "device" to Build.DEVICE,
            "product" to Build.PRODUCT,
            "android" to Build.VERSION.RELEASE,
            "sdk" to Build.VERSION.SDK_INT,
            "abi" to (Build.SUPPORTED_ABIS.firstOrNull() ?: ""),
            "screen" to wmap(
                "width" to metrics.widthPixels,
                "height" to metrics.heightPixels,
                "density" to metrics.density,
            ),
        )
    }

    // ── 电池 ──────────────────────────────────────────────────

    private fun batteryStatus(): WritableMap {
        val intent: Intent? = reactContext.registerReceiver(
            null,
            IntentFilter(Intent.ACTION_BATTERY_CHANGED),
        )
        val bm = reactContext.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
        val level = intent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = intent?.getIntExtra(BatteryManager.EXTRA_SCALE, 100)?.takeIf { it > 0 } ?: 100
        val percent = if (level >= 0) Math.round(level * 100.0 / scale) else bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: -1
        val status = intent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
        val plugged = intent?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0
        val tempTenths = intent?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, Int.MIN_VALUE) ?: Int.MIN_VALUE
        val voltage = intent?.getIntExtra(BatteryManager.EXTRA_VOLTAGE, -1) ?: -1
        val charging = status == BatteryManager.BATTERY_STATUS_CHARGING || plugged != 0
        return wmap(
            "level" to percent,
            "charging" to charging,
            "plugged" to when (plugged) {
                BatteryManager.BATTERY_PLUGGED_AC -> "ac"
                BatteryManager.BATTERY_PLUGGED_USB -> "usb"
                BatteryManager.BATTERY_PLUGGED_WIRELESS -> "wireless"
                else -> "none"
            },
            "temperature" to if (tempTenths != Int.MIN_VALUE) tempTenths / 10.0 else null,
            "voltage" to if (voltage > 0) voltage else null,
            "technology" to intent?.getStringExtra(BatteryManager.EXTRA_TECHNOLOGY),
        )
    }

    // ── 震动 / 手电筒 / 剪贴板 / 通知 ─────────────────────────

    private fun getVibrator(): Vibrator? {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val vm = reactContext.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
            vm?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            reactContext.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
    }

    private fun vibrate(args: ReadableMap?): WritableMap {
        val duration = argInt(args, "duration_ms", argInt(args, "ms", 300)).coerceIn(1, 10_000)
        val vibrator = getVibrator()
        if (vibrator == null || !vibrator.hasVibrator()) {
            throw IllegalStateException("no vibrator")
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            vibrator.vibrate(VibrationEffect.createOneShot(duration.toLong(), VibrationEffect.DEFAULT_AMPLITUDE))
        } else {
            @Suppress("DEPRECATION")
            vibrator.vibrate(duration.toLong())
        }
        return wmap("vibrated" to true, "duration_ms" to duration)
    }

    private fun clipboardGet(): WritableMap {
        val cm = reactContext.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            ?: throw IllegalStateException("no clipboard service")
        val clip = cm.primaryClip
        val parts = ArrayList<String>()
        if (clip != null) {
            for (i in 0 until clip.itemCount) {
                val text = clip.getItemAt(i).coerceToText(reactContext)?.toString()
                if (!text.isNullOrEmpty()) parts.add(text)
            }
        }
        return wmap("text" to parts.joinToString("\n"))
    }

    private fun clipboardSet(args: ReadableMap?): WritableMap {
        val text = argString(args, "text")
        val cm = reactContext.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            ?: throw IllegalStateException("no clipboard service")
        cm.setPrimaryClip(ClipData.newPlainText("mLm", text))
        return wmap("ok" to true, "length" to text.length)
    }

    private fun toastShow(args: ReadableMap?): WritableMap {
        val text = argString(args, "text").ifEmpty { " " }
        val duration = if (argString(args, "duration") == "long") Toast.LENGTH_LONG else Toast.LENGTH_SHORT
        mainHandler.post { Toast.makeText(reactContext, text, duration).show() }
        return wmap("shown" to true)
    }

    private fun notifyShow(args: ReadableMap?, promise: Promise): WritableMap {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            !granted("android.permission.POST_NOTIFICATIONS")
        ) {
            throw SecurityException("POST_NOTIFICATIONS permission not granted")
        }
        val nm = reactContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            ?: throw IllegalStateException("no notification service")
        val id = argInt(args, "id", (System.currentTimeMillis() % 100000).toInt())
        val title = argString(args, "title", "mLm")
        val body = argString(args, "body", "")
        val channelId = "mlm_device"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (nm.getNotificationChannel(channelId) == null) {
                nm.createNotificationChannel(
                    NotificationChannel(channelId, "mLm 设备消息", NotificationManager.IMPORTANCE_DEFAULT),
                )
            }
        }
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(reactContext, channelId)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(reactContext)
        }
        builder.setSmallIcon(reactContext.applicationInfo.icon)
            .setContentTitle(title)
            .setContentText(body)
            .setAutoCancel(true)
        nm.notify(id, builder.build())
        return wmap("shown" to true, "id" to id)
    }

    // ── 手电筒 ────────────────────────────────────────────────

    private fun torchCameraId(): String {
        val cm = reactContext.getSystemService(Context.CAMERA_SERVICE) as? CameraManager
            ?: throw IllegalStateException("no camera service")
        val ids = cm.cameraIdList
        for (id in ids) {
            val c = cm.getCameraCharacteristics(id)
            if (c.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true) return id
        }
        throw IllegalStateException("no flash available")
    }

    private fun flashStatus(): WritableMap {
        var available = false
        var cameraId: String? = null
        try {
            cameraId = torchCameraId()
            available = true
        } catch (_: Throwable) {
        }
        return wmap("available" to available, "on" to torchOn, "camera_id" to cameraId)
    }

    private fun setTorch(target: Boolean): WritableMap {
        if (!granted(android.Manifest.permission.CAMERA)) {
            // 部分机型/系统版本不需要 CAMERA 也能开关手电，先尝试，真被拒再报错
            try {
                return applyTorch(target)
            } catch (e: SecurityException) {
                throw SecurityException("CAMERA permission not granted")
            }
        }
        return applyTorch(target)
    }

    @Suppress("DEPRECATION")
    private fun applyTorch(target: Boolean): WritableMap {
        val cm = reactContext.getSystemService(Context.CAMERA_SERVICE) as? CameraManager
            ?: throw IllegalStateException("no camera service")
        val id = torchCameraId()
        cm.setTorchMode(id, target)
        torchOn = target
        return wmap("on" to target, "camera_id" to id)
    }

    // ── 定位 ──────────────────────────────────────────────────

    private fun locationGet(args: ReadableMap?, promise: Promise) {
        val fine = granted(android.Manifest.permission.ACCESS_FINE_LOCATION)
        val coarse = granted(android.Manifest.permission.ACCESS_COARSE_LOCATION)
        if (!fine && !coarse) {
            promise.reject("DEVICE_PERMISSION_DENIED", "LOCATION permission not granted")
            return
        }
        val lm = reactContext.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
        if (lm == null) {
            promise.reject("DEVICE_LOCATION_FAILED", "no location service")
            return
        }
        val timeoutMs = argInt(args, "timeout_ms", 8000).coerceIn(1000, 30000)
        val timeout = argString(args, "timeout", "last")
        val providers = lm.getProviders(true)
        var best: Location? = null
        if (timeout != "once") {
            for (p in providers) {
                try {
                    val loc = lm.getLastKnownLocation(p)
                    if (loc != null && (best == null || loc.time > best.time)) best = loc
                } catch (_: SecurityException) {
                } catch (_: Throwable) {
                }
            }
        }
        if (best != null) {
            promise.resolve(locationMap(best))
            return
        }
        val provider = when {
            providers.contains(LocationManager.GPS_PROVIDER) && fine -> LocationManager.GPS_PROVIDER
            providers.contains(LocationManager.NETWORK_PROVIDER) -> LocationManager.NETWORK_PROVIDER
            providers.isNotEmpty() -> providers[0]
            else -> null
        }
        if (provider == null) {
            promise.reject("DEVICE_LOCATION_FAILED", "no enabled location provider")
            return
        }
        val settled = AtomicBoolean(false)
        val listener = object : LocationListener {
            override fun onLocationChanged(location: Location) {
                if (settled.compareAndSet(false, true)) {
                    try {
                        lm.removeUpdates(this)
                    } catch (_: Throwable) {
                    }
                    promise.resolve(locationMap(location))
                }
            }

            @Deprecated("Deprecated in Java")
            override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
            override fun onProviderEnabled(provider: String) {}
            override fun onProviderDisabled(provider: String) {}
        }
        mainHandler.post {
            try {
                @Suppress("DEPRECATION")
                lm.requestSingleUpdate(provider, listener, mainHandler.looper)
                mainHandler.postDelayed({
                    if (settled.compareAndSet(false, true)) {
                        try {
                            lm.removeUpdates(listener)
                        } catch (_: Throwable) {
                        }
                        promise.reject("DEVICE_LOCATION_TIMEOUT", "location timed out")
                    }
                }, timeoutMs.toLong())
            } catch (e: SecurityException) {
                if (settled.compareAndSet(false, true)) {
                    promise.reject("DEVICE_PERMISSION_DENIED", "LOCATION permission not granted")
                }
            } catch (e: Throwable) {
                if (settled.compareAndSet(false, true)) {
                    promise.reject("DEVICE_LOCATION_FAILED", e.message, e)
                }
            }
        }
    }

    private fun locationMap(loc: Location): WritableMap = wmap(
        "latitude" to loc.latitude,
        "longitude" to loc.longitude,
        "altitude" to loc.altitude,
        "accuracy" to loc.accuracy.toDouble(),
        "provider" to loc.provider,
        "time" to loc.time,
        "speed" to loc.speed.toDouble(),
        "bearing" to loc.bearing.toDouble(),
    )

    // ── 传感器 ────────────────────────────────────────────────

    private fun sensorManager(): SensorManager =
        reactContext.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
            ?: throw IllegalStateException("no sensor service")

    private fun sensorList(): WritableMap {
        val sm = sensorManager()
        val arr = Arguments.createArray()
        for (s in sm.getSensorList(Sensor.TYPE_ALL)) {
            arr.pushMap(
                wmap(
                    "name" to s.name,
                    "type" to s.type,
                    "string_type" to s.stringType,
                    "vendor" to s.vendor,
                    "version" to s.version,
                    "max_range" to s.maximumRange.toDouble(),
                    "resolution" to s.resolution.toDouble(),
                    "power" to s.power.toDouble(),
                ),
            )
        }
        return wmap("sensors" to arr)
    }

    private val sensorTypeNames = mapOf(
        "accelerometer" to Sensor.TYPE_ACCELEROMETER,
        "gyroscope" to Sensor.TYPE_GYROSCOPE,
        "magnetometer" to Sensor.TYPE_MAGNETIC_FIELD,
        "light" to Sensor.TYPE_LIGHT,
        "proximity" to Sensor.TYPE_PROXIMITY,
        "pressure" to Sensor.TYPE_PRESSURE,
        "gravity" to Sensor.TYPE_GRAVITY,
        "linear_acceleration" to Sensor.TYPE_LINEAR_ACCELERATION,
        "rotation_vector" to Sensor.TYPE_ROTATION_VECTOR,
        "step_counter" to Sensor.TYPE_STEP_COUNTER,
        "step_detector" to Sensor.TYPE_STEP_DETECTOR,
        "heart_rate" to Sensor.TYPE_HEART_RATE,
        "ambient_temperature" to Sensor.TYPE_AMBIENT_TEMPERATURE,
        "relative_humidity" to Sensor.TYPE_RELATIVE_HUMIDITY,
        "game_rotation_vector" to Sensor.TYPE_GAME_ROTATION_VECTOR,
        "significant_motion" to Sensor.TYPE_SIGNIFICANT_MOTION,
    )

    private fun findSensor(args: ReadableMap?): Sensor? {
        val sm = sensorManager()
        val all = sm.getSensorList(Sensor.TYPE_ALL)
        if (args != null && args.hasKey("type") && args.getType("type") == ReadableType.Number) {
            val t = args.getInt("type")
            return all.firstOrNull { it.type == t }
        }
        val query = argString(args, "sensor", argString(args, "name", "")).trim().lowercase()
        if (query.isEmpty()) return all.firstOrNull { it.type == Sensor.TYPE_ACCELEROMETER }
        val type = sensorTypeNames[query.replace('-', '_').replace(' ', '_')]
        if (type != null) {
            all.firstOrNull { it.type == type }?.let { return it }
        }
        query.toIntOrNull()?.let { t -> all.firstOrNull { it.type == t }?.let { return it } }
        return all.firstOrNull {
            it.name.lowercase().contains(query) || it.stringType.lowercase().contains(query)
        }
    }

    private fun sensorRead(args: ReadableMap?, promise: Promise) {
        val sensor = findSensor(args)
        if (sensor == null) {
            promise.reject("DEVICE_SENSOR_NOT_FOUND", "sensor not found")
            return
        }
        val timeoutMs = argInt(args, "timeout_ms", 5000).coerceIn(500, 15000)
        val sm = sensorManager()
        val settled = AtomicBoolean(false)
        val listener = object : SensorEventListener {
            override fun onSensorChanged(event: SensorEvent) {
                if (settled.compareAndSet(false, true)) {
                    try {
                        sm.unregisterListener(this)
                    } catch (_: Throwable) {
                    }
                    val values = Arguments.createArray()
                    for (v in event.values) values.pushDouble(v.toDouble())
                    promise.resolve(
                        wmap(
                            "sensor" to event.sensor.name,
                            "type" to event.sensor.type,
                            "string_type" to event.sensor.stringType,
                            "timestamp" to event.timestamp,
                            "accuracy" to event.accuracy,
                            "values" to values,
                        ),
                    )
                }
            }

            override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
        }
        mainHandler.post {
            try {
                val ok = sm.registerListener(listener, sensor, SensorManager.SENSOR_DELAY_NORMAL, mainHandler)
                if (!ok) {
                    if (settled.compareAndSet(false, true)) {
                        promise.reject("DEVICE_SENSOR_FAILED", "cannot register sensor")
                    }
                    return@post
                }
                mainHandler.postDelayed({
                    if (settled.compareAndSet(false, true)) {
                        try {
                            sm.unregisterListener(listener)
                        } catch (_: Throwable) {
                        }
                        promise.reject("DEVICE_SENSOR_TIMEOUT", "sensor timed out")
                    }
                }, timeoutMs.toLong())
            } catch (e: SecurityException) {
                if (settled.compareAndSet(false, true)) {
                    promise.reject("DEVICE_PERMISSION_DENIED", "BODY_SENSORS permission not granted")
                }
            } catch (e: Throwable) {
                if (settled.compareAndSet(false, true)) {
                    promise.reject("DEVICE_SENSOR_FAILED", e.message, e)
                }
            }
        }
    }

    // ── 相机 ──────────────────────────────────────────────────

    private fun cameraList(): WritableMap {
        val cm = reactContext.getSystemService(Context.CAMERA_SERVICE) as? CameraManager
            ?: throw IllegalStateException("no camera service")
        val arr = Arguments.createArray()
        for (id in cm.cameraIdList) {
            val c = cm.getCameraCharacteristics(id)
            val facing = when (c.get(CameraCharacteristics.LENS_FACING)) {
                CameraCharacteristics.LENS_FACING_FRONT -> "front"
                CameraCharacteristics.LENS_FACING_BACK -> "back"
                CameraCharacteristics.LENS_FACING_EXTERNAL -> "external"
                else -> "unknown"
            }
            arr.pushMap(
                wmap(
                    "id" to id,
                    "facing" to facing,
                    "flash" to (c.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true),
                ),
            )
        }
        return wmap("cameras" to arr)
    }

    private fun cameraSnap(args: ReadableMap?, promise: Promise) {
        if (!granted(android.Manifest.permission.CAMERA)) {
            promise.reject("DEVICE_PERMISSION_DENIED", "CAMERA permission not granted")
            return
        }
        val cm = reactContext.getSystemService(Context.CAMERA_SERVICE) as? CameraManager
        if (cm == null) {
            promise.reject("DEVICE_CAMERA_FAILED", "no camera service")
            return
        }
        val cameraId = argString(args, "camera_id", argString(args, "id", "0")).ifEmpty { "0" }
        val quality = argInt(args, "quality", 90).coerceIn(30, 100)
        val guestPath = argString(args, "path", "")
            .ifEmpty { "/root/.mlm/camera-${System.currentTimeMillis()}.jpg" }
        val output = if (guestPath.startsWith("/")) paths.guest(guestPath) else paths.guest("/root/.mlm/$guestPath")
        output.parentFile?.mkdirs()

        val settled = AtomicBoolean(false)
        val thread = HandlerThread("mlm-camera")
        thread.start()
        val handler = Handler(thread.looper)
        var device: CameraDevice? = null
        var session: CameraCaptureSession? = null
        var reader: ImageReader? = null

        fun finish(error: Throwable? = null) {
            if (!settled.compareAndSet(false, true)) return
            try {
                session?.close()
            } catch (_: Throwable) {
            }
            try {
                device?.close()
            } catch (_: Throwable) {
            }
            try {
                reader?.close()
            } catch (_: Throwable) {
            }
            thread.quitSafely()
            if (error != null) {
                promise.reject("DEVICE_CAMERA_FAILED", error.message ?: "camera failed", error)
            } else {
                promise.resolve(
                    wmap(
                        "path" to guestPath,
                        "bytes" to output.length(),
                        "camera_id" to cameraId,
                    ),
                )
            }
        }

        handler.postDelayed({ finish(IllegalStateException("camera timed out")) }, 12_000)

        try {
            val characteristics = cm.getCameraCharacteristics(cameraId)
            val map = characteristics.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
            val sizes = map?.getOutputSizes(ImageFormat.JPEG) ?: emptyArray()
            // 选一个接近 1920 像素的尺寸，太大在手机上慢且占内存
            val size = sizes.filter { it.width <= 1920 && it.height <= 1920 }
                .maxByOrNull { it.width * it.height }
                ?: sizes.minByOrNull { it.width * it.height }
                ?: android.util.Size(1280, 960)
            reader = ImageReader.newInstance(size.width, size.height, ImageFormat.JPEG, 2)
            reader?.setOnImageAvailableListener({ r ->
                try {
                    val image = r.acquireLatestImage() ?: return@setOnImageAvailableListener
                    try {
                        val buffer = image.planes[0].buffer
                        val bytes = ByteArray(buffer.remaining())
                        buffer.get(bytes)
                        output.writeBytes(bytes)
                    } finally {
                        image.close()
                    }
                    finish()
                } catch (e: Throwable) {
                    finish(e)
                }
            }, handler)

            @Suppress("DEPRECATION")
            cm.openCamera(
                cameraId,
                object : CameraDevice.StateCallback() {
                    override fun onOpened(camera: CameraDevice) {
                        device = camera
                        try {
                            @Suppress("DEPRECATION")
                            camera.createCaptureSession(
                                listOf(reader!!.surface),
                                object : CameraCaptureSession.StateCallback() {
                                    override fun onConfigured(s: CameraCaptureSession) {
                                        session = s
                                        try {
                                            val request = camera.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE)
                                            request.addTarget(reader!!.surface)
                                            request.set(CaptureRequest.CONTROL_MODE, CaptureRequest.CONTROL_MODE_AUTO)
                                            request.set(CaptureRequest.JPEG_QUALITY, quality.toByte())
                                            try {
                                                request.set(
                                                    CaptureRequest.CONTROL_AF_MODE,
                                                    CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE,
                                                )
                                            } catch (_: Throwable) {
                                            }
                                            @Suppress("DEPRECATION")
                                            s.capture(request.build(), null, handler)
                                        } catch (e: Throwable) {
                                            finish(e)
                                        }
                                    }

                                    override fun onConfigureFailed(s: CameraCaptureSession) {
                                        finish(IllegalStateException("capture session failed"))
                                    }
                                },
                                handler,
                            )
                        } catch (e: Throwable) {
                            finish(e)
                        }
                    }

                    override fun onDisconnected(camera: CameraDevice) {
                        finish(IllegalStateException("camera disconnected"))
                    }

                    override fun onError(camera: CameraDevice, error: Int) {
                        finish(IllegalStateException("camera error $error"))
                    }
                },
                handler,
            )
        } catch (e: SecurityException) {
            finish(SecurityException("CAMERA permission not granted"))
        } catch (e: Throwable) {
            finish(e)
        }
    }
}

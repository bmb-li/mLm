package com.mlmrn.vm

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import com.mlmrn.MainActivity

/**
 * Keeps the app process (React Native runtime + the proot child tree) alive
 * while the sandbox is doing work.
 *
 * Without this, Android is free to kill a backgrounded app and the agent stops
 * mid-task. One foreground service covers both the inference server and the VM
 * because they live in the same process.
 */
class VmForegroundService : Service() {

    companion object {
        private const val CHANNEL_ID = "mlm_vm"
        private const val NOTIFICATION_ID = 4210
        private const val WAKE_LOCK_TAG = "mlm:vm"

        fun start(context: Context, text: String = "Sandbox is running") {
            val intent = Intent(context, VmForegroundService::class.java).apply {
                putExtra("text", text)
            }
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (_: Throwable) {
                // Foreground start is not always allowed (Android 12+ background
                // restrictions); the caller reports the failure through the bridge.
            }
        }

        fun stop(context: Context) {
            try {
                context.stopService(Intent(context, VmForegroundService::class.java))
            } catch (_: Throwable) {
            }
        }

        fun update(context: Context, text: String) {
            start(context, text)
        }
    }

    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val text = intent?.getStringExtra("text") ?: "Sandbox is running"
        try {
            startForeground(NOTIFICATION_ID, buildNotification(text))
        } catch (_: Throwable) {
            // Missing permission or a disallowed start; stop rather than crash.
            stopSelf()
            return START_NOT_STICKY
        }
        acquireWakeLock()
        return START_STICKY
    }

    override fun onDestroy() {
        releaseWakeLock()
        super.onDestroy()
    }

    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        val power = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_LOCK_TAG).apply {
            setReferenceCounted(false)
            acquire()
        }
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Throwable) {
        }
        wakeLock = null
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "Embedded sandbox", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Keeps the Linux sandbox and local inference server running"
                setShowBadge(false)
            },
        )
    }

    private fun buildNotification(text: String): Notification {
        val openApp = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pending = PendingIntent.getActivity(
            this,
            0,
            openApp,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("mLm sandbox")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(pending)
            .build()
    }
}
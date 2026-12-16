package expo.modules.recordingforeground

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat

class RecordingForegroundService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null
  private var focusRequest: AudioFocusRequest? = null
  private var acceptFocusLoss = true
  private var acceptFocusLossAt = 0L
  private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
    if (acceptFocusLoss && SystemClock.uptimeMillis() >= acceptFocusLossAt) {
      when (change) {
        AudioManager.AUDIOFOCUS_LOSS -> RecordingForegroundBridge.emitInterrupted("loss")
        AudioManager.AUDIOFOCUS_LOSS_TRANSIENT ->
          RecordingForegroundBridge.emitInterrupted("loss_transient")
      }
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val notification = buildNotification()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      startForeground(
        NOTIFICATION_ID,
        notification,
        ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE,
      )
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
    acceptFocusLoss = true
    acceptFocusLossAt = SystemClock.uptimeMillis() + 1500L
    acquireWakeLock()
    requestFocus()
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    acceptFocusLoss = false
    abandonFocus()
    releaseWakeLock()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      stopForeground(STOP_FOREGROUND_REMOVE)
    } else {
      @Suppress("DEPRECATION")
      stopForeground(true)
    }
    super.onDestroy()
  }

  private fun buildNotification(): Notification {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val manager = getSystemService(NotificationManager::class.java)
      val channel = NotificationChannel(CHANNEL_ID, "Recording", NotificationManager.IMPORTANCE_LOW)
      channel.setSound(null, null)
      channel.lockscreenVisibility = Notification.VISIBILITY_PUBLIC
      manager.createNotificationChannel(channel)
    }
    val launch = packageManager.getLaunchIntentForPackage(packageName)
    val pending = PendingIntent.getActivity(
      this,
      0,
      launch,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setContentTitle("Recording a quote")
      .setContentText("Vela is recording your memo")
      .setSmallIcon(android.R.drawable.ic_btn_speak_now)
      .setOngoing(true)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setContentIntent(pending)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .build()
  }

  private fun acquireWakeLock() {
    if (wakeLock?.isHeld == true) return
    val manager = getSystemService(Context.POWER_SERVICE) as PowerManager
    val lock = manager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "vela:recording")
    lock.setReferenceCounted(false)
    lock.acquire(MAX_HOLD_MS)
    wakeLock = lock
  }

  private fun releaseWakeLock() {
    val lock = wakeLock
    wakeLock = null
    if (lock?.isHeld == true) lock.release()
  }

  private fun requestFocus() {
    val manager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val attributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
      val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
        .setAudioAttributes(attributes)
        .setOnAudioFocusChangeListener(focusListener)
        .setAcceptsDelayedFocusGain(false)
        .build()
      focusRequest = request
      manager.requestAudioFocus(request)
    } else {
      @Suppress("DEPRECATION")
      manager.requestAudioFocus(
        focusListener,
        AudioManager.STREAM_MUSIC,
        AudioManager.AUDIOFOCUS_GAIN,
      )
    }
  }

  private fun abandonFocus() {
    val manager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
    val request = focusRequest
    focusRequest = null
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && request != null) {
      manager.abandonAudioFocusRequest(request)
    } else {
      @Suppress("DEPRECATION")
      manager.abandonAudioFocus(focusListener)
    }
  }

  companion object {
    private const val CHANNEL_ID = "vela-recording"
    private const val NOTIFICATION_ID = 4108
    private const val MAX_HOLD_MS = 4L * 60L * 60L * 1000L

    fun start(context: Context) {
      val intent = Intent(context, RecordingForegroundService::class.java)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        context.startForegroundService(intent)
      } else {
        context.startService(intent)
      }
    }

    fun stop(context: Context) {
      context.stopService(Intent(context, RecordingForegroundService::class.java))
    }
  }
}

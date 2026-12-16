package expo.modules.recordingforeground

import android.content.Context
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class RecordingForegroundModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("RecordingForeground")
    Events("onInterrupted")

    OnCreate {
      RecordingForegroundBridge.module = this@RecordingForegroundModule
    }

    OnDestroy {
      if (RecordingForegroundBridge.module === this@RecordingForegroundModule) {
        RecordingForegroundBridge.module = null
      }
    }

    AsyncFunction("start") {
      val context = appContext.reactContext ?: return@AsyncFunction false
      RecordingForegroundService.start(context)
      true
    }

    AsyncFunction("stop") {
      val context = appContext.reactContext ?: return@AsyncFunction false
      RecordingForegroundService.stop(context)
      true
    }

    AsyncFunction("concat") { inputs: List<String>, output: String ->
      Mpeg4Audio.join(inputs, output)
    }

    AsyncFunction("durationSeconds") { path: String ->
      Mpeg4Audio.durationSeconds(path)
    }
  }

  fun emitInterrupted(focus: String) {
    sendEvent("onInterrupted", mapOf("focus" to focus))
  }
}

object RecordingForegroundBridge {
  @Volatile
  var module: RecordingForegroundModule? = null

  fun emitInterrupted(focus: String) {
    module?.emitInterrupted(focus)
  }
}

fun filePath(uri: String): String {
  val trimmed = uri.trim()
  if (!trimmed.startsWith("file:")) return trimmed
  return android.net.Uri.parse(trimmed).path ?: trimmed.removePrefix("file://")
}

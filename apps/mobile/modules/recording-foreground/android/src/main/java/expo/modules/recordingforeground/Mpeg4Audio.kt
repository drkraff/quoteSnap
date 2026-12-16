package expo.modules.recordingforeground

import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.media.MediaMuxer
import java.io.File
import java.nio.ByteBuffer

object Mpeg4Audio {
  fun durationSeconds(uri: String): Int {
    val retriever = MediaMetadataRetriever()
    try {
      retriever.setDataSource(filePath(uri))
      val ms = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
        ?: return 0
      if (ms <= 0L) return 0
      return (ms / 1000L).toInt()
    } catch (_: RuntimeException) {
      return 0
    } finally {
      retriever.release()
    }
  }

  fun join(inputs: List<String>, output: String) {
    val paths = inputs.map { filePath(it) }.filter { File(it).isFile }
    if (paths.isEmpty()) throw IllegalStateException("no audio")
    val dest = filePath(output)
    File(dest).delete()
    if (paths.size == 1) {
      File(paths[0]).copyTo(File(dest), overwrite = true)
      return
    }
    val muxer = MediaMuxer(dest, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
    var started = false
    try {
      var track = -1
      var timeline = 0L
      var lastPts = -1L
      val buffer = ByteBuffer.allocate(1024 * 256)
      val info = MediaCodec.BufferInfo()
      for (path in paths) {
        val extractor = MediaExtractor()
        try {
          extractor.setDataSource(path)
          val audio = (0 until extractor.trackCount).firstOrNull { index ->
            extractor.getTrackFormat(index).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
          } ?: throw IllegalStateException("no audio track")
          extractor.selectTrack(audio)
          val format = extractor.getTrackFormat(audio)
          if (!started) {
            track = muxer.addTrack(format)
            muxer.start()
            started = true
          }
          while (true) {
            buffer.clear()
            info.offset = 0
            info.size = extractor.readSampleData(buffer, 0)
            if (info.size < 0) break
            buffer.position(0)
            buffer.limit(info.size)
            val sample = extractor.sampleTime.coerceAtLeast(0L)
            var pts = sample + timeline
            if (pts <= lastPts) pts = lastPts + 1
            info.presentationTimeUs = pts
            info.flags = extractor.sampleFlags
            muxer.writeSampleData(track, buffer, info)
            lastPts = pts
            extractor.advance()
          }
        } finally {
          extractor.release()
        }
        timeline = lastPts + 20_000L
      }
      if (!started) throw IllegalStateException("empty audio")
      muxer.stop()
    } catch (error: Exception) {
      File(dest).delete()
      throw error
    } finally {
      muxer.release()
    }
  }
}

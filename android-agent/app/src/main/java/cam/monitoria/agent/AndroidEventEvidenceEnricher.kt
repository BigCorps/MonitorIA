package cam.monitoria.agent

import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.Instant
import java.util.Base64
import kotlin.math.min

/**
 * 320x180 is reserved for motion detection. Actual AI evidence is decoded from
 * finalized H.264 MP4 segments, with strictly bounded JPEG size and no upscale.
 * This runs on the existing Agent IO worker and never changes RTMP/RTSP capture.
 */
internal object BoundedEvidenceJpeg {
    data class Encoded(val bytes: ByteArray, val width: Int, val height: Int)
    fun encode(frame: Bitmap, maxWidth: Int, maxBytes: Int): Encoded {
        require(maxWidth in 320..1920 && maxBytes in 16_384..256*1024)
        require(frame.width > 0 && frame.height > 0)
        // Dense fiscal timelines may need 36 KiB per frame. Keep the
        // original high-resolution attempt first; progressively shrink only
        // exceptionally complex frames instead of losing the entire sale.
        val widths = listOf(maxWidth, maxWidth * 3 / 4, 640, 480, 384, 320)
            .map { min(it, frame.width) }.distinct()
        for (w in widths) {
            val h = (frame.height.toLong() * w / frame.width).toInt().coerceAtLeast(1)
            val scaled = if (w == frame.width && h == frame.height) frame
                else Bitmap.createScaledBitmap(frame,w,h,true)
            try {
                for (quality in listOf(82,72,60,50)) {
                    val bytes = ByteArrayOutputStream().use { out ->
                        check(scaled.compress(Bitmap.CompressFormat.JPEG,quality,out))
                        out.toByteArray()
                    }
                    if (bytes.size in 1024..maxBytes) return Encoded(bytes,w,h)
                }
            } finally { if (scaled !== frame) scaled.recycle() }
        }
        error("evidence_jpeg_budget_exceeded")
    }
}

internal class AndroidEventEvidenceEnricher(private val videoRoot: File) {
    private fun still(segments: List<VideoSegment>, at: Long): BoundedEvidenceJpeg.Encoded? {
        val candidate = segments
            .filter { at >= it.startMs-1500 && at <= it.endMs+1500 }
            .minByOrNull { s ->
                when { at < s.startMs -> s.startMs-at
                    at > s.endMs -> at-s.endMs
                    else -> 0L }
            } ?: return null
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(candidate.file.absolutePath)
            val offsetUs = ((at - candidate.startMs).coerceAtLeast(0L) * 1000L)
            val bitmap = retriever.getFrameAtTime(offsetUs,MediaMetadataRetriever.OPTION_CLOSEST)
                ?: return null
            try { BoundedEvidenceJpeg.encode(bitmap,1280,120_000) }
            finally { bitmap.recycle() }
        } catch (_: Exception) { null }
        finally { retriever.release() }
    }

    fun enrich(item: OfflineQueue.Item): ByteArray? {
        if (item.kind != "event" || item.attempt != 0) return null
        val original = JSONObject(String(item.payload,Charsets.UTF_8))
        val frames = original.optJSONArray("frames") ?: return null
        if (frames.length() !in 1..3) return null
        val cameraRoot = File(videoRoot,item.camera)
        if (!cameraRoot.isDirectory) return null
        val segments = VideoSegmentStore(cameraRoot).list()
        if (segments.isEmpty()) return null
        for (i in 0 until frames.length()) {
            val evidence = frames.getJSONObject(i)
            val at = Instant.parse(evidence.getString("capturedAt")).toEpochMilli()
            val jpeg = still(segments,at) ?: return null
            evidence.put("imageBase64",Base64.getEncoder().encodeToString(jpeg.bytes))
                .put("byteSize",jpeg.bytes.size).put("width",jpeg.width).put("height",jpeg.height)
        }
        val enhanced = original.toString().toByteArray(Charsets.UTF_8)
        return enhanced.takeIf { it.size <= 600_000 && it.size > item.payload.size }
    }
}

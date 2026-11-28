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
        // On an SK210 the old nested loop could JPEG-encode the same
        // 640-960px bitmap 16-24 times per sale sample. Use a deterministic
        // bounded search of 5-8 attempts, keeping the original best-quality
        // 960/1280px attempts for the three gallery/event stills.
        //
        // Tracking stills are 640px rather than the 320px legacy capture;
        // their smaller 36 KiB cap is met with a short quality/size ladder.
        val target=min(maxWidth,frame.width)
        val choices=if(maxBytes<=40*1024) listOf(
            target to 82, target to 65,
            min(target,480) to 68,
            min(target,384) to 60,
            min(target,320) to 50
        ) else listOf(
            target to 82, target to 72, target to 60,
            min(target,target*3/4) to 72,
            min(target,640) to 67,
            min(target,480) to 60,
            min(target,384) to 55,
            min(target,320) to 50
        )
        var current:Bitmap?=null
        var currentWidth=-1
        try {
            for ((w,quality) in choices.distinct()) {
                if(w!=currentWidth) {
                    if(current!=null && current!==frame)current.recycle()
                    val h=(frame.height.toLong()*w/frame.width).toInt().coerceAtLeast(1)
                    current=if(w==frame.width && h==frame.height)frame
                        else Bitmap.createScaledBitmap(frame,w,h,true)
                    currentWidth=w
                }
                val scaled=current?:error("jpeg_scale_unavailable")
                val bytes=ByteArrayOutputStream().use { out->
                    check(scaled.compress(Bitmap.CompressFormat.JPEG,quality,out))
                    out.toByteArray()
                }
                if(bytes.size in 1024..maxBytes)
                    return Encoded(bytes,w,scaled.height)
            }
        } finally {
            if(current!=null && current!==frame)current.recycle()
        }
        error("evidence_jpeg_budget_exceeded")
    }
}

internal class AndroidEventEvidenceEnricher(private val videoRoot: File) {
    private fun still(segments: List<VideoSegment>, at: Long,
                      keepWorking:()->Boolean): BoundedEvidenceJpeg.Encoded? {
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
            if(!keepWorking())return null
            val bitmap = retriever.getFrameAtTime(offsetUs,MediaMetadataRetriever.OPTION_CLOSEST)
                ?: return null
            try { if(keepWorking())BoundedEvidenceJpeg.encode(bitmap,1280,120_000) else null }
            finally { bitmap.recycle() }
        } catch (_: Exception) { null }
        finally { retriever.release() }
    }

    fun enrich(item: OfflineQueue.Item,keepWorking:()->Boolean={true}): ByteArray? {
        if (item.kind != "event" || item.attempt != 0 || !keepWorking()) return null
        val original = JSONObject(String(item.payload,Charsets.UTF_8))
        val frames = original.optJSONArray("frames") ?: return null
        if (frames.length() !in 1..3) return null
        val cameraRoot = File(videoRoot,item.camera)
        if (!cameraRoot.isDirectory) return null
        val segments = VideoSegmentStore(cameraRoot).list()
        if (segments.isEmpty()) return null
        for (i in 0 until frames.length()) {
            if(!keepWorking())return null
            val evidence = frames.getJSONObject(i)
            val at = Instant.parse(evidence.getString("capturedAt")).toEpochMilli()
            val jpeg = still(segments,at,keepWorking) ?: return null
            evidence.put("imageBase64",Base64.getEncoder().encodeToString(jpeg.bytes))
                .put("byteSize",jpeg.bytes.size).put("width",jpeg.width).put("height",jpeg.height)
        }
        val enhanced = original.toString().toByteArray(Charsets.UTF_8)
        return enhanced.takeIf { it.size <= 600_000 && it.size > item.payload.size }
    }
}

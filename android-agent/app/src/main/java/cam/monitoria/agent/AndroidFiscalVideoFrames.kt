package cam.monitoria.agent

import android.media.MediaMetadataRetriever
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.Instant
import java.util.Base64
import java.util.UUID

/**
 * Visual evidence is sampled from the actual recorded MP4 for the exact
 * server-issued fiscal sale part. This is NOT the SurfaceTexture 4fps path.
 * Timing is explicitly unverified, and never claims a full purchase or
 * certified item count. The server validates claim + camera + terminal + zone.
 */
internal object AndroidFiscalVideoFrames {
    fun build(clip:File, job:JSONObject, supervisedThermal:()->Boolean={false},
              keepWorking:()->Boolean={true}):JSONObject {
        require(clip.isFile && clip.length()>=10_000)
        val start=Instant.parse(job.getString("clipStartsAt")).toEpochMilli()
        val end=Instant.parse(job.getString("clipEndsAt")).toEpochMilli()
        val requested=end-start
        require(start>0 && requested in 1..180_000L)
        val camera=job.getString("cameraId")
        val branch=job.getString("branchCode")
        val terminal=job.getString("terminalId").uppercase(java.util.Locale.ROOT)
        val zone=job.getString("zoneId")
        val id=job.getString("requestId")
        val claim=job.getString("claimToken")
        require(listOf(camera,zone,id,claim).all{it.matches(Regex("[a-fA-F0-9-]{36}"))})
        check(keepWorking()){"fiscal_image_generation_suspended"}
        val retriever=MediaMetadataRetriever()
        try {
            retriever.setDataSource(clip.absolutePath)
            val duration=retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
                ?: error("video_visual_duration_unknown")
            require(duration>0 && duration>=requested*94/100){"video_visual_incomplete"}
            // Mirror the Linux fiscal timeline (~1.5s, at most 64 frames).
            // The existing backend still selects only 16 for ONE AI request.
            // Motion detection and source H264 recording are left unchanged.
            val count=AndroidFiscalSamplingPolicy.frameCount(requested)
            require(AndroidFiscalSamplingPolicy.totalBytesCap(count)<=2500*1024)
            val videoWidth=retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull()
                ?: error("video_visual_width_unknown")
            val videoHeight=retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull()
                ?: error("video_visual_height_unknown")
            require(videoWidth in 32..3840 && videoHeight in 32..2160)
            val rows=JSONArray()
            val images=JSONArray()
            var previous=-1L
            var gap=1L
            var total=0
            for (i in 0 until count) {
                // A thermal-critical / manual-stop transition interrupts
                // optional visual extraction, never the durable MP4 or outbox.
                check(keepWorking()){"fiscal_image_generation_suspended"}
                val targetMs=((i+1L)*duration/(count+1L)).coerceIn(1L,duration)
                val width=AndroidFiscalSamplingPolicy.maxWidth(i,count)
                val maxBytes=AndroidFiscalSamplingPolicy.maxBytes(i,count)
                // Android 13's scaled decoder avoids creating 64 full HD
                // bitmaps and keeps the SK210's memory footprint bounded.
                val decodeWidth=minOf(videoWidth,width)
                val decodeHeight=(videoHeight.toLong()*decodeWidth/videoWidth).toInt().coerceAtLeast(2)
                val scaled=runCatching {
                    retriever.getScaledFrameAtTime(targetMs*1000L,
                        MediaMetadataRetriever.OPTION_CLOSEST,decodeWidth,decodeHeight)
                }.getOrNull()
                val frame=scaled ?: run {
                    check(keepWorking()){"fiscal_image_generation_suspended"}
                    check(!supervisedThermal()){"fiscal_scaled_frame_unavailable"}
                    retriever.getFrameAtTime(targetMs*1000L,MediaMetadataRetriever.OPTION_CLOSEST)
                } ?:error("video_visual_frame_missing")
                val bytes=try {
                    check(keepWorking()){"fiscal_image_generation_suspended"}
                    BoundedEvidenceJpeg.encode(frame,width,maxBytes).bytes
                } finally {frame.recycle()}
                require(bytes.size in 1024..maxBytes){"video_visual_image_invalid"}
                total+=bytes.size
                require(total<=AndroidFiscalSamplingPolicy.REQUEST_BUDGET_BYTES){"video_visual_payload_exceeded"}
                // Offset is a sampling request, not a verified source frame PTS.
                val offset=AndroidFiscalSamplingPolicy.offsetMs(i,count,requested)
                require(offset>previous && offset<=requested)
                gap=maxOf(gap,offset-previous)
                previous=offset
                val evidenceId=UUID.randomUUID().toString()
                rows.put(JSONObject().put("evidenceId",evidenceId).put("sequence",i).put("offsetMs",offset))
                images.put(JSONObject().put("evidenceId",evidenceId)
                    .put("imageBase64",Base64.getEncoder().encodeToString(bytes)).put("byteSize",bytes.size))
                // During THERMAL_STATUS_SEVERE, spread 64 decode/JPEG operations
                // across the five-minute lease. Keep the same 64 timestamps,
                // image sizes, quality budget and single AI request.
                if(supervisedThermal() && i+1<count)Thread.sleep(100L)
            }
            gap=maxOf(gap,requested-previous)
            val sequence=JSONObject()
                .put("version",1)
                .put("organizationId",job.getString("organizationId"))
                .put("cameraId",camera)
                .put("sessionId",id)
                .put("zoneId",zone)
                .put("branchId",branch)
                .put("terminalId",terminal)
                .put("startedAt",Instant.ofEpochMilli(start).toString())
                .put("endedAt",Instant.ofEpochMilli(end).toString())
                .put("clock",JSONObject().put("status","unverified").put("offsetSeconds",0)
                    .put("uncertaintyMs",JSONObject.NULL))
                .put("coverage",JSONObject().put("sessionComplete",false).put("maximumGapMs",gap))
                .put("frames",rows)
            return JSONObject().put("sequence",sequence).put("images",images)
                .put("androidFiscalVideo",JSONObject()
                    .put("source","recorded_mp4")
                    .put("timingVerified",false)
                    .put("requestId",id)
                    .put("claimToken",claim))
        } finally {retriever.release()}
    }
}

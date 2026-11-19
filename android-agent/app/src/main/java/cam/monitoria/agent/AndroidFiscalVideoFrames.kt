package cam.monitoria.agent

import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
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
    fun build(clip:File, job:JSONObject):JSONObject {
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
        val retriever=MediaMetadataRetriever()
        try {
            retriever.setDataSource(clip.absolutePath)
            val duration=retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
                ?: error("video_visual_duration_unknown")
            require(duration>0 && duration>=requested*94/100){"video_visual_incomplete"}
            // Use actual decoded frames; do not upsample 1fps JPEG snapshots.
            // Avoid an extra expensive decoder running at 4fps on the PDV.
            val count=(requested/5000L).toInt().coerceIn(4,24)
            val rows=JSONArray()
            val images=JSONArray()
            var previous=-1L
            var gap=1L
            var total=0
            for (i in 0 until count) {
                val targetMs=((i+1L)*duration/(count+1L)).coerceIn(1L,duration)
                val frame=retriever.getFrameAtTime(targetMs*1000L,MediaMetadataRetriever.OPTION_CLOSEST)
                    ?:error("video_visual_frame_missing")
                val bytes=try {
                    val scaled=Bitmap.createScaledBitmap(frame,320,180,true)
                    try {
                        ByteArrayOutputStream().use {out->
                            check(scaled.compress(Bitmap.CompressFormat.JPEG,70,out))
                            out.toByteArray()
                        }
                    } finally {if(scaled!==frame)scaled.recycle()}
                } finally {frame.recycle()}
                require(bytes.size in 1024..(256*1024)){"video_visual_image_invalid"}
                total+=bytes.size
                require(total<=2500*1024){"video_visual_payload_exceeded"}
                // Offset is a sampling request, not a verified source frame PTS.
                val offset=((i+1L)*requested/(count+1L))
                require(offset>previous && offset<=requested)
                gap=maxOf(gap,offset-previous)
                previous=offset
                val evidenceId=UUID.randomUUID().toString()
                rows.put(JSONObject().put("evidenceId",evidenceId).put("sequence",i).put("offsetMs",offset))
                images.put(JSONObject().put("evidenceId",evidenceId)
                    .put("imageBase64",Base64.getEncoder().encodeToString(bytes)).put("byteSize",bytes.size))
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

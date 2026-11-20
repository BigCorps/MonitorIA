package cam.monitoria.agent

import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.time.Instant
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.min

/**
 * Mirrors the already deployed fiscal-sale MP4 protocol. Every job originates
 * from the backend; no client-side sale/window/terminal is invented.
 *
 * A clip is deleted ONLY after durable server completion; an uncertain upload
 * keeps its immutable local output so the next lease can retry safely.
 */
internal class PdvSaleVideoWorker(private val root:File) {
    private val uuid=Regex("[a-fA-F0-9-]{36}")
    init {require(root.isDirectory || root.mkdirs()){"video_jobs_directory_unavailable"}}

    fun once(client:AgentTransport, sources:Map<String,CameraStream>,
             supervisedThermal:Boolean=false,
             keepWorking:()->Boolean={true}):String {
        val payload=client.request("/api/agent/pdv/sale-clips/pending")
        require(payload.optBoolean("ok")){"video_jobs_unavailable"}
        val job=payload.optJSONObject("request")?:return "idle"
        val requestId=job.getString("requestId")
        val token=job.getString("claimToken")
        val cameraId=job.getString("cameraId")
        require(uuid.matches(requestId)&&uuid.matches(token)&&uuid.matches(cameraId))
        val start=Instant.parse(job.getString("clipStartsAt")).toEpochMilli()
        val end=Instant.parse(job.getString("clipEndsAt")).toEpochMilli()
        require(start>0 && end>start && end-start<=180_000)
        val source=sources[cameraId] ?: return reportFailure(client,requestId,token,"video_camera_inactive")
        val work=File(root,requestId)
        check(work.isDirectory || work.mkdirs())
        val mp4=File(work,"clip.mp4")
        val preview=File(work,"preview.jpg")
        try {
            if(!mp4.isFile)source.buildSaleMp4(start,end,requestId,work)
            val retriever=MediaMetadataRetriever()
            val actual=try {
                retriever.setDataSource(mp4.absolutePath)
                val durationMs=retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
                    ?: error("video_duration_unknown")
                if(!preview.isFile || preview.length()<1024) {
                    val frameAt=min(500_000L,durationMs*500L)
                    // Preview is only 640px. Decode at that size on Android 13;
                    // avoid allocating and scaling a full 1920x1080 frame.
                    val originalW=retriever.extractMetadata(
                        MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull()?:0
                    val originalH=retriever.extractMetadata(
                        MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull()?:0
                    val previewW=if(originalW>0)min(640,originalW) else 640
                    val previewH=if(originalW>0&&originalH>0)
                        (originalH.toLong()*previewW/originalW).toInt().coerceAtLeast(2)
                        else 360
                    val bitmap=runCatching {
                        retriever.getScaledFrameAtTime(frameAt,
                            MediaMetadataRetriever.OPTION_CLOSEST_SYNC,previewW,previewH)
                    }.getOrNull() ?: retriever.getFrameAtTime(
                        frameAt,MediaMetadataRetriever.OPTION_CLOSEST_SYNC
                    ) ?: error("video_preview_unavailable")
                    try {
                        val w=min(640,bitmap.width)
                        val h=(bitmap.height.toLong()*w/bitmap.width).toInt().coerceAtLeast(2)
                        val scaled=if(w==bitmap.width && h==bitmap.height)bitmap
                            else Bitmap.createScaledBitmap(bitmap,w,h,true)
                        try {
                            FileOutputStream(preview).use {out ->
                                check(scaled.compress(Bitmap.CompressFormat.JPEG,80,out))
                                out.fd.sync()
                            }
                        } finally {if(scaled!==bitmap)scaled.recycle()}
                    } finally {bitmap.recycle()}
                }
                durationMs/1000.0
            } finally {retriever.release()}
            val requested=(end-start)/1000.0
            require(mp4.length() in 10000L..(100L*1024*1024) &&
                preview.length() in 1024L..524288L && actual/requested>=0.94 &&
                actual+maxOf(2.0,minOf(5.0,requested*.06))>=requested){"video_incomplete_coverage"}
            val uploaded=client.uploadSigned(job.getString("signedUrl"),mp4,"video/mp4")
            val thumbnail=client.uploadSigned(job.getString("previewSignedUrl"),preview,"image/jpeg")
            // The JPEG sequence comes from this *exact MP4 sale clip*, not from
            // a different camera or arbitrary 4fps checkout window. A 202 +
            // matching session UUID is a durable temporal receipt; otherwise
            // the video is still saved but analysis stays inconclusive.
            val visualSubmitted=runCatching {
                val evidence=AndroidFiscalVideoFrames.build(mp4,job,
                    paceMs=if(supervisedThermal)100L else 0L,
                    keepWorking=keepWorking)
                val ack=client.request("/api/agent/pdv/sequences",evidence)
                ack.optBoolean("ok") && ack.optString("status")=="queued" &&
                    ack.optString("sessionId")==requestId
            }.getOrDefault(false)
            val completion=client.request(
                "/api/agent/pdv/sale-clips/$requestId/complete",
                JSONObject().put("claimToken",token).put("status","ready")
                    .put("byteSize",uploaded.first).put("contentSha256",uploaded.second)
                    .put("previewByteSize",thumbnail.first).put("previewSha256",thumbnail.second)
                    .put("actualDurationSeconds",actual).put("visualSubmitted",visualSubmitted)
                    .put("errorCode",JSONObject.NULL)
            )
            if(!completion.optBoolean("ok") ||
               (completion.optString("status")!="ready" && !completion.optBoolean("duplicate")))
                return "video_completion_unconfirmed"
            // The server confirmed the MP4 and JPEG in Storage. A failed local
            // deletion is not a failed upload; don't send a false failure ACK.
            if(!mp4.delete())return "video_cleanup_pending"
            if(!preview.delete())return "video_cleanup_pending"
            work.delete()
            return "ready"
        } catch(e:SecurityException){throw e}
        catch(_:Exception){
            // Keep the finished MP4 on disk if the HTTP outcome is unknown;
            // the next claimed lease is idempotent and the same request UUID.
            return reportFailure(client,requestId,token,"video_capture_or_upload_failed")
        }
    }

    private fun reportFailure(client:AgentTransport,id:String,token:String,reason:String):String {
        runCatching {
            client.request("/api/agent/pdv/sale-clips/$id/complete",JSONObject()
                .put("claimToken",token).put("status","failed")
                .put("byteSize",0).put("contentSha256",JSONObject.NULL)
                .put("previewByteSize",0).put("previewSha256",JSONObject.NULL)
                .put("actualDurationSeconds",JSONObject.NULL)
                .put("visualSubmitted",false).put("errorCode",reason))
        }
        return "retry"
    }
}

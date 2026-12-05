package cam.monitoria.agent

import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.os.SystemClock
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.time.Instant
import kotlin.math.min

/**
 * Mirrors the already deployed fiscal-sale MP4 protocol. Every job originates
 * from the backend; no client-side sale/window/terminal is invented.
 *
 * A clip is deleted ONLY after durable server completion; an uncertain upload
 * keeps its immutable local output so the next lease can retry safely.
 */
internal class PdvSaleVideoWorker(private val root:File,
                                 private val nowMs:()->Long={SystemClock.elapsedRealtime()}) {
    private val uuid=Regex("[a-fA-F0-9-]{36}")
    init {require(root.isDirectory || root.mkdirs()){"video_jobs_directory_unavailable"}}

    fun once(client:AgentTransport, sources:Map<String,CameraStream>,
             supervisedThermal:()->Boolean={false},
             keepWorking:()->Boolean={true},
             onStage:(String)->Unit={}):String {
        if(!keepWorking())return "paused"
        onStage("sale_poll")
        // Conservative lease anchor: start before HTTP GET because the server
        // creates the claim during this request, not when the body arrives.
        val claimedAt=nowMs()
        val payload=client.request("/api/agent/pdv/sale-clips/pending")
        require(payload.optBoolean("ok")){"video_jobs_unavailable"}
        val job=payload.optJSONObject("request")?:return "idle"
        onStage("sale_claimed")
        val requestId=job.getString("requestId")
        val token=job.getString("claimToken")
        val cameraId=job.getString("cameraId")
        require(uuid.matches(requestId)&&uuid.matches(token)&&uuid.matches(cameraId))
        val start=Instant.parse(job.getString("clipStartsAt")).toEpochMilli()
        val end=Instant.parse(job.getString("clipEndsAt")).toEpochMilli()
        require(start>0 && end>start && end-start<=180_000)
        val work=File(root,requestId)
        check(work.isDirectory || work.mkdirs())
        val mp4=File(work,"clip.mp4")
        val preview=File(work,"preview.jpg")
        var stage="sale_assemble"
        fun checkMandatoryWork(){
            if(!keepWorking())throw VideoWorkPaused()
            check(FiscalMediaWorkPolicy.mandatoryUploadTimeoutMs(claimedAt,nowMs(),false)>0L){
                "video_lease_budget_exhausted"
            }
        }
        try {
            checkMandatoryWork()
            onStage(stage)
            if(!mp4.isFile)(sources[cameraId]?:return "paused")
                .buildSaleMp4(start,end,requestId,work) {
                    checkMandatoryWork()
                    true
                }
            checkMandatoryWork()
            stage="sale_preview"
            onStage(stage)
            val retriever=MediaMetadataRetriever()
            val actual=try {
                retriever.setDataSource(mp4.absolutePath)
                val durationMs=retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
                    ?: error("video_duration_unknown")
                if(!validJpeg(preview)) {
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
                    checkMandatoryWork()
                    val scaledFrame=runCatching {
                        retriever.getScaledFrameAtTime(frameAt,
                            MediaMetadataRetriever.OPTION_CLOSEST_SYNC,previewW,previewH)
                    }.getOrNull()
                    val bitmap=scaledFrame ?: run {
                        checkMandatoryWork()
                        check(!supervisedThermal()){"video_scaled_preview_unavailable"}
                        retriever.getFrameAtTime(frameAt,MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                    } ?: error("video_preview_unavailable")
                    try {
                        checkMandatoryWork()
                        val w=min(640,bitmap.width)
                        val h=(bitmap.height.toLong()*w/bitmap.width).toInt().coerceAtLeast(2)
                        val scaled=if(w==bitmap.width && h==bitmap.height)bitmap
                            else Bitmap.createScaledBitmap(bitmap,w,h,true)
                        try {
                            val temp=File(work,"preview.jpg.writing")
                            try {
                                FileOutputStream(temp).use {out ->
                                    check(scaled.compress(Bitmap.CompressFormat.JPEG,80,out))
                                    out.fd.sync()
                                }
                                check(validJpeg(temp) && temp.renameTo(preview)){"video_preview_invalid"}
                            } finally {
                                temp.delete()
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
            stage="sale_upload_mp4"
            onStage(stage)
            checkMandatoryWork()
            val uploaded=client.uploadSigned(job.getString("signedUrl"),mp4,"video/mp4",
                FiscalMediaWorkPolicy.mandatoryUploadTimeoutMs(claimedAt,nowMs(),false),keepWorking)
            stage="sale_upload_preview"
            onStage(stage)
            if(!keepWorking())return "paused"
            // Keep the original MP4 and continue the exact fiscal visual
            // sequence even if the separate small JPEG transport fails.
            // Cancellation and authorization still stop the worker.
            val thumbnail=try {
                client.uploadSigned(job.getString("previewSignedUrl"),preview,"image/jpeg",
                    FiscalMediaWorkPolicy.mandatoryUploadTimeoutMs(claimedAt,nowMs(),true).coerceAtMost(22_000L),keepWorking)
            } catch(e:SecurityException){throw e}
              catch(e:VideoWorkPaused){throw e}
              catch(_:Exception){if(!keepWorking())return "paused";null}
            val ackBy=claimedAt+FiscalMediaWorkPolicy.CLAIM_LEASE_MS-FiscalMediaWorkPolicy.ACK_RESERVE_MS
            val ack=FiscalAckDeadline(ackBy-nowMs()) { visualSubmitted->
                client.completeVideo(
                    "/api/agent/pdv/sale-clips/$requestId/complete",
                    JSONObject().put("claimToken",token).put("status","ready")
                        .put("byteSize",uploaded.first).put("contentSha256",uploaded.second)
                        .put("previewByteSize",thumbnail?.first?:0L).put("previewSha256",thumbnail?.second?:JSONObject.NULL)
                        .put("actualDurationSeconds",actual).put("visualSubmitted",visualSubmitted)
                        .put("errorCode",JSONObject.NULL)
                )
            }
            // The JPEG sequence comes from this *exact MP4 sale clip*, not from
            // a different camera or arbitrary 4fps checkout window. A 202 +
            // matching session UUID is a durable temporal receipt; otherwise
            // the video is still saved but analysis stays inconclusive.
            // Preserve the paid sale and its VIDEO first. Complex camera
            // scenes can take a long time to decode 64 high-resolution images.
            // Stop optional visual work before the server's 5-min claim
            // expires. Failure of the AI path must never invalidate an MP4.
            stage="sale_visual"
            onStage(stage)
            val visualStartedAt=nowMs()
            val visualSubmitted=try {
                FiscalMediaWorkPolicy.submitOptionalVisual(
                    claimedAtMs=claimedAt,visualStartMs=visualStartedAt,
                    expectedSessionId=requestId,
                    nowMs=nowMs,
                    keepWorking={keepWorking() && ack.awaitingVisual()},
                    build={stillAllowed ->
                        AndroidFiscalVideoFrames.build(mp4,job,
                            supervisedThermal=supervisedThermal,
                            keepWorking=stillAllowed)
                    },
                    post={evidence,timeoutMs ->
                        // The HTTP time is accounted for BEFORE final MP4 ACK.
                        // If the lease is too old the POST is omitted and the
                        // uploaded MP4 is confirmed with inconclusive analysis.
                        client.submitFiscalVisual(evidence,timeoutMs)
                    })
            } catch(_:Exception){false}
            stage="sale_complete"
            onStage(stage)
            val completion=ack.complete(visualSubmitted)
            if(!completion.optBoolean("ok") ||
               (completion.optString("status")!="ready" && !completion.optBoolean("duplicate")))
                return "video_completion_unconfirmed"
            // The server confirmed the MP4 and JPEG in Storage. A failed local
            // deletion is not a failed upload; don't send a false failure ACK.
            if(!mp4.delete())return "video_cleanup_pending"
            if(!preview.delete())return "video_cleanup_pending"
            work.delete()
            onStage("sale_ready")
            return "ready"
        } catch(e:SecurityException){throw e}
        catch(_:VideoWorkPaused){return "paused"}
        catch(_:Exception){
            if(stage=="sale_complete")return "video_completion_unconfirmed"
            if(!keepWorking())return "paused"
            // Restricted stage codes make problems diagnosable without
            // revealing receipts, video URLs, tokens or customer identities.
            // Keep the finished MP4 for idempotent retry.
            val reason=when(stage){
                "sale_assemble"->"video_assembly_failed"
                "sale_preview"->"video_preview_failed"
                "sale_upload_mp4"->"video_upload_failed"
                "sale_upload_preview"->"video_preview_upload_failed"
                "sale_complete"->"video_completion_failed"
                else->"video_capture_or_upload_failed"
            }
            onStage(reason)
            if(nowMs()-claimedAt>=FiscalMediaWorkPolicy.CLAIM_LEASE_MS-
                FiscalMediaWorkPolicy.ACK_RESERVE_MS)return "retry"
            return reportFailure(client,requestId,token,reason)
        }
    }

    private fun validJpeg(file:File):Boolean {
        if(!file.isFile || file.length() !in 1024L..524288L)return false
        return RandomAccessFile(file,"r").use {input->
            val startsWithJpeg=input.readUnsignedShort()==0xffd8
            input.seek(input.length()-2)
            startsWithJpeg && input.readUnsignedShort()==0xffd9
        }
    }

    private fun reportFailure(client:AgentTransport,id:String,token:String,reason:String):String {
        try {
            client.request("/api/agent/pdv/sale-clips/$id/complete",JSONObject()
                .put("claimToken",token).put("status","failed")
                .put("byteSize",0).put("contentSha256",JSONObject.NULL)
                .put("previewByteSize",0).put("previewSha256",JSONObject.NULL)
                .put("actualDurationSeconds",JSONObject.NULL)
                .put("visualSubmitted",false).put("errorCode",reason))
        } catch(e:SecurityException){throw e}
        catch(_:Exception){/* Claim expiry allows another attempt. */}
        return "retry"
    }
}

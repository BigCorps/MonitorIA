package cam.monitoria.agent

import org.json.JSONObject
import java.io.File
import java.time.Instant
import android.os.SystemClock

/**
 * Regular MonitorIA event videos (not fiscal receipts).
 * Uses the same server-issued clip requests and signed Storage uploads as
 * Windows/Linux. The event JPEGs/AI continue through the existing outbox.
 * No event is manufactured and no local MP4 is removed before a durable ACK.
 */
internal class EventVideoWorker(private val root:File,
                                private val nowMs:()->Long={SystemClock.elapsedRealtime()}) {
    private val uuid=Regex("[a-fA-F0-9-]{36}")
    init { check(root.isDirectory || root.mkdirs()) }

    fun once(client:AgentTransport,sources:Map<String,CameraStream>,
             keepWorking:()->Boolean={true},onStage:(String)->Unit={}):String {
        if(!keepWorking())return "paused"
        onStage("event_poll")
        val response=client.request("/api/agent/v2/clips/pending")
        require(response.optBoolean("ok")){"event_video_poll_failed"}
        val request=response.optJSONObject("request")?:return "idle"
        val id=request.getString("requestId")
        val asset=request.getString("assetId")
        val camera=request.getString("cameraId")
        val claim=request.getString("claimToken")
        require(listOf(id,asset,camera,claim).all {uuid.matches(it)})
        val first=Instant.parse(request.getString("clipStartsAt")).toEpochMilli()
        val last=Instant.parse(request.getString("clipEndsAt")).toEpochMilli()
        require(first>0 && last>first && last-first<=310_000){"event_video_invalid_times"}
        val directory=File(root,id)
        check(directory.isDirectory || directory.mkdirs())
        val clip=File(directory,"clip.mp4")
        val started=nowMs()
        var confirming=false
        try {
            if(!keepWorking())return "paused"
            onStage("event_assemble")
            val info=if(clip.isFile) AndroidMp4Assembler.probe(clip)
                else (sources[camera]?:return "paused")
                    .buildSaleMp4(first,last,id,directory,keepWorking).actualDurationSeconds
            val requested=(last-first)/1000.0
            check(clip.length() in 10000L..(100L*1024*1024))
            check(info/requested>=0.94 && info+maxOf(1.5,minOf(4.0,requested*.06))>=requested)
            if(!keepWorking())return "paused"
            onStage("event_upload")
            val uploaded=client.uploadSigned(request.getString("signedUrl"),clip,"video/mp4",
                FiscalMediaWorkPolicy.MAX_UPLOAD_MS,keepWorking)
            confirming=true
            onStage("event_complete")
            val durationMs=nowMs()-started
            val confirmation=client.completeVideo("/api/agent/clips/$id/complete",
                JSONObject().put("status","ready").put("assetId",asset)
                    .put("claimToken",claim).put("byteSize",uploaded.first)
                    .put("contentSha256",uploaded.second).put("durationSeconds",info)
                    .put("generationMs",durationMs.coerceIn(0L,30L*60_000L))
                    .put("cpuTimeMs",0).put("segmentsUsed",0)
                    .put("transcoded",false).put("errorCode",JSONObject.NULL)
                    .put("errorMessage",JSONObject.NULL))
            if(!confirmation.optBoolean("ok") || confirmation.optBoolean("retryScheduled") ||
                confirmation.optBoolean("integrityRejected") ||
                confirmation.optString("requestId")!=id ||
                confirmation.optString("assetId")!=asset)
                return "unconfirmed"
            // Server verified the Storage upload and committed the clip.
            if(!clip.delete())return "video_cleanup_pending"
            directory.delete()
            onStage("event_ready")
            return "ready"
        } catch(e:SecurityException){throw e}
        catch(_:VideoWorkPaused){return "paused"}
        catch(_:Exception){
            if(confirming)return "unconfirmed"
            if(!keepWorking())return "paused"
            onStage("event_failure")
            return failed(client,id,asset,claim,"event_video_capture_failed")
        }
    }

    private fun failed(client:AgentTransport,id:String,asset:String,claim:String,reason:String):String {
        try {client.request("/api/agent/clips/$id/complete",
            JSONObject().put("status","failed").put("assetId",asset)
                .put("claimToken",claim).put("byteSize",0)
                .put("contentSha256",JSONObject.NULL).put("durationSeconds",JSONObject.NULL)
                .put("generationMs",0).put("cpuTimeMs",0).put("segmentsUsed",0)
               .put("transcoded",false).put("errorCode",reason).put("errorMessage",JSONObject.NULL))}
        catch(e:SecurityException){throw e}
        catch(_:Exception){/* Claim expiry allows another attempt. */}
        return "retry"
    }
}

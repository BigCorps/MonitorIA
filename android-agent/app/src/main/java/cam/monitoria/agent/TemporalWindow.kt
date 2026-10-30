package cam.monitoria.agent

import android.graphics.Bitmap
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.time.Instant
import java.util.Base64
import java.util.UUID

interface CaptureWindow {
    fun sample(bitmap:Bitmap,now:Long)
    fun close(reason:String,now:Long):Boolean
    fun discontinuity(now:Long)
    fun refresh(config:JSONObject) {}
    fun sourceTimestamp(mono:Long,ptsNanos:Long) {}
    fun maySample(mono:Long):Boolean=true
    val intervalMs:Long get()=1000
    val coverageState:String get()="ordinary"
}
/** Bounded 4fps temporal mode is independent from the ordinary 3-image detector.
 * A window is NOT a whole purchase. Neither local wall time nor quiet establishes a timing proof. */
object PdvCapturePolicy {
    const val MAX_FRAMES=48; const val MAX_BYTES=2500*1024; const val MAX_REQUEST=4*1024*1024
    fun valid(config:JSONObject,now:Long,monotonicNow:Long=android.os.SystemClock.elapsedRealtime()):Boolean=runCatching {
        val p=config.getJSONObject("pdvTemporal")
        (p.optJSONArray("zonePolygon")?.length()?:0) in 3..12 && p.getLong("leaseDeadlineMonotonicMs") in (monotonicNow+1)..(monotonicNow+60_000) && p.getInt("version")==1 && p.getString("mode")=="pdv_temporal" && p.getString("cameraId")==config.getString("id") &&
        listOf("organizationId","siteId","cameraId","zoneId").all {p.getString(it).matches(Regex("[a-fA-F0-9-]{36}"))} &&
        config.getString("captureSessionId").matches(Regex("[a-fA-F0-9-]{36}")) && p.getString("scopeRevision").matches(Regex("[a-f0-9]{64}")) &&
        p.getString("branchId").matches(Regex("[1-9][0-9]{0,9}")) && p.getString("terminalId").matches(Regex("[A-Fa-f0-9]{12}")) &&
        Instant.parse(p.getString("expiresAt")).toEpochMilli() in (now+1)..(now+90_000) && p.getInt("retentionHours")==24 && p.getInt("sampleIntervalMs")==250 &&
        p.getInt("maximumFrames")==MAX_FRAMES && p.getInt("maximumImageBytes")==MAX_BYTES && p.getInt("maximumRequestBytes")==MAX_REQUEST
    }.getOrDefault(false)
}
/** Pure byte/monotonic accumulator: testable without camera, GPU, network or AI. */
class TemporalAccumulator(private val config:JSONObject,private val emit:(JSONObject)->Boolean,private val checkpoint:(JSONObject)->Boolean,private val wallNow:()->Long=System::currentTimeMillis,private val reserveStart:(Long)->Boolean={true}) {
    private data class Frame(val id:String,val mono:Long,val wall:Long,val bytes:ByteArray,val pts:Long?,val sha:String)
    private val p=JSONObject(config.getJSONObject("pdvTemporal").toString())
    private val capture=config.getString("captureSessionId")
    private var stream=UUID.randomUUID().toString()
    private val pre=java.util.ArrayDeque<Frame>()
    private val frames=mutableListOf<Frame>()
    @Volatile var coverageState="waiting_motion";private set
    private var nextStartMono=-1L;private var cadenceGap=false;private var clockPaused=false
    private var bytes=0;private var consecutive=0;private var quiet=0;private var lastMono=-1L
    private var lastPts:Long?=null
    private var firstMono=-1L;private var firstWall=0L;private var sequence=UUID.randomUUID().toString()
    private var previousEndMono=-1L
    private var previous:String?=null;private var index=0;private var continuous=false
    @Synchronized fun refresh(next:JSONObject){val n=next.getJSONObject("pdvTemporal");require(n.getString("scopeRevision")==p.getString("scopeRevision"));
        if(n.getLong("leaseDeadlineMonotonicMs")>p.getLong("leaseDeadlineMonotonicMs")){p.put("leaseDeadlineMonotonicMs",n.getLong("leaseDeadlineMonotonicMs"));p.put("expiresAt",n.getString("expiresAt"));if(clockPaused){clockPaused=false;firstMono=-1;pre.clear()}}
    }
    @Synchronized fun maySample(mono:Long)=mono<p.getLong("leaseDeadlineMonotonicMs")&&!clockPaused
    @Synchronized fun add(jpeg:ByteArray,motion:Double,mono:Long,sourcePtsNanos:Long?=null):Boolean {
        val wall=wallNow()
        if(mono>=p.getLong("leaseDeadlineMonotonicMs")){coverageState="lease_expired";close("lease_expired",mono);return false}
        if(clockPaused){coverageState="clock_unverified_paused";return false}
        if(jpeg.size !in 4..(256*1024))return false
        if(lastMono>=0 && mono<=lastMono)return false
        if(firstMono<0){firstMono=mono;firstWall=wall}
        if(kotlin.math.abs(wall-(firstWall+mono-firstMono))>90_000){if(!close("clock_changed",mono))return false;pre.clear();clockPaused=true;continuous=false;coverageState="clock_unverified_paused";return false}
        if(lastMono>=0 && mono-lastMono>500){if(!close("stream_interrupted",lastMono))return false;pre.clear();continuous=false;consecutive=0}
        val pts=sourcePtsNanos?.takeIf {it>0}
        if(pts!=null&&lastPts!=null&&(pts<=lastPts!! || (pts-lastPts!!)/1_000_000>500)){
            if(!close("stream_interrupted",mono))return false
            pre.clear();continuous=false;consecutive=0;stream=UUID.randomUUID().toString();index=0;previous=null
        }
        lastPts=pts
        lastMono=mono
        if(frames.size>=PdvCapturePolicy.MAX_FRAMES || bytes+jpeg.size>PdvCapturePolicy.MAX_BYTES){if(!close("bounded_window",mono))return false}
        val f=Frame(UUID.randomUUID().toString(),mono,firstWall+mono-firstMono,jpeg.copyOf(),pts,Proof.sha(jpeg))
        if(frames.isEmpty()){
            if(mono<nextStartMono){coverageState="cadence_limited";cadenceGap=true;pre.clear();consecutive=0;return true}
            coverageState="waiting_motion"
            pre.addLast(f);while(pre.size>4)pre.removeFirst()
            consecutive=if(motion>=config.optDouble("motionStartThreshold",6.0))consecutive+1 else 0
            if(consecutive<2)return true
            if(!reserveStart(mono)){coverageState="cadence_limited";cadenceGap=true;nextStartMono=mono+1000;pre.clear();consecutive=0;return true}
            frames.addAll(pre);bytes=frames.sumOf {it.bytes.size};pre.clear();quiet=0;nextStartMono=frames.first().mono+12000;coverageState="capturing_partial"
        }else{frames.add(f);bytes+=jpeg.size}
        if(frames.size>=2 && (frames.size%4==0 || frames.size==2) && !checkpoint(payload("recovered_checkpoint")))return false
        quiet=if(motion<config.optDouble("motionContinueThreshold",3.0))quiet+1 else 0
        if(frames.size>=PdvCapturePolicy.MAX_FRAMES || mono-frames.first().mono>=12000)return close("bounded_window",mono)
        if(quiet>=12)return close("quiet",mono)
        return true
    }
    private fun payload(reason:String):JSONObject {
        require(frames.size>=2);val first=frames.first();val last=frames.last()
        val rows=JSONArray();val images=JSONArray();val timings=JSONArray();var gap=1L
        frames.forEachIndexed {i,f->timings.put(JSONObject().put("evidenceId",f.id).put("sha256",f.sha).put("sourcePtsNs",f.pts?.toString()?:JSONObject.NULL));if(i>0)gap=maxOf(gap,f.mono-frames[i-1].mono);rows.put(JSONObject().put("evidenceId",f.id).put("sequence",i).put("offsetMs",f.mono-first.mono));images.put(JSONObject().put("evidenceId",f.id).put("imageBase64",Base64.getEncoder().encodeToString(f.bytes)).put("byteSize",f.bytes.size))}
        val seq=JSONObject().put("version",1).put("organizationId",p.getString("organizationId")).put("cameraId",p.getString("cameraId")).put("sessionId",sequence).put("zoneId",p.getString("zoneId")).put("branchId",p.getString("branchId")).put("terminalId",p.getString("terminalId"))
            .put("startedAt",Instant.ofEpochMilli(first.wall).toString()).put("endedAt",Instant.ofEpochMilli(last.wall).toString()).put("clock",JSONObject().put("status","unverified").put("offsetSeconds",0).put("uncertaintyMs",JSONObject.NULL))
            .put("coverage",JSONObject().put("sessionComplete",false).put("maximumGapMs",gap)).put("frames",rows)
        return JSONObject().put("sequence",seq).put("images",images).put("android",JSONObject().put("captureSessionId",capture).put("sourceTiming",JSONObject().put("status","reported_unverified").put("source","surface_texture").put("frames",timings)).put("streamId",stream).put("scopeRevision",p.getString("scopeRevision")).put("windowIndex",index).put("previousSequenceId",previous?:JSONObject.NULL).put("monotonicStartMs",first.mono).put("monotonicEndMs",last.mono).put("closeReason",reason).put("captureGapReason",if(cadenceGap)"cadence_budget" else JSONObject.NULL).put("continuousFromPrevious",continuous && previousEndMono>=0 && first.mono-previousEndMono in 1..500))
    }
    @Synchronized fun close(reason:String,now:Long):Boolean {
        if(frames.size<2){frames.clear();bytes=0;return true}
        val safe=if(reason in setOf("quiet","bounded_window","stream_interrupted","scope_changed","resource_pause","lease_expired","clock_changed","recovered_checkpoint"))reason else "stream_interrupted"
        val body=payload(safe);if(body.toString().toByteArray().size>PdvCapturePolicy.MAX_REQUEST || !emit(body)){coverageState="backpressure";return false}
        previousEndMono=frames.last().mono;previous=sequence;sequence=UUID.randomUUID().toString();index++;continuous=safe=="bounded_window";cadenceGap=false;frames.clear();bytes=0;quiet=0;consecutive=0;return true
    }
}
class PdvTemporalWindow(private val config:JSONObject,emit:(JSONObject)->Boolean,checkpoint:(JSONObject)->Boolean,reserveStart:(Long)->Boolean={true}):CaptureWindow {
    private val detector=FrameDetector();private val capture=TemporalAccumulator(config,emit,checkpoint,reserveStart=reserveStart)
    @Volatile private var timestamp:Pair<Long,Long>?=null
    override fun sourceTimestamp(mono:Long,ptsNanos:Long){timestamp=mono to ptsNanos}
    private val ignored=BooleanArray(320*180){i->
        val poly=config.getJSONObject("pdvTemporal").getJSONArray("zonePolygon");val x=(i%320)/320.0;val y=(i/320)/180.0
        var inside=false;var j=poly.length()-1
        for(k in 0 until poly.length()){val a=poly.getJSONObject(k);val b=poly.getJSONObject(j);val ax=a.getDouble("x");val ay=a.getDouble("y");val bx=b.getDouble("x");val by=b.getDouble("y");if((ay>y)!=(by>y)&&x<(bx-ax)*(y-ay)/(by-ay)+ax)inside=!inside;j=k};!inside
    }
    override fun maySample(mono:Long)=capture.maySample(mono)
    override val intervalMs=250L
    override val coverageState:String get()=capture.coverageState
    override fun refresh(config:JSONObject)=capture.refresh(config)
    override fun sample(bitmap:Bitmap,now:Long){try{
        if(!capture.maySample(now)){capture.close("lease_expired",now);return}
        val colors=IntArray(320*180);bitmap.getPixels(colors,0,320,0,0,320,180)
        val gray=ByteArray(colors.size){i->val c=colors[i];(((c shr 16 and 255)*77+(c shr 8 and 255)*150+(c and 255)*29) shr 8).toByte()}
        val score=detector.frame(gray,now,ignored)?:0.0
        for(i in colors.indices)if(ignored[i])colors[i]=0xff000000.toInt()
        bitmap.setPixels(colors,0,320,0,0,320,180)
        val jpeg=ByteArrayOutputStream().use {bitmap.compress(Bitmap.CompressFormat.JPEG,70,it);it.toByteArray()}
        capture.add(jpeg,score,now,timestamp?.takeIf {it.first==now}?.second)
    }finally{bitmap.recycle()}}
    override fun close(reason:String,now:Long)=capture.close(reason,now)
    override fun discontinuity(now:Long){capture.close("stream_interrupted",now);detector.reset()}
}

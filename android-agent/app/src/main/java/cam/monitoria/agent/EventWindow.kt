package cam.monitoria.agent

import android.graphics.Bitmap
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.time.Instant
import java.util.Base64
import java.util.UUID

class EventWindow(private val config:JSONObject,private val emit:(JSONObject)->Boolean,private val checkpoint:(JSONObject)->Boolean):CaptureWindow {
    private val detector=FrameDetector()
    @Volatile internal var lastProcessedFrame=0L; private set
    @Volatile internal var processedFrames=0L; private set
    private val wallAnchor=System.currentTimeMillis()
    private val monotonicAnchor=android.os.SystemClock.elapsedRealtime()
    private val session=config.getString("captureSessionId").also {require(it.matches(Regex("[a-fA-F0-9-]{36}")))}
    private var start:JSONObject?=null;private var peak:JSONObject?=null;private var end:JSONObject?=null
    private var peakScore=0.0;private var total=0.0;private var count=0;private var consecutive=0;private var quiet=0
    private var eventId=UUID.randomUUID().toString()
    private var began=0L;private var lastClosed=0L
    private val ignore=BooleanArray(320*180) { index ->
        val x=(index%320)/320.0;val y=(index/320)/180.0
        val polygons=config.optJSONArray("motionIgnorePolygons") ?: JSONArray()
        (0 until polygons.length()).any { inside(x,y,polygons.getJSONArray(it)) } || when(config.optString("motionOverlayMask","auto")) {
            "top-left" -> x<0.4&&y<0.15;"top-right" -> x>0.6&&y<0.15
            "bottom-left" -> x<0.4&&y>0.85;"bottom-right" -> x>0.6&&y>0.85
            "none" -> false;else -> y<0.12||y>0.88
        }
    }
    private fun inside(x:Double,y:Double,poly:JSONArray):Boolean {
        var hit=false;var j=poly.length()-1
        for(i in 0 until poly.length()){val a=poly.getJSONObject(i);val b=poly.getJSONObject(j);val ax=a.getDouble("x");val ay=a.getDouble("y");val bx=b.getDouble("x");val by=b.getDouble("y");if((ay>y)!=(by>y)&&x<(bx-ax)*(y-ay)/(by-ay)+ax)hit=!hit;j=i};return hit
    }
    @Synchronized override fun sample(bitmap:Bitmap,now:Long) {
        try {
            val colors=IntArray(320*180);bitmap.getPixels(colors,0,320,0,0,320,180)
            val gray=ByteArray(colors.size){i-> val c=colors[i];(((c shr 16 and 255)*77+(c shr 8 and 255)*150+(c and 255)*29) shr 8).toByte()}
            val motion=detector.frame(gray,now,ignore)
            lastProcessedFrame=now;processedFrames++
            if(motion==null)return
            val threshold=config.optDouble("motionStartThreshold",6.0).coerceIn(1.0,100.0)
            if(start==null){
                consecutive=if(motion>=threshold)consecutive+1 else 0
                if(consecutive<config.optInt("motionStartConsecutiveFrames",3).coerceIn(1,60)||now-lastClosed<config.optDouble("motionCooldownSeconds",10.0)*1000)return
                began=now;start=frame(bitmap,"start",now);peakScore=motion;peak=frame(bitmap,"peak",now);total=0.0;count=0;quiet=0
            }
            total+=motion;count++;end=frame(bitmap,"end",now)
            if(motion>peakScore){peakScore=motion;peak=frame(bitmap,"peak",now)}
            if(!checkpoint(payload("active_checkpoint",now)))return
            quiet=if(motion<config.optDouble("motionContinueThreshold",3.0))quiet+1 else 0
            if(now-began>=60_000||quiet>=config.optInt("motionEndConsecutiveFrames",6).coerceIn(1,120))close("motion_window_closed",now)
        }finally{bitmap.recycle()}
    }
    private fun frame(bitmap:Bitmap,label:String,now:Long):JSONObject {
        val bytes=ByteArrayOutputStream().use {bitmap.compress(Bitmap.CompressFormat.JPEG,75,it);it.toByteArray()}
        return JSONObject().put("label",label).put("capturedAt",Instant.ofEpochMilli(wallAnchor+now-monotonicAnchor).toString()).put("imageBase64",Base64.getEncoder().encodeToString(bytes)).put("width",320).put("height",180).put("byteSize",bytes.size)
    }
    private fun payload(reason:String,now:Long):JSONObject {
        val first=start ?: error("no_active_window")
        val last=end ?: first
        val frames=JSONArray().put(first);peak?.let {frames.put(it)};if(end!=null)frames.put(end)
        return JSONObject().put("eventId",eventId).put("sessionId",session).put("startedAt",first.getString("capturedAt")).put("endedAt",last.getString("capturedAt"))
            .put("localMetrics",JSONObject().put("peakMotionPercent",peakScore).put("meanMotionPercent",if(count==0)peakScore else total/count).put("durationSeconds",((now-began)/1000.0).coerceIn(0.0,900.0)).put("framesObserved",count.coerceAtLeast(1)).put("closeReason",reason)).put("frames",frames)
    }
    @Synchronized override fun close(reason:String,now:Long):Boolean {
        if(start==null)return true
        if(!emit(payload(reason,now)))return false
        start=null;peak=null;end=null;eventId=UUID.randomUUID().toString();lastClosed=now;consecutive=0;quiet=0;return true
    }
    @Synchronized override fun discontinuity(now:Long){close("stream_interrupted",now);detector.reset();lastProcessedFrame=0L;consecutive=0}
}

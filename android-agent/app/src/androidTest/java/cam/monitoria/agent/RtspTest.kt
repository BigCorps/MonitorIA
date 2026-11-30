package cam.monitoria.agent

import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.runner.RunWith
import org.junit.Test
import org.junit.Assert.*
import android.os.SystemClock
import android.graphics.Bitmap
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

@RunWith(AndroidJUnit4::class)
class RtspTest {
    private val instrumentation=InstrumentationRegistry.getInstrumentation()
    private val context=instrumentation.targetContext
    private fun server()=SyntheticRtspServer(instrumentation.context.assets.open("synthetic.h264").use {it.readBytes()})
    private fun camera(url:String,onFrame:(Bitmap,Long)->Unit):RtspCamera {var camera:RtspCamera?=null;instrumentation.runOnMainSync {camera=RtspCamera(context,url,onFrame,{},hardwareRequired=false)};return camera!!}
    private fun release(camera:RtspCamera){instrumentation.runOnMainSync {camera.release()};assertTrue(camera.awaitRelease(5000))}
    @Test fun actualDecodedFramesProduceSyntheticEventEvidence(){
        server().use {server->val emitted=mutableListOf<JSONObject>();val config=JSONObject().put("captureSessionId","11111111-1111-4111-8111-111111111111").put("motionStartThreshold",1).put("motionStartConsecutiveFrames",1).put("motionCooldownSeconds",0).put("motionOverlayMask","none")
            val detector=EventWindow(config,{synchronized(emitted){emitted.add(it)};true},{true});val samples=CountDownLatch(5)
            val cam=camera(server.url){bitmap,now->detector.sample(bitmap,now);samples.countDown()}
            try {assertTrue("real RTSP samples missing",samples.await(30,TimeUnit.SECONDS));detector.close("synthetic_end",SystemClock.elapsedRealtime());assertTrue(cam.lastFrame>0);assertTrue(emitted.isNotEmpty());assertTrue(emitted.first().getJSONArray("frames").getJSONObject(0).getInt("byteSize")>1000)}finally{release(cam)}
        }
    }
    @Test fun twoCamerasAndFrozenStreamRemainIndependent(){
        server().use {a->server().use {b->val first=CountDownLatch(2);val second=AtomicInteger(0)
            val camA=camera(a.url){bitmap,_->bitmap.recycle();first.countDown()};val camB=camera(b.url){bitmap,_->bitmap.recycle();second.incrementAndGet()}
            try {assertTrue(first.await(30,TimeUnit.SECONDS));a.paused=true;val before=second.get();Thread.sleep(17_000);assertTrue(camA.stalled(SystemClock.elapsedRealtime()));assertFalse(camB.stalled(SystemClock.elapsedRealtime()));assertTrue(second.get()>before+5)}finally{release(camA);release(camB)}
        }}
    }
    @Test fun offscreenFramesContinueWithDisplayOff(){
        server().use {source->val first=CountDownLatch(2);val count=AtomicInteger(0);val camera=camera(source.url){bitmap,_->bitmap.recycle();count.incrementAndGet();first.countDown()}
            try {assertTrue(first.await(30,TimeUnit.SECONDS));val before=count.get();instrumentation.uiAutomation.executeShellCommand("input keyevent 223").close();Thread.sleep(4000);assertTrue(count.get()>before+1);assertFalse(camera.stalled(SystemClock.elapsedRealtime()))}finally{instrumentation.uiAutomation.executeShellCommand("input keyevent 224").close();release(camera)}
        }
    }
    @Test fun disconnectAndReconnectResetTheDetectorReference(){
        val server=server();val first=CountDownLatch(2);val detector=FrameDetector();val cam=camera(server.url){bitmap,time->detector.frame(ByteArray(8),time);bitmap.recycle();first.countDown()}
        try {assertTrue(first.await(30,TimeUnit.SECONDS));server.close();Thread.sleep(16_000);assertTrue(cam.stalled(SystemClock.elapsedRealtime()));detector.reset();assertNull(detector.frame(ByteArray(8){127},SystemClock.elapsedRealtime()))}finally{release(cam);server.close()}
        server().use {replacement->val resumed=CountDownLatch(2);val reconnected=camera(replacement.url){bitmap,_->bitmap.recycle();resumed.countDown()};try{assertTrue(resumed.await(30,TimeUnit.SECONDS))}finally{release(reconnected)}}
    }
    @Test fun actualDecodedPdvBridgePreservesPtsPrivateJpegsAndPartialCoverage(){
        server().use {source->
            val id="11111111-1111-4111-8111-111111111111";val emitted=mutableListOf<JSONObject>();val samples=CountDownLatch(12)
            val pdv=JSONObject().put("version",1).put("mode","pdv_temporal").put("organizationId",id).put("siteId",id).put("cameraId",id).put("zoneId",id).put("branchId","37766").put("terminalId","8CFE728B0857").put("scopeRevision","a".repeat(64)).put("expiresAt",java.time.Instant.now().plusSeconds(60).toString()).put("leaseDeadlineMonotonicMs",SystemClock.elapsedRealtime()+60000).put("sampleIntervalMs",250).put("maximumFrames",48).put("maximumImageBytes",PdvCapturePolicy.MAX_BYTES).put("maximumRequestBytes",PdvCapturePolicy.MAX_REQUEST).put("retentionHours",24).put("zonePolygon",org.json.JSONArray("[{\"x\":0,\"y\":0},{\"x\":0.8,\"y\":0},{\"x\":0.8,\"y\":1},{\"x\":0,\"y\":1}]"))
            val config=JSONObject().put("id",id).put("captureSessionId",id).put("pdvTemporal",pdv).put("motionStartThreshold",1).put("motionContinueThreshold",0)
            val detector=PdvTemporalWindow(config,{synchronized(emitted){emitted.add(it)};true},{true})
            var cam:RtspCamera?=null
            instrumentation.runOnMainSync {cam=RtspCamera(context,source.url,{bitmap,mono->detector.sample(bitmap,mono);samples.countDown()},{},hardwareRequired=false,sampleIntervalMs=250,onSampleTimestamp={mono,pts->detector.sourceTimestamp(mono,pts)},shouldSample={detector.maySample(it)})}
            try{
                assertTrue("decoded temporal samples missing",samples.await(30,TimeUnit.SECONDS));assertTrue(detector.close("stream_interrupted",SystemClock.elapsedRealtime()))
                val windows=synchronized(emitted){emitted.toList()};assertTrue("actual motion must produce a partial sequence",windows.isNotEmpty())
                val packet=windows.first {it.getJSONArray("images").length()>=2};val sequence=packet.getJSONObject("sequence");val frames=sequence.getJSONArray("frames");val images=packet.getJSONArray("images");val timing=packet.getJSONObject("android").getJSONObject("sourceTiming");val pts=timing.getJSONArray("frames")
                assertFalse(sequence.getJSONObject("coverage").getBoolean("sessionComplete"));assertEquals("unverified",sequence.getJSONObject("clock").getString("status"));assertEquals("reported_unverified",timing.getString("status"));assertEquals(images.length(),pts.length());assertTrue(packet.toString().toByteArray().size<=PdvCapturePolicy.MAX_REQUEST)
                var lastOffset=-1L;var lastPts=-1L
                for(n in 0 until images.length()){
                    val f=frames.getJSONObject(n);assertEquals(n,f.getInt("sequence"));assertTrue(f.getLong("offsetMs")>lastOffset);lastOffset=f.getLong("offsetMs")
                    val bytes=java.util.Base64.getDecoder().decode(images.getJSONObject(n).getString("imageBase64"));assertTrue(bytes.size>1000);assertEquals(f.getString("evidenceId"),pts.getJSONObject(n).getString("evidenceId"));assertEquals(Proof.sha(bytes),pts.getJSONObject(n).getString("sha256"))
                    if(!pts.getJSONObject(n).isNull("sourcePtsNs")){val value=pts.getJSONObject(n).getString("sourcePtsNs").toLong();assertTrue(value>lastPts);lastPts=value}
                    val bitmap=android.graphics.BitmapFactory.decodeByteArray(bytes,0,bytes.size);try {val pixel=bitmap.getPixel(319,90);assertTrue(android.graphics.Color.red(pixel)<16&&android.graphics.Color.green(pixel)<16&&android.graphics.Color.blue(pixel)<16)}finally{bitmap.recycle()}
                }
                val measuredGap=(1 until frames.length()).maxOf {n->frames.getJSONObject(n).getLong("offsetMs")-frames.getJSONObject(n-1).getLong("offsetMs")}
                assertEquals(measuredGap,sequence.getJSONObject("coverage").getLong("maximumGapMs"))
                assertTrue("real SurfaceTexture presentation timestamps missing",lastPts>0)
            }finally{cam?.let {release(it)}}
        }
    }

    @Test fun blockedDetectorAndMediaTeardownDoNotBlockTheMainLooper(){
        if(!BuildConfig.PDV_CHANNEL)return
        server().use {source->
            val owner=PdvMediaOwner.handler
            val slot=checkNotNull(PdvMediaOwner.reserve())
            val frameEntered=CountDownLatch(1)
            val resumeFrame=CountDownLatch(1)
            val finished=CountDownLatch(1)
            val capture=java.util.concurrent.atomic.AtomicReference<RtspCamera>()
            owner.post {
                val camera=RtspCamera(context,source.url,{bitmap,_ ->
                    frameEntered.countDown()
                    try {resumeFrame.await(20,TimeUnit.SECONDS)} finally {bitmap.recycle()}
                },{},hardwareRequired=false,owner=owner)
                capture.set(camera)
                PdvMediaOwner.opened(slot)
            }
            try {
                assertTrue(frameEntered.await(15,TimeUnit.SECONDS))
                assertEquals("detector_sample",capture.get().stalledStage(SystemClock.elapsedRealtime()+26_000))
                PdvMediaOwner.begin(slot)
                owner.post {
                    val camera=capture.get()
                    camera.release()
                    if(camera.awaitReleased(10_000L)){
                        PdvMediaOwner.released(slot)
                        finished.countDown()
                    }
                }
                assertNull("a stuck teardown prevents opening another decoder",PdvMediaOwner.reserve())
                val mainPing=CountDownLatch(1)
                android.os.Handler(android.os.Looper.getMainLooper()).post {mainPing.countDown()}
                assertTrue("main looper remained responsive",mainPing.await(2,TimeUnit.SECONDS))
            }finally{resumeFrame.countDown()}
            assertTrue("teardown must finish when native/sample work unblocks",finished.await(12,TimeUnit.SECONDS))
        }
    }
}

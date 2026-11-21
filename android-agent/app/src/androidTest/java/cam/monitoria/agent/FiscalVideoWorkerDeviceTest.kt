package cam.monitoria.agent

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.IOException
import java.time.Instant
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class FiscalVideoWorkerDeviceTest {
    @Test fun actualMp4AndPreviewCanBeAcknowledgedWithNoAiAndSurviveLostResponse(){
        val ctx=InstrumentationRegistry.getInstrumentation().targetContext
        fun id()=UUID.randomUUID().toString()
        val request=id()
        val camera=id()
        val zone=id()
        val root=File(ctx.cacheDir,"fiscal-device-$request")
        val jobDir=File(root,request).apply {assertTrue(mkdirs())}
        val clip=File(ctx.cacheDir,"fiscal-worker-fixture.mp4").copyTo(File(jobDir,"clip.mp4"))
        val preview=File(jobDir,"preview.jpg")
        val job=JSONObject().put("requestId",request).put("cameraId",camera)
            .put("organizationId",id()).put("branchCode","123").put("terminalId","ABCDEF123456")
            .put("zoneId",zone).put("clipStartsAt",Instant.ofEpochSecond(100).toString())
            .put("clipEndsAt",Instant.ofEpochSecond(108).toString())
            .put("signedUrl","synthetic-mp4").put("previewSignedUrl","synthetic-jpeg")
        var enabled=true
        var attempt=0
        var visualPosts=0
        var ackCount=0
        val uploads=mutableListOf<Pair<Long,String>>()
        val transport=object:AgentTransport {
            override fun request(path:String,payload:JSONObject?):JSONObject {
                assertEquals("/api/agent/pdv/sale-clips/pending",path)
                attempt++
                job.put("claimToken",id())
                return JSONObject().put("ok",true).put("request",job)
            }
            override fun uploadSigned(url:String,file:File,mime:String,timeoutMs:Long,
                                      keepWorking:()->Boolean):Pair<Long,String>{
                assertTrue(keepWorking())
                assertTrue(timeoutMs in 1..120_000L)
                if(mime=="video/mp4"){
                    assertEquals("synthetic-mp4",url)
                    assertEquals(clip,file)
                    assertTrue(AndroidMp4Assembler.probe(file)>=7.5)
                }else{
                    assertEquals("synthetic-jpeg",url)
                    assertEquals(preview,file)
                    assertTrue(file.length()>=1024)
                    if(attempt==2)enabled=false
                }
                return (file.length() to Proof.sha(file.readBytes())).also {uploads+=it}
            }
            override fun submitFiscalVisual(payload:JSONObject,timeoutMs:Long):JSONObject {
                val sequence=payload.getJSONObject("sequence")
                assertEquals(request,sequence.getString("sessionId"))
                assertEquals(camera,sequence.getString("cameraId"))
                assertEquals(zone,sequence.getString("zoneId"))
                assertEquals("123",sequence.getString("branchId"))
                assertEquals("ABCDEF123456",sequence.getString("terminalId"))
                assertTrue(payload.getJSONArray("images").length() in 3..64)
                visualPosts++
                throw IOException("synthetic visual response failure")
            }
            override fun completeVideo(path:String,payload:JSONObject):JSONObject {
                assertEquals("/api/agent/pdv/sale-clips/$request/complete",path)
                assertEquals("ready",payload.getString("status"))
                assertEquals(job.getString("claimToken"),payload.getString("claimToken"))
                assertEquals(uploads[uploads.size-2].second,payload.getString("contentSha256"))
                assertEquals(uploads.last().second,payload.getString("previewSha256"))
                assertFalse(payload.getBoolean("visualSubmitted"))
                assertTrue(clip.isFile && preview.isFile)
                ackCount++
                if(attempt==1)throw IOException("synthetic lost ACK")
                return JSONObject().put("ok",true).put("status","ready")
            }
            override fun upload(item:OfflineQueue.Item):JSONObject=error("unexpected event upload")
        }
        try {
            val worker=PdvSaleVideoWorker(root)
            assertEquals("video_completion_unconfirmed",
                worker.once(transport,emptyMap(),keepWorking={enabled}))
            assertTrue(clip.isFile && preview.isFile)
            assertEquals(1,visualPosts)
            assertEquals("ready",worker.once(transport,emptyMap(),keepWorking={enabled}))
            assertEquals(1,visualPosts)
            assertEquals(2,ackCount)
            assertEquals(uploads.take(2),uploads.drop(2))
            assertFalse(jobDir.exists())
        }finally{
            root.deleteRecursively()
        }
    }
}

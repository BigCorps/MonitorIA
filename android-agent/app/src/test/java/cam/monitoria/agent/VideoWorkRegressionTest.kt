package cam.monitoria.agent

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.time.Instant
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class VideoWorkRegressionTest {
    @get:Rule val temp=TemporaryFolder()
    private val camera=UUID.randomUUID().toString()
    private val asset=UUID.randomUUID().toString()
    private fun job(id:String)=JSONObject()
        .put("requestId",id).put("assetId",asset).put("cameraId",camera)
        .put("claimToken",UUID.randomUUID().toString())
        .put("clipStartsAt",Instant.ofEpochSecond(100).toString())
        .put("clipEndsAt",Instant.ofEpochSecond(115).toString())
        .put("signedUrl","synthetic")

    private fun source(afterAssembly:()->Unit={})=object:CameraStream {
        override val lastFrame=0L
        override val framesObserved=0L
        override fun stalled(now:Long)=false
        override fun excessiveFrameRate()=false
        override fun videoState()="recording"
        override fun awaitReleased(timeoutMs:Long)=true
        override fun release()=Unit
        override fun buildSaleMp4(startMs:Long,endMs:Long,requestId:String,workdir:File,
                                  keepWorking:()->Boolean):AndroidMp4Assembler.Clip {
            val clip=File(workdir,"clip.mp4").apply {writeBytes(ByteArray(10_000))}
            afterAssembly()
            return AndroidMp4Assembler.Clip(clip,15.0)
        }
    }

    private abstract class SyntheticTransport:AgentTransport {
        override fun upload(item:OfflineQueue.Item):JSONObject=error("unexpected image upload")
    }

    @Test fun twoConsecutiveSlowCommonUploadsRenewProgressAndEachNeedsACorrelatedAck(){
        val root=temp.newFolder()
        var now=1_000L
        val progress=VideoWorkProgress()
        val ids=List(2){UUID.randomUUID().toString()}
        var polls=0
        val completed=mutableListOf<String>()
        val client=object:SyntheticTransport() {
            override fun request(path:String,payload:JSONObject?):JSONObject {
                if(path.endsWith("/pending"))return JSONObject().put("ok",true)
                    .put("request",job(ids[polls++]))
                val id=ids[completed.size]
                assertEquals("/api/agent/clips/$id/complete",path)
                assertEquals("ready",payload?.getString("status"))
                assertTrue(File(root,"$id/clip.mp4").isFile)
                completed+=id
                return JSONObject().put("ok",true).put("requestId",id).put("assetId",asset)
            }
            override fun uploadSigned(url:String,file:File,mime:String,timeoutMs:Long,
                                      keepWorking:()->Boolean):Pair<Long,String>{
                assertEquals("event_upload",progress.name())
                assertTrue(keepWorking())
                now+=90_000L
                assertFalse(progress.stalled(now))
                return file.length() to "a".repeat(64)
            }
        }
        val worker=EventVideoWorker(root){now}
        repeat(2){
            assertEquals("ready",worker.once(client,mapOf(camera to source()),
                onStage={progress.update(it,now)}))
        }
        assertEquals(ids,completed)
        assertTrue(root.listFiles().orEmpty().isEmpty())
        assertTrue(now>150_000L)
        progress.update("event_upload",now)
        assertTrue(progress.stalled(now+150_001L))
    }

    @Test fun pausingEitherWorkerAtAssemblyPreservesClipWithoutStartingNextStage(){
        for(fiscal in listOf(false,true)){
            val root=temp.newFolder()
            val id=UUID.randomUUID().toString()
            var enabled=true
            val client=object:SyntheticTransport() {
                override fun request(path:String,payload:JSONObject?):JSONObject {
                    assertTrue(path.endsWith("/pending"))
                    return JSONObject().put("ok",true).put("request",job(id))
                }
            }
            val sources=mapOf(camera to source {enabled=false})
            val stages=mutableListOf<String>()
            val result=if(fiscal)PdvSaleVideoWorker(root){1_000L}
                .once(client,sources,keepWorking={enabled},onStage={stages+=it})
            else EventVideoWorker(root){1_000L}
                .once(client,sources,keepWorking={enabled},onStage={stages+=it})
            assertEquals("paused",result)
            assertTrue(stages.last().endsWith("_assemble"))
            assertEquals(10_000L,File(root,"$id/clip.mp4").length())
        }
    }

    @Test fun completedCommonUploadStillSendsAckAfterPauseAndKeepsUnconfirmedMedia(){
        val root=temp.newFolder()
        val id=UUID.randomUUID().toString()
        var enabled=true
        var acknowledgments=0
        val client=object:SyntheticTransport() {
            override fun request(path:String,payload:JSONObject?):JSONObject {
                if(path.endsWith("/pending"))return JSONObject().put("ok",true).put("request",job(id))
                assertEquals("ready",payload?.getString("status"))
                acknowledgments++
                throw IOException("synthetic lost confirmation")
            }
            override fun uploadSigned(url:String,file:File,mime:String,timeoutMs:Long,
                                      keepWorking:()->Boolean):Pair<Long,String>{
                enabled=false
                return file.length() to "b".repeat(64)
            }
        }
        val result=EventVideoWorker(root){1_000L}.once(client,mapOf(camera to source()),{enabled})
        assertEquals("unconfirmed",result)
        assertEquals(1,acknowledgments)
        assertTrue(File(root,"$id/clip.mp4").isFile)
    }

    @Test fun slowMandatoryUploadsShareTheLeaseAndLeaveTimeForCompletion(){
        val claim=1_000L
        val firstUpload=claim+111_000L
        val mp4Timeout=FiscalMediaWorkPolicy.mandatoryUploadTimeoutMs(claim,firstUpload,false)
        assertEquals(104_000L,mp4Timeout)
        val previewTimeout=FiscalMediaWorkPolicy.mandatoryUploadTimeoutMs(claim,
            firstUpload+mp4Timeout,true)
        assertEquals(20_000L,previewTimeout)
        assertEquals(claim+300_000L,firstUpload+mp4Timeout+previewTimeout+
            FiscalMediaWorkPolicy.ACK_RESERVE_MS)
        assertEquals(0L,FiscalMediaWorkPolicy.mandatoryUploadTimeoutMs(claim,claim+235_000L,true))
    }

    @Test fun fiscalAckIsSentOnceEvenWhileOptionalWorkIsStillBlocked(){
        val started=CountDownLatch(1)
        val values=mutableListOf<Boolean>()
        val receipt=FiscalAckDeadline(1L){visualSubmitted->
            synchronized(values){values+=visualSubmitted}
            started.countDown()
            "ready"
        }
        assertTrue(started.await(5L,TimeUnit.SECONDS))
        assertFalse(receipt.awaitingVisual())
        assertEquals("ready",receipt.complete(true))
        assertEquals(listOf(false),values)
    }

    @Test fun reconnectCannotPruneSegmentsLeasedByThePreviousWriter(){
        val root=temp.newFolder()
        val start=1_700_000_000_000L
        val end=start+6_000L
        val first=File(root,"seg-$start-$end.mp4").apply {writeText("finalized")}
        val oldWriter=VideoSegmentStore(root)
        val replacement=VideoSegmentStore(root)
        val expiry=end+VideoRingPolicy.RETENTION_MS+1L
        oldWriter.protect(start,end).use {
            replacement.prune(expiry)
            assertTrue(first.isFile)
        }
        replacement.prune(expiry)
        assertFalse(first.exists())
    }
}

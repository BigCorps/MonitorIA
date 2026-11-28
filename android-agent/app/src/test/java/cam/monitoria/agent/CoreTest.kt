package cam.monitoria.agent

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import java.util.Base64

class CoreTest {
    private fun vector()=JSONObject(javaClass.classLoader!!.getResource("node-pop-v1.json")!!.readText())
    private fun bytes(hex:String)=hex.chunked(2).map {it.toInt(16).toByte()}.toByteArray()
    @Test fun nodeAndAndroidSignExactlyTheSameBytes(){
        val v=vector();val seed=bytes(v.getString("seedHex"))
        assertArrayEquals(bytes(v.getString("publicDerHex")),Proof.publicDer(seed))
        assertEquals(v.getString("keyId"),Proof.sha(Proof.publicDer(seed)))
        assertEquals(v.getString("bodySha256"),Proof.sha(v.getString("body").toByteArray()))
        val canonical=Proof.canonical(v.getString("agentId"),v.getString("keyId"),v.getString("method"),v.getString("target"),v.getLong("timestampMs"),v.getString("nonce"),v.getString("bodySha256"))
        assertEquals(v.getString("canonical"),String(canonical))
        assertEquals(v.getString("signature"),Proof.sign(seed,canonical))
        val verifier=Ed25519Signer();verifier.init(false,Ed25519PublicKeyParameters(Proof.publicDer(seed).takeLast(32).toByteArray(),0));verifier.update(canonical,0,canonical.size)
        assertTrue(verifier.verifySignature(Base64.getUrlDecoder().decode(v.getString("signature"))))
    }
    @Test fun headerRetainsEncodedUrlAndSignedBytes(){val v=vector();val header=Proof.header(bytes(v.getString("seedHex")),v.getString("agentId"),"POST","https://monitoria.cam"+v.getString("target"),v.getString("body").toByteArray(),v.getLong("timestampMs"),v.getString("nonce"));assertEquals(v.getString("signature"),JSONObject(String(Base64.getUrlDecoder().decode(header))).getString("signature"))}
    @Test(expected=IllegalArgumentException::class) fun httpNeverReceivesBearerOrProof(){Proof.header(ByteArray(32),vector().getString("agentId"),"GET","http://monitoria.cam/api/agent/heartbeat",ByteArray(0))}
    @Test(expected=IllegalArgumentException::class) fun credentialsInBackendUrlRejected(){Proof.header(ByteArray(32),vector().getString("agentId"),"GET","https://secret@monitoria.cam/api/agent/heartbeat",ByteArray(0))}
    @Test fun bootCounterRequiresKnownDifferentBoot(){
        assertFalse(BootState.changed(-1,1));assertFalse(BootState.changed(1,-1))
        assertFalse(BootState.changed(1,1));assertTrue(BootState.changed(1,2))
        assertFalse(BootState.needsResume(2,2,true));assertTrue(BootState.needsResume(-1,2,true))
        assertFalse(BootState.needsResume(-1,2,false));assertFalse(BootState.needsResume(2,-1,true))
        // Boot cannot start a camera without consent, a prior active session,
        // authenticated pairing and an existing locally verified source.
        assertFalse(BootState.autoResumeAllowed(false,true,true,true))
        assertFalse(BootState.autoResumeAllowed(true,false,true,true))
        assertFalse(BootState.autoResumeAllowed(true,true,false,true))
        assertFalse(BootState.autoResumeAllowed(true,true,true,false))
        assertTrue(BootState.autoResumeAllowed(true,true,true,true))
        // An installed update must never restart a previously unstable
        // Android build without a new explicit operator launch.
        assertFalse(FiscalMediaWorkPolicy.mayResumeAfterBoot(true,true,"0.2.16-private","0.2.17-private"))
        assertFalse(FiscalMediaWorkPolicy.mayResumeAfterBoot(true,true,"","0.2.17-private"))
        assertFalse(FiscalMediaWorkPolicy.mayResumeAfterBoot(true,false,"0.2.17-private","0.2.17-private"))
        assertTrue(FiscalMediaWorkPolicy.mayResumeAfterBoot(true,true,"0.2.17-private","0.2.17-private"))
        assertEquals(30_000L,FiscalMediaWorkPolicy.pollInterval(true))
        assertEquals(20_000L,FiscalMediaWorkPolicy.pollInterval(false))
        assertEquals(176_000L,FiscalMediaWorkPolicy.visualDeadline(1000L,101_000L))
        assertTrue(FiscalMediaWorkPolicy.visualAllowed(1000L,101_000L,175_999L))
        assertFalse(FiscalMediaWorkPolicy.visualAllowed(1000L,101_000L,176_000L))
        assertEquals(236_000L,FiscalMediaWorkPolicy.visualDeadline(1000L,250_000L))
        assertFalse(FiscalMediaWorkPolicy.visualAllowed(1000L,250_000L,236_000L))
    }
    @Test fun watchdogUsesFramesNotServiceTicks(){val d=FrameDetector();assertTrue(d.stalled(16_001,1));d.frame(byteArrayOf(1),20_000);assertFalse(d.stalled(22_000,1));assertTrue(d.stalled(36_000,1))}
    @Test fun reconnectResetsTemporalReference(){val d=FrameDetector();assertNull(d.frame(byteArrayOf(1,1),1000));assertEquals(100.0,d.frame(byteArrayOf(100,100),2000)!!,0.01);d.reset();assertNull(d.frame(byteArrayOf(255.toByte(),255.toByte()),40_000))}
    @Test fun cameraWatchdogsAreIndependent(){val a=FrameDetector();val b=FrameDetector();a.frame(byteArrayOf(0),20_000);assertFalse(a.stalled(21_000,1));assertTrue(b.stalled(21_000,1))}
    @Test fun ignoreZonesCannotBecomeMotion(){val d=FrameDetector();d.frame(byteArrayOf(0,0),1);assertEquals(0.0,d.frame(byteArrayOf(100,0),2,booleanArrayOf(true,false))!!,0.01)}
    @Test fun cpuWindowDoesNotTreatStartupAsOneMillisecondOfSustainedLoad(){assertEquals(0.0,ResourceBudget.cpuPercent(1,1),0.01);assertEquals(10.0,ResourceBudget.cpuPercent(200,2000),0.01);assertTrue(ResourceBudget.cpuPercent(-1,2000).isInfinite())}
    @Test fun resourceLimitsFailClosed(){
        assertTrue(ResourceBudget.mayCapture(ResourceBudget.MIN_DISK,450L*1024*1024,2,70.0,100,totalRam=4L*1024*1024*1024,availableRam=2L*1024*1024*1024))
        assertFalse(ResourceBudget.mayCapture(0,1,0,0.0,0))
        assertFalse(ResourceBudget.mayCapture(Long.MAX_VALUE,Long.MAX_VALUE,0,0.0,0))
        assertFalse(ResourceBudget.mayCapture(Long.MAX_VALUE,1,3,0.0,0))
        // Supervised severe (3) is opt-in. Android critical/emergency/shutdown
        // (4..6) and every memory/disk/queue guard are never bypassed.
        assertTrue(ResourceBudget.mayCapture(Long.MAX_VALUE,1,3,55.0,0,
            allowSupervisedSevere=true))
        for(level in 4..6)assertFalse(ResourceBudget.mayCapture(Long.MAX_VALUE,1,
            level,0.0,0,allowSupervisedSevere=true))
        assertFalse(ResourceBudget.mayCapture(Long.MAX_VALUE,1,3,70.0,0,
            allowSupervisedSevere=true))
        assertFalse(ResourceBudget.mayCapture(0,1,3,0.0,0,allowSupervisedSevere=true))
        assertFalse(ResourceBudget.mayCapture(Long.MAX_VALUE,Long.MAX_VALUE,3,
            0.0,0,allowSupervisedSevere=true))
        assertFalse(ResourceBudget.mayCapture(Long.MAX_VALUE,1,3,0.0,0,
            availableRam=10L*1024*1024,allowSupervisedSevere=true))
        assertFalse(ResourceBudget.mayCapture(Long.MAX_VALUE,1,3,0.0,
            8L*86400*1000,allowSupervisedSevere=true))
        assertFalse(ResourceBudget.mayCapture(Long.MAX_VALUE,1,0,90.0,0))
        assertFalse(ResourceBudget.mayCapture(Long.MAX_VALUE,1,0,0.0,0,availableRam=10L*1024*1024))
    }
    private val event="11111111-1111-4111-8111-111111111111";private val camera="22222222-2222-4222-8222-222222222222"
    private fun ack()=JSONObject().put("ok",true).put("analysisJobId",event).put("pending",true).put("ingestionId",camera).put("acceptedAgentEventId",event).put("acceptedCameraId",camera)
    @Test fun rtspOnlyAcceptsPrivateLanWithoutExportingCredentials(){assertTrue(LocalCameraAddress.valid("rtsp://synthetic:synthetic@192.168.1.10:554/sub"));assertTrue(LocalCameraAddress.valid("rtsp://10.0.0.2/sub"));assertFalse(LocalCameraAddress.valid("rtsp://8.8.8.8/sub"));assertFalse(LocalCameraAddress.valid("https://192.168.0.1/sub"));assertFalse(LocalCameraAddress.valid("rtsp://192.168.0.1/sub#secret"));assertFalse(LocalCameraAddress.valid("rtsp://192.168.999.1/sub"))}
    @Test(expected=SecurityException::class) fun rtspRedirectCannotMoveCredentialsToAnotherHost(){PinnedRtspSocketFactory("192.168.0.10",554).createSocket("8.8.8.8",554)}
    @Test(expected=SecurityException::class) fun rtspRedirectCannotMoveToAnotherPort(){PinnedRtspSocketFactory("192.168.0.10",554).createSocket("192.168.0.10",8554)}
    @Test fun bare200DoesNotDeleteEvidence(){assertFalse(DeliveryAck.durable(JSONObject().put("ok",true),event,camera))}
    @Test fun durableCorrelatedAckRequired(){assertTrue(DeliveryAck.durable(ack(),event,camera));assertFalse(DeliveryAck.durable(ack(),camera,camera));assertFalse(DeliveryAck.durable(ack(),event,event));assertFalse(DeliveryAck.durable(ack().put("ingestionId",""),event,camera));assertFalse(DeliveryAck.durable(ack().put("ok",false),event,camera))}
    @Test fun completedJobIsAcknowledgedWithoutInventingRelevantEvent(){assertTrue(DeliveryAck.durable(ack().put("pending",false).removeAndReturn("ingestionId"),event,camera))}
    private fun JSONObject.removeAndReturn(key:String):JSONObject {remove(key);return this}
}

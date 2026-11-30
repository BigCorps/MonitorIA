package cam.monitoria.agent

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.time.Instant
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

@RunWith(AndroidJUnit4::class)
class VideoServiceSafetyTest {
    private val instrumentation=InstrumentationRegistry.getInstrumentation()
    private val context=instrumentation.targetContext
    private val prefs=context.getSharedPreferences("ui",Context.MODE_PRIVATE)
    private val camera=UUID.randomUUID().toString()

    private fun foreground(){
        instrumentation.runOnMainSync {
            context.startActivity(Intent(context,MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        Thread.sleep(500)
    }

    private fun start(action:String?){
        instrumentation.runOnMainSync {
            context.startForegroundService(Intent(context,CameraService::class.java).setAction(action))
        }
    }

    private fun waitUntil(description:String,timeoutMs:Long=10_000L,condition:()->Boolean){
        val deadline=SystemClock.elapsedRealtime()+timeoutMs
        while(!condition() && SystemClock.elapsedRealtime()<deadline)Thread.sleep(100)
        assertTrue(description,condition())
    }

    @Suppress("DEPRECATION") // Android still reports services belonging to the caller.
    private fun serviceIsRunning():Boolean =
        context.getSystemService(ActivityManager::class.java).getRunningServices(100)
            .any {it.service.className==CameraService::class.java.name}

    private fun fakeTransport(onRequest:(String)->Unit){
        CameraService.testTransport={object:AgentTransport {
            override fun request(path:String,payload:JSONObject?):JSONObject {
                onRequest(path)
                return JSONObject().put("ok",true).put("cameras",JSONArray()).put("maximumCameras",1)
                    .put("serverTime",Instant.now().toString())
            }
            override fun upload(item:OfflineQueue.Item):JSONObject=error("unexpected upload")
        }}
    }

    @Test fun realServiceRejectsImplicitUnknownAndOldBootAuthorization(){
        val vault=Vault(context)
        val original=vault.read()
        val seen=AtomicInteger()
        val config=CountDownLatch(1)
        fakeTransport {path->if(path.endsWith("/config")){seen.incrementAndGet();config.countDown()}}
        val intent=Intent(context,CameraService::class.java)
        try {
            foreground()
            vault.write(JSONObject().put("agentId",UUID.randomUUID().toString())
                .put("cameras",JSONObject().put(camera,"synthetic")))
            prefs.edit().putBoolean("requested",false).putBoolean("autoResumeEnabled",true)
                .putBoolean("autoResumeArmed",true).putString("autoResumeApprovedVersion","old").commit()
            for(action in listOf(null,"test.unknown",CameraService.BOOT_RESUME_ACTION)){
                start(action)
                Thread.sleep(550)
                waitUntil("Service stopped after rejecting action $action"){!serviceIsRunning()}
                assertFalse(prefs.getBoolean("requested",false))
            }
            assertEquals(0,seen.get())
            prefs.edit().putString("autoResumeApprovedVersion",BuildConfig.VERSION_NAME).commit()
            start(CameraService.BOOT_RESUME_ACTION)
            assertTrue(config.await(10,TimeUnit.SECONDS))
            assertTrue(prefs.getBoolean("requested",false))
        } finally {
            context.stopService(intent)
            CameraService.testTransport=null
            prefs.edit().remove("autoResumeEnabled").remove("autoResumeArmed")
                .remove("autoResumeApprovedVersion").apply()
            vault.write(original)
        }
        waitUntil("Authorized service stopped after test cleanup"){!serviceIsRunning()}
    }

    @Test fun pdvLinkLossPausesMediaAndRecoversWithoutManualStart(){
        if(!BuildConfig.PDV_CHANNEL)return
        val vault=Vault(context);val original=vault.read()
        val cloudUp=java.util.concurrent.atomic.AtomicBoolean(false)
        val firstFailure=CountDownLatch(1)
        val heartbeatTimes=java.util.concurrent.CopyOnWriteArrayList<Long>()
        val latest=java.util.concurrent.atomic.AtomicReference<CameraService.Companion.TestPdvState>()
        val verifying=java.util.concurrent.atomic.AtomicReference<CameraService.Companion.TestPdvState>()
        val configCalls=AtomicInteger()
        val unexpectedCalls=AtomicInteger()
        val intent=Intent(context,CameraService::class.java)
        val recoveryEnabled=prefs.getBoolean("processRecoveryEnabled",false)
        val previouslyArmed=RecoverySupervisorState.armed(context)
        val wasRequested=prefs.getBoolean("requested",false)
        var scenarioPassed=false
        try {
            RecoverySupervisorState.disarm(context)
            prefs.edit().putBoolean("requested",false).putBoolean("processRecoveryEnabled",false).commit()
            foreground()
            vault.write(JSONObject().put("agentId",UUID.randomUUID().toString())
                .put("cameras",JSONObject().put(camera,"synthetic")))
            CameraService.testPdvObserver={state->
                latest.set(state)
                if(state.phase==PdvConnectivityGuard.Phase.VERIFYING)verifying.set(state)
            }
            CameraService.testTransport={object:AgentTransport {
                override fun request(path:String,payload:JSONObject?):JSONObject=when(path){
                    "/api/agent/android/config"->{
                        configCalls.incrementAndGet()
                        if(!cloudUp.get()){firstFailure.countDown();throw java.io.IOException("synthetic outage")}
                        JSONObject().put("ok",true).put("cameras",JSONArray())
                            .put("maximumCameras",1).put("serverTime",Instant.now().toString())
                    }
                    "/api/agent/heartbeat"->{
                        heartbeatTimes.add(SystemClock.elapsedRealtime())
                        JSONObject().put("ok",true)
                    }
                    else->{unexpectedCalls.incrementAndGet();error("unexpected synthetic route")}
                }
                override fun upload(item:OfflineQueue.Item):JSONObject {
                    unexpectedCalls.incrementAndGet()
                    error("unexpected synthetic upload")
                }
            }}
            start(CameraService.MANUAL_START_ACTION)
            assertTrue("PDV_LINK_GATE=outage_observed",firstFailure.await(10,TimeUnit.SECONDS))
            waitUntil("PDV_LINK_GATE=safe_rest"){
                latest.get()?.let {it.phase==PdvConnectivityGuard.Phase.WAITING &&
                    it.failures==1 && !it.queueReady && !it.leaseApplied}==true
            }
            val generation=latest.get().generation
            val before=configCalls.get()
            Thread.sleep(2500)
            assertEquals("PDV_LINK_GATE=backoff",before,configCalls.get())
            assertTrue("PDV_LINK_GATE=alive_in_rest",serviceIsRunning())
            cloudUp.set(true)
            waitUntil("PDV_LINK_GATE=two_heartbeats",60_000L){heartbeatTimes.size>=2}
            assertTrue("PDV_LINK_GATE=probe_spacing",heartbeatTimes[1]-heartbeatTimes[0]>=10_000L)
            val first=verifying.get()
            assertTrue("PDV_LINK_GATE=first_probe_keeps_media_closed",
                first!=null && first.generation==generation && !first.leaseApplied && !first.queueReady)
            waitUntil("PDV_LINK_GATE=guard_online",15_000L){
                latest.get()?.let {it.phase==PdvConnectivityGuard.Phase.ONLINE && it.generation==generation}==true
            }
            waitUntil("PDV_LINK_GATE=lease_and_queue_ready",15_000L){
                latest.get()?.let {it.phase==PdvConnectivityGuard.Phase.ONLINE &&
                    it.generation==generation && it.leaseApplied && it.queueReady}==true
            }
            assertEquals("PDV_LINK_GATE=no_media_or_upload",0,unexpectedCalls.get())
            assertTrue("PDV_LINK_GATE=alive_after_recovery",serviceIsRunning())
            scenarioPassed=true
        }finally{
            try {
                context.stopService(intent)
                if(scenarioPassed)waitUntil("PDV_LINK_GATE=service_stopped"){!serviceIsRunning()}
            } finally {
                CameraService.testPdvObserver=null
                CameraService.testTransport=null
                vault.write(original)
                prefs.edit().putBoolean("requested",wasRequested).putBoolean("processRecoveryEnabled",recoveryEnabled).commit()
                if(previouslyArmed)RecoverySupervisorState.arm(context)
            }
        }
    }

    @Test fun retentionRunsWithHeavyVideoDisabledAndDoesNotClaimWork(){
        val roots=listOf("sale-mp4-work","event-mp4-work")
        val id=UUID.randomUUID().toString()
        val pending=UUID.randomUUID().toString()
        val past=System.currentTimeMillis()-25L*60*60*1000
        val requests=AtomicInteger()
        val config=CountDownLatch(1)
        fakeTransport {path->
            if(path.endsWith("/pending"))requests.incrementAndGet()
            if(path.endsWith("/config"))config.countDown()
        }
        try {
            for(root in roots){
                val expired=File(context.noBackupFilesDir,"$root/$id").apply {assertTrue(mkdirs())}
                val recent=File(context.noBackupFilesDir,"$root/$pending").apply {assertTrue(mkdirs())}
                File(expired,"clip.mp4").apply {writeText("old");assertTrue(setLastModified(past))}
                assertTrue(expired.setLastModified(past))
                File(recent,"clip.mp4").writeText("recent")
            }
            prefs.edit().putBoolean("videoPipelineEnabled",false).commit()
            foreground()
            start(CameraService.MANUAL_START_ACTION)
            assertTrue(config.await(10,TimeUnit.SECONDS))
            waitUntil("Both expired jobs were removed after two authenticated probes",35_000L){roots.none {File(context.noBackupFilesDir,"$it/$id").exists()}}
            for(root in roots){
                assertTrue(File(context.noBackupFilesDir,"$root/$pending/clip.mp4").isFile)
                assertTrue(File(context.noBackupFilesDir,"$root/expired-video-jobs.log")
                    .readText().contains("$id lost_after_24h_without_ack"))
            }
            assertEquals(0,requests.get())
        } finally {
            context.stopService(Intent(context,CameraService::class.java))
            CameraService.testTransport=null
            for(root in roots)File(context.noBackupFilesDir,"$root/$pending").deleteRecursively()
        }
    }
}

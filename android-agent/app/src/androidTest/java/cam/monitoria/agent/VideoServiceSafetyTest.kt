package cam.monitoria.agent

import android.app.NotificationManager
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

    private fun waitUntil(condition:()->Boolean){
        val deadline=SystemClock.elapsedRealtime()+10_000
        while(!condition() && SystemClock.elapsedRealtime()<deadline)Thread.sleep(100)
        assertTrue(condition())
    }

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
        val manager=context.getSystemService(NotificationManager::class.java)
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
                waitUntil{manager.activeNotifications.none {it.id==CameraService.ID}}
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
            waitUntil {manager.activeNotifications.none {it.id==CameraService.ID}}
            prefs.edit().remove("autoResumeEnabled").remove("autoResumeArmed")
                .remove("autoResumeApprovedVersion").apply()
            vault.write(original)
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
            waitUntil {roots.none {File(context.noBackupFilesDir,"$it/$id").exists()}}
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

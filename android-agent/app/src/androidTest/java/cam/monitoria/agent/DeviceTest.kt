package cam.monitoria.agent

import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.runner.RunWith
import org.junit.Test
import org.junit.Before
import org.junit.After
import org.junit.Assert.*
import org.json.JSONObject
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class DeviceTest {
    private val context=InstrumentationRegistry.getInstrumentation().targetContext
    private lateinit var vault:Vault;private lateinit var queue:OfflineQueue
    private val event="11111111-1111-4111-8111-111111111111";private val camera="22222222-2222-4222-8222-222222222222"
    @Before fun setup(){context.deleteDatabase("outbox.v1.db");vault=Vault(context);queue=OfflineQueue(context,vault)}
    @After fun cleanup(){CameraService.testTransport=null;context.stopService(android.content.Intent(context,CameraService::class.java));queue.close();context.deleteDatabase("outbox.v1.db")}
    @Test fun keystoreEncryptionAuthenticatesAndRandomizes(){val original="synthetic evidence".toByteArray();val a=vault.seal(original);val b=vault.seal(original);assertFalse(a.contentEquals(b));assertArrayEquals(original,vault.open(a));a[a.lastIndex]=(a.last().toInt() xor 1).toByte();assertTrue(runCatching {vault.open(a)}.isFailure)}
    @Test fun offlineRestartPreservesBytesAndIdentity(){val body="synthetic".toByteArray();assertTrue(queue.enqueue(event,camera,body));queue.close();queue=OfflineQueue(context,Vault(context));val item=queue.next()!!;assertEquals(event,item.id);assertEquals(camera,item.camera);assertArrayEquals(body,item.payload)}
    @Test fun checkpointSurvivesCrashAndIsRecoveredOnce(){val body="active synthetic evidence".toByteArray();assertTrue(queue.checkpoint(event,camera,body));queue.close();queue=OfflineQueue(context,vault);assertTrue(queue.recover());assertTrue(queue.recover());assertEquals(1,queue.count());assertArrayEquals(body,queue.next()!!.payload)}
    @Test fun lostResponseRetainsPayloadUntilDurableCorrelatedAck(){queue.enqueue(event,camera,"synthetic".toByteArray());val item=queue.next()!!;queue.retry(item);assertEquals(1,queue.count());assertFalse(queue.acknowledge(item,JSONObject().put("ok",true)));val ack=JSONObject().put("ok",true).put("pending",true).put("analysisJobId",event).put("ingestionId",camera).put("acceptedAgentEventId",event).put("acceptedCameraId",camera);assertTrue(queue.acknowledge(item,ack));assertFalse(queue.acknowledge(item,ack));assertEquals(0,queue.count())}
    @Test fun duplicatesNeverOverwriteOriginalEvidence(){queue.enqueue(event,camera,"first".toByteArray());queue.enqueue(event,camera,"second".toByteArray());assertArrayEquals("first".toByteArray(),queue.next()!!.payload);assertEquals(1,queue.count())}
    @Test fun payloadLimitPreservesExistingEvidence(){queue.enqueue(event,camera,"first".toByteArray());assertFalse(queue.enqueue(UUID.randomUUID().toString(),camera,ByteArray(600_001)));assertEquals(1,queue.count())}
    @Test fun oldEvidenceIsHeldAndDoesNotBlockFreshEvidence(){val now=System.currentTimeMillis();queue.enqueue(event,camera,"old".toByteArray(),now-8L*86400*1000);val fresh=UUID.randomUUID().toString();queue.enqueue(fresh,camera,"new".toByteArray(),now);queue.quarantineExpired(now);assertEquals(fresh,queue.next(now)!!.id);assertEquals(2,queue.count());assertEquals(1,queue.heldCount())}
    @Test fun queueQuotaFailureNeverDeletesPriorEvidence(){
        queue.enqueue(event,camera,"first".toByteArray());queue.writableDatabase.disableWriteAheadLogging();queue.writableDatabase.maximumSize=128*1024
        var failed=false
        for(i in 0..20){try {if(!queue.enqueue(UUID.randomUUID().toString(),camera,ByteArray(90_000){(it%251).toByte()})){failed=true;break}}catch(_:android.database.sqlite.SQLiteFullException){failed=true;break}}
        assertTrue(failed);queue.close();queue=OfflineQueue(context,vault);assertArrayEquals("first".toByteArray(),queue.next()!!.payload)
    }
    @Test fun failedCheckpointReplacementRetainsTheEarlierCommittedCheckpoint(){
        assertTrue(queue.checkpoint(event,camera,"prior synthetic checkpoint".toByteArray()))
        queue.writableDatabase.disableWriteAheadLogging();queue.writableDatabase.maximumSize=128*1024
        var failed=false
        try {failed=!queue.checkpoint(event,camera,ByteArray(200_000){(it%251).toByte()})}catch(_:android.database.sqlite.SQLiteFullException){failed=true}
        assertTrue(failed);queue.close();queue=OfflineQueue(context,vault);assertTrue(queue.recover());assertArrayEquals("prior synthetic checkpoint".toByteArray(),queue.next()!!.payload)
    }
    @Test fun concurrentRetriesKeepOnePayload(){
        val threads=(0..5).map {Thread {queue.enqueue(event,camera,"same".toByteArray())}.apply {start()}};threads.forEach {it.join()};assertEquals(1,queue.count())
    }
    @Test fun foregroundLifecycleAndScreenOffUseSyntheticTransportOnly(){
        val received=java.util.concurrent.CountDownLatch(1)
        CameraService.testTransport={object:AgentTransport {
            override fun request(path:String,payload:JSONObject?):JSONObject {received.countDown();return JSONObject().put("ok",true).put("cameras",org.json.JSONArray()).put("maximumCameras",1).put("serverTime",java.time.Instant.now().toString())}
            override fun upload(item:OfflineQueue.Item):JSONObject=error("no_real_upload")
        }}
        val instrumentation=InstrumentationRegistry.getInstrumentation()
        instrumentation.runOnMainSync {context.startActivity(android.content.Intent(context,MainActivity::class.java).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))}
        Thread.sleep(500)
        instrumentation.runOnMainSync {context.startForegroundService(android.content.Intent(context,CameraService::class.java).setAction(CameraService.MANUAL_START_ACTION))}
        assertTrue(received.await(10,java.util.concurrent.TimeUnit.SECONDS))
        val manager=context.getSystemService(android.app.NotificationManager::class.java)
        assertTrue(manager.activeNotifications.any {it.id==CameraService.ID && it.notification.flags and android.app.Notification.FLAG_FOREGROUND_SERVICE != 0})
        // A deferred callback for an already observed boot must not clear a resumed FGS.
        BootState.refresh(context)
        BootReceiver().onReceive(context,android.content.Intent(android.content.Intent.ACTION_BOOT_COMPLETED))
        assertTrue(context.getSharedPreferences("ui",android.content.Context.MODE_PRIVATE).getBoolean("requested",false))
        assertTrue(manager.activeNotifications.any {it.id==CameraService.ID && it.notification.flags and android.app.Notification.FLAG_FOREGROUND_SERVICE != 0})
        instrumentation.uiAutomation.executeShellCommand("input keyevent 223").close();Thread.sleep(1000)
        assertTrue(manager.activeNotifications.any {it.id==CameraService.ID})
        instrumentation.uiAutomation.executeShellCommand("input keyevent 224").close()
        context.stopService(android.content.Intent(context,CameraService::class.java));Thread.sleep(500)
        assertFalse(context.getSharedPreferences("ui",android.content.Context.MODE_PRIVATE).getBoolean("requested",false))
    }
    @Test fun backupsDisabledAndOnlyLegitimateForegroundType(){val info=context.packageManager.getApplicationInfo(context.packageName,0);assertEquals(0,info.flags and android.content.pm.ApplicationInfo.FLAG_ALLOW_BACKUP);val service=context.packageManager.getServiceInfo(android.content.ComponentName(context,CameraService::class.java),0);assertEquals(android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE,service.foregroundServiceType);assertFalse(service.exported)}
    @Test fun recentPdvOutboxEvidenceTakesPriorityAndOldRetryDoesNotBlock(){
        val now=System.currentTimeMillis()
        val old=java.util.UUID.randomUUID().toString()
        val fresh=java.util.UUID.randomUUID().toString()
        val older=java.util.UUID.randomUUID().toString()
        assertTrue(queue.enqueue(old,camera,"old".toByteArray(),now-1_200_000))
        assertTrue(queue.enqueue(fresh,camera,"fresh".toByteArray(),now-1000))
        assertTrue(queue.enqueue(older,camera,"older".toByteArray(),now-1_800_000))
        assertEquals(older,queue.next(now,includePdv=false)?.id)
        val current=queue.next(now,includePdv=false,preferRecent=true)!!
        assertEquals(fresh,current.id)
        queue.retry(current,now,protectPdv=true)
        val historical=queue.next(now,includePdv=false,preferRecent=true)!!
        assertEquals(older,historical.id)
        queue.retry(historical,now,protectPdv=true)
        assertEquals(old,queue.next(now,includePdv=false,preferRecent=true)?.id)
        assertEquals(fresh,queue.next(now+6000,includePdv=false,preferRecent=true)?.id)
        assertEquals(3L,queue.count())
        repeat(120){index->
            assertTrue(queue.enqueue(java.util.UUID.randomUUID().toString(),camera,
                "historical".toByteArray(),now-1_100_000+index))
        }
        val newEvent=java.util.UUID.randomUUID().toString()
        assertTrue(queue.enqueue(newEvent,camera,"new evidence".toByteArray(),now))
        val firstAttempt=queue.next(now,includePdv=false,preferRecent=true)!!
        assertEquals(newEvent,firstAttempt.id)
        assertTrue(queue.beginDelivery(firstAttempt,now,protectPdv=true))
        queue.close()
        queue=OfflineQueue(context,vault)
        assertTrue(queue.recover())
        assertEquals(old,queue.next(now,includePdv=false,preferRecent=true)?.id)
        val replay=queue.next(now+5_001,includePdv=false,preferRecent=true)!!
        assertEquals(newEvent,replay.id)
        assertEquals(1,replay.attempt)
        assertNull(queue.upgradeUnsentEvent(replay,"replacement after loss of ACK".toByteArray()))
        assertArrayEquals(firstAttempt.payload,replay.payload)
        val oldestAllowed=queue.next(now+120001,includePdv=false,preferRecent=false)
        assertEquals(older,oldestAllowed?.id)
        val fiscalOld=java.util.UUID.randomUUID().toString()
        val fiscalNew=java.util.UUID.randomUUID().toString()
        assertTrue(queue.enqueue(fiscalOld,camera,"fiscal-old".toByteArray(),now-1_200_000,kind="pdv"))
        assertTrue(queue.enqueue(fiscalNew,camera,"fiscal-new".toByteArray(),now-1000,kind="pdv"))
        assertEquals(fiscalOld,queue.nextFiscal(now)?.id)
        assertEquals(fiscalNew,queue.nextFiscal(now,preferRecent=true)?.id)
    }
    @Test fun pauseDoesNotRemoveQueue(){queue.enqueue(event,camera,"evidence".toByteArray());context.stopService(android.content.Intent(context,CameraService::class.java));assertEquals(1,queue.count())}
    @Test fun serviceDoesNotStartWithoutEnrollment(){val old=vault.read();vault.write(JSONObject());try {InstrumentationRegistry.getInstrumentation().runOnMainSync {context.startForegroundService(android.content.Intent(context,CameraService::class.java).setAction(CameraService.MANUAL_START_ACTION))};Thread.sleep(1000);assertEquals(0,queue.count())}finally{vault.write(old)}}
    @Test fun temporalSeparateCapAndConflict(){val payload=ByteArray(700_000){(it%251).toByte()};assertFalse(queue.enqueue(event,camera,payload));assertTrue(queue.enqueue(event,camera,payload,kind="pdv"));assertTrue(queue.enqueue(event,camera,payload,kind="pdv"));assertFalse(queue.enqueue(event,camera,"changed".toByteArray(),kind="pdv"));assertEquals(1,queue.count());queue.close();queue=OfflineQueue(context,vault);assertEquals("pdv",queue.next()!!.kind);assertArrayEquals(payload,queue.next()!!.payload)}
    @Test fun temporalExpiryPurgesImagesWithTombstone(){val now=System.currentTimeMillis();assertTrue(queue.enqueue(event,camera,"private synthetic image".toByteArray(),now-86400_001,kind="pdv"));queue.quarantineExpired(now);assertNull(queue.next(now));assertEquals(1,queue.heldCount());queue.readableDatabase.rawQuery("SELECT length(payload) FROM outbox WHERE id=?",arrayOf(event)).use {it.moveToFirst();assertEquals(0,it.getInt(0))}}
    @Test fun sqliteV2UpgradePreservesIdentityAndQueuedBytes(){queue.close();context.deleteDatabase("outbox.v1.db");val original=vault.read().toString();val sealed=vault.seal("version-two synthetic evidence".toByteArray());val db=context.openOrCreateDatabase("outbox.v1.db",0,null);db.execSQL("CREATE TABLE outbox(id TEXT PRIMARY KEY,camera TEXT NOT NULL,created INTEGER NOT NULL,payload BLOB NOT NULL,held INTEGER NOT NULL DEFAULT 0,attempt INTEGER NOT NULL DEFAULT 0,next_attempt INTEGER NOT NULL DEFAULT 0)");db.execSQL("CREATE TABLE active_outbox(id TEXT PRIMARY KEY,camera TEXT NOT NULL,created INTEGER NOT NULL,payload BLOB NOT NULL)");db.execSQL("INSERT INTO outbox(id,camera,created,payload) VALUES(?,?,?,?)",arrayOf(event,camera,System.currentTimeMillis(),sealed));db.version=2;db.close();queue=OfflineQueue(context,vault);assertEquals("event",queue.next()!!.kind);assertArrayEquals("version-two synthetic evidence".toByteArray(),queue.next()!!.payload);assertEquals(original,vault.read().toString());assertEquals(3,queue.readableDatabase.version)}

    @Test fun expiredActiveTemporalCheckpointCannotBeRecoveredForUpload(){val now=System.currentTimeMillis();val body="expired active synthetic images".toByteArray();assertTrue(queue.checkpoint(event,camera,body,now-86400_001,kind="pdv"));queue.close();queue=OfflineQueue(context,vault);assertTrue(queue.recover());assertNull(queue.next(now));assertEquals(1,queue.purgedTemporalCount());queue.readableDatabase.rawQuery("SELECT payload_sha256,purged_bytes,purged_reason FROM outbox WHERE id=?",arrayOf(event)).use {it.moveToFirst();assertEquals(Proof.sha(body),it.getString(0));assertEquals(body.size,it.getInt(1));assertEquals("retention_24h",it.getString(2))}}
    @Test fun temporalLargeBlobFitsExplicitBoundedCursorWindow(){val payload=ByteArray(3*1024*1024){(it%251).toByte()};assertTrue(queue.enqueue(event,camera,payload,kind="pdv"));assertArrayEquals(payload,queue.next()!!.payload)}

}

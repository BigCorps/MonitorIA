package cam.monitoria.agent

import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.runner.RunWith
import org.junit.Test
import org.junit.Assert.*
import org.json.JSONObject

/** Runner revokes notifications BEFORE starting instrumentation, so permission changes cannot kill a live test process. */
@RunWith(AndroidJUnit4::class)
class PermissionTest {
    @Test fun deniedNotificationNeverStartsCaptureOrBackendRequests(){
        val instrumentation=InstrumentationRegistry.getInstrumentation();val context=instrumentation.targetContext
        assertEquals(android.content.pm.PackageManager.PERMISSION_DENIED,context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS))
        val calls=java.util.concurrent.atomic.AtomicInteger(0)
        CameraService.testTransport={object:AgentTransport {
            override fun request(path:String,payload:JSONObject?):JSONObject {calls.incrementAndGet();error("permission_must_block_backend")}
            override fun upload(item:OfflineQueue.Item):JSONObject {calls.incrementAndGet();error("permission_must_block_upload")}
        }}
        try {
            instrumentation.runOnMainSync {context.startActivity(android.content.Intent(context,MainActivity::class.java).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))}
            Thread.sleep(300)
            // Queue two starts before callbacks: exercise reuse/pending start IDs, not just creation.
            instrumentation.runOnMainSync {repeat(2){context.startForegroundService(android.content.Intent(context,CameraService::class.java).setAction(CameraService.MANUAL_START_ACTION))}}
            Thread.sleep(6000)
            assertEquals(0,calls.get())
            assertFalse(context.getSystemService(android.app.ActivityManager::class.java).getRunningServices(Int.MAX_VALUE).any {it.service.className==CameraService::class.java.name})
            assertFalse(context.getSharedPreferences("ui",android.content.Context.MODE_PRIVATE).getBoolean("requested",false))
        }finally{CameraService.testTransport=null;context.stopService(android.content.Intent(context,CameraService::class.java))}
    }
}

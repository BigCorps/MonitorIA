package cam.monitoria.agent

import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.runner.RunWith
import org.junit.Test
import org.junit.Assert.*

/** Executed AFTER adb reboot + unlock, not a mock BOOT_COMPLETED broadcast. */
@RunWith(AndroidJUnit4::class)
class BootTest {
    @Test fun rebootPreservesQueueAndRequestsExplicitResume(){
        val context=InstrumentationRegistry.getInstrumentation().targetContext
        val prefs=context.getSharedPreferences("ui",android.content.Context.MODE_PRIVATE)
        val deadline=android.os.SystemClock.elapsedRealtime()+10_000
        while(prefs.getString("state",null)!="Equipamento reiniciado. Abra o MonitorIA para retomar." && android.os.SystemClock.elapsedRealtime()<deadline)Thread.sleep(200)
        assertFalse(prefs.getBoolean("requested",false))
        assertEquals("Equipamento reiniciado. Abra o MonitorIA para retomar.",prefs.getString("state",null))
        val vault=Vault(context);assertTrue(vault.read().getBoolean("syntheticUpgradeMarker"))
        OfflineQueue(context,vault).use {assertTrue(it.count()>0)}
        val notifications=context.getSystemService(android.app.NotificationManager::class.java).activeNotifications
        assertFalse(notifications.any {it.notification.flags and android.app.Notification.FLAG_FOREGROUND_SERVICE != 0})
    }
}

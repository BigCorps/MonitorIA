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
        val vaultBefore=Vault(context)
        val before=vaultBefore.read().getInt("syntheticPreRebootCount")
        val after=android.provider.Settings.Global.getInt(context.contentResolver,android.provider.Settings.Global.BOOT_COUNT)
        assertTrue("The OS must confirm an actual reboot",after>before)
        // A genuine user launch must also recover UI state if Android deferred BOOT_COMPLETED.
        InstrumentationRegistry.getInstrumentation().runOnMainSync {context.startActivity(android.content.Intent(context,MainActivity::class.java).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))}
        val prefs=context.getSharedPreferences("ui",android.content.Context.MODE_PRIVATE)
        val deadline=android.os.SystemClock.elapsedRealtime()+10_000
        while(prefs.getString("state",null)!=BootState.MESSAGE && android.os.SystemClock.elapsedRealtime()<deadline)Thread.sleep(200)
        assertFalse(prefs.getBoolean("requested",false))
        assertEquals(BootState.MESSAGE,prefs.getString("state",null))
        val vault=Vault(context);assertTrue(vault.read().getBoolean("syntheticUpgradeMarker"))
        OfflineQueue(context,vault).use {assertTrue(it.count()>0)}
        val notifications=context.getSystemService(android.app.NotificationManager::class.java).activeNotifications
        assertFalse(notifications.any {it.notification.flags and android.app.Notification.FLAG_FOREGROUND_SERVICE != 0})
    }
}

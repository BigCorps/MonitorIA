package cam.monitoria.agent

import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.runner.RunWith
import org.junit.Test
import org.junit.Assert.*

@RunWith(AndroidJUnit4::class)
class UpgradeTest {
    private val context=InstrumentationRegistry.getInstrumentation().targetContext
    @Test fun seed(){val vault=Vault(context);vault.write(vault.read().put("syntheticUpgradeMarker",true).put("syntheticPreRebootCount",android.provider.Settings.Global.getInt(context.contentResolver,android.provider.Settings.Global.BOOT_COUNT)));OfflineQueue(context,vault).use {assertTrue(it.enqueue("11111111-1111-4111-8111-111111111111","22222222-2222-4222-8222-222222222222","upgrade synthetic evidence".toByteArray()))}}
    @Test fun verify(){val vault=Vault(context);assertTrue(vault.read().getBoolean("syntheticUpgradeMarker"));OfflineQueue(context,vault).use {assertTrue(it.count()>0);assertArrayEquals("upgrade synthetic evidence".toByteArray(),it.next()!!.payload)}}
}

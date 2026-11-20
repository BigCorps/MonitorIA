package cam.monitoria.agent

import android.content.Context
import android.provider.Settings

/** BOOT_COMPLETED may be deferred by Android/MDM until the next user launch. */
object BootState {
    const val MESSAGE="Equipamento reiniciado. Abra a MonitorIA para retomar."
    fun changed(previous:Int,current:Int)=previous>=0 && current>=0 && previous!=current
    fun needsResume(previous:Int,current:Int,broadcast:Boolean)=changed(previous,current) || (broadcast && previous<0 && current>=0)
    /** Operator consent survives a power cut, but a deliberate pause disarms restart. */
    fun autoResumeAllowed(enabled:Boolean,armed:Boolean,hasPairing:Boolean,hasSource:Boolean):Boolean =
        enabled && armed && hasPairing && hasSource

    fun refresh(context:Context,broadcast:Boolean=false):Boolean {
        val count=runCatching {Settings.Global.getInt(context.contentResolver,Settings.Global.BOOT_COUNT)}.getOrDefault(-1)
        val prefs=context.getSharedPreferences("ui",Context.MODE_PRIVATE)
        val restarted=needsResume(prefs.getInt("bootCount",-1),count,broadcast)
        val edit=prefs.edit()
        if(count>=0)edit.putInt("bootCount",count)
        if(restarted)edit.putBoolean("requested",false).putString("state",MESSAGE).putLong("stateAt",System.currentTimeMillis())
        edit.apply()
        return restarted
    }
}

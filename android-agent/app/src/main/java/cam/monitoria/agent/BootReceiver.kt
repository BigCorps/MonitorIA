package cam.monitoria.agent

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager

/** Boot may resume only a previously active, explicitly opted-in installation.
 * No pairing, source replacement, or fiscal authorization can occur in a receiver.
 * The connected-device foreground service must still revalidate its server lease.
 */
class BootReceiver:BroadcastReceiver() {
    override fun onReceive(context:Context,intent:Intent) {
        if(intent.action!=Intent.ACTION_BOOT_COMPLETED)return
        val changed=BootState.refresh(context,broadcast=true)
        // A genuine BOOT_COMPLETED is sufficient in the PDV channel, even if
        // BOOT_COUNT was unavailable or the Activity already refreshed it.
        if(!changed && !BuildConfig.PDV_CHANNEL)return
        val manager=context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(android.app.NotificationChannel(
            CameraService.CHANNEL,"Monitoramento privado",NotificationManager.IMPORTANCE_LOW))
        val prefs=context.getSharedPreferences("ui",Context.MODE_PRIVATE)
        val saved=runCatching {Vault(context).read()}.getOrNull()
        val canResume=BootState.autoResumeAllowed(
            prefs.getBoolean("autoResumeEnabled",false),
            prefs.getBoolean("autoResumeArmed",false),
            saved?.has("agentId")==true,
            (saved?.optJSONObject("cameras")?.length()?:0)>0
        )
        val safeForThisVersion=FiscalMediaWorkPolicy.mayResumeAfterBoot(
            prefs.getBoolean("autoResumeEnabled",false),
            prefs.getBoolean("autoResumeArmed",false),
            prefs.getString("autoResumeApprovedVersion","").orEmpty(),
            BuildConfig.VERSION_NAME
        )
        val hasNotifications=context.checkSelfPermission(
            Manifest.permission.POST_NOTIFICATIONS)==PackageManager.PERMISSION_GRANTED
        if(canResume && safeForThisVersion && hasNotifications) {
            // Retain the prior opt-in across reboot. Supervisor may recover a
            // startup interrupted before CameraService reaches onStartCommand.
            if(BuildConfig.PDV_CHANNEL && prefs.getBoolean("processRecoveryEnabled",false) &&
                prefs.getBoolean("processRecoveryArmed",false) &&
                PdvUpgradeConsent.matches(prefs.getString("processRecoveryApprovedVersion","").orEmpty(),BuildConfig.VERSION_NAME)){
                runCatching {
                    check(prefs.edit().putBoolean("requested",true).commit())
                    RecoverySupervisorState.prepareBoot(context)
                    context.startForegroundService(Intent(context,RecoverySupervisorService::class.java))
                }
            }
            val started=runCatching {
                context.startForegroundService(Intent(context,CameraService::class.java)
                    .setAction(CameraService.BOOT_RESUME_ACTION))
            }.isSuccess
            if(started)return
        }
        // Android/MDM can prohibit background service starts. Do not claim success;
        // provide a one-tap manual fallback with no source or token in the notice.
        if(!hasNotifications)return
        val open=PendingIntent.getActivity(context,0,Intent(context,MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val message=if(canResume && safeForThisVersion)
            "A retomada automática foi bloqueada pelo Android. Toque para iniciar."
            else "Abra a MonitorIA para retomar o monitoramento autorizado."
        manager.notify(CameraService.ID,Notification.Builder(context,CameraService.CHANNEL)
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle("MonitorIA Agent Android aguardando retomada")
            .setContentText(message).setContentIntent(open).setAutoCancel(true).build())
    }
}

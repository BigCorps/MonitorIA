package cam.monitoria.agent

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager

/** Boot never silently claims monitoring or bypasses background-start/MDM restrictions. */
class BootReceiver:BroadcastReceiver(){
    override fun onReceive(context:Context,intent:Intent){
        if(intent.action!=Intent.ACTION_BOOT_COMPLETED)return
        val prefs=context.getSharedPreferences("ui",Context.MODE_PRIVATE)
        prefs.edit().putString("state","Equipamento reiniciado. Abra o MonitorIA para retomar.").putBoolean("requested",false).apply()
        if(context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED)return
        val manager=context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(android.app.NotificationChannel(CameraService.CHANNEL,"Monitoramento privado",NotificationManager.IMPORTANCE_LOW))
        val open=PendingIntent.getActivity(context,0,Intent(context,MainActivity::class.java),PendingIntent.FLAG_IMMUTABLE)
        manager.notify(CameraService.ID,Notification.Builder(context,CameraService.CHANNEL).setSmallIcon(android.R.drawable.ic_menu_view).setContentTitle("MonitorIA pausado após reinício").setContentText("Abra o aplicativo para retomar o piloto.").setContentIntent(open).setAutoCancel(true).build())
    }
}

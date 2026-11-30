package cam.monitoria.agent

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import java.io.File

/** Private filesystem IPC, not SharedPreferences multi-process caching.
 * The capture process is the only writer; no credentials or media leave it.
 * Atomic rename keeps readers from observing a partially written heartbeat.
 */
internal object RecoverySupervisorState {
    private fun file(c:Context,name:String)=File(c.noBackupFilesDir,"recovery-$name")
    private fun write(c:Context,name:String,value:String) {
        val dest=file(c,name)
        val tmp=file(c,"$name.tmp")
        tmp.writeText(value)
        check(tmp.renameTo(dest))
    }
    fun armed(c:Context):Boolean=BuildConfig.PDV_CHANNEL &&
        runCatching {PdvUpgradeConsent.matches(file(c,"armed").readText(),BuildConfig.VERSION_NAME)}.getOrDefault(false)
    fun arm(c:Context){write(c,"armed",BuildConfig.VERSION_NAME)}
    fun prepareBoot(c:Context){
        file(c,"pulse").delete();file(c,"supervisor-pulse").delete();arm(c)
    }
    fun disarm(c:Context){
        file(c,"armed").delete()
        runCatching {c.stopService(Intent(c,RecoverySupervisorService::class.java))}
    }
    data class Pulse(val pid:Int,val at:Long,val restartRequested:Boolean)
    fun pulse(c:Context,restartRequested:Boolean) {
        if(armed(c))runCatching {
            write(c,"pulse","${BuildConfig.VERSION_NAME}|${Process.myPid()}|${SystemClock.elapsedRealtime()}|${if(restartRequested)1 else 0}")
        }
    }
    fun supervisorPulse(c:Context){
        runCatching {write(c,"supervisor-pulse","${BuildConfig.VERSION_NAME}|${SystemClock.elapsedRealtime()}")}
    }
    fun supervisorAgeSeconds(c:Context):Long=runCatching {
        val v=file(c,"supervisor-pulse").readText().split('|')
        val at=v.getOrNull(1)?.toLongOrNull()?:return -1L
        val now=SystemClock.elapsedRealtime()
        if(v.firstOrNull()!=BuildConfig.VERSION_NAME || at>now)-1L else (now-at)/1000L
    }.getOrDefault(-1L)
    fun read(c:Context):Pulse?=runCatching {
        val v=file(c,"pulse").readText().split('|')
        if(v.size!=4 || v[0]!=BuildConfig.VERSION_NAME)return null
        Pulse(v[1].toInt(),v[2].toLong(),v[3]=="1")
    }.getOrNull()
}

/** Separate process/looper. Never starts an unpaired camera or bypasses
 * server authorization; the main service must obtain a fresh lease.
 * An Android force-stop or OEM/MDM background-start prohibition still
 * requires external device management. No arbitrary PID or remote shell.
 */
class RecoverySupervisorService:Service() {
    private val handler=Handler(Looper.getMainLooper())
    private var startedAt=0L
    private var nextAttempt=0L
    private var attempts=0
    private var healthySince=0L
    override fun onBind(intent:Intent?):IBinder?=null
    override fun onCreate(){
        super.onCreate()
        val manager=getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("monitoria.recovery","Recuperação MonitorIA",NotificationManager.IMPORTANCE_LOW))
        val open=PendingIntent.getActivity(this,0,Intent(this,MainActivity::class.java),PendingIntent.FLAG_IMMUTABLE)
        startForeground(211,Notification.Builder(this,"monitoria.recovery")
            .setSmallIcon(android.R.drawable.ic_menu_view).setContentTitle("MonitorIA • recuperação automática")
            .setContentText("Supervisor de monitoramento autorizado").setContentIntent(open).setOngoing(true).build(),
            android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
    }
    override fun onStartCommand(intent:Intent?,flags:Int,startId:Int):Int {
        if(!RecoverySupervisorState.armed(this)){stopSelf();return START_NOT_STICKY}
        if(startedAt==0L){startedAt=SystemClock.elapsedRealtime();handler.post(tick)}
        return START_STICKY
    }
    private val tick=object:Runnable{
        override fun run(){
            if(!RecoverySupervisorState.armed(this@RecoverySupervisorService)){stopSelf();return}
            try {
                val now=SystemClock.elapsedRealtime()
                RecoverySupervisorState.supervisorPulse(this@RecoverySupervisorService)
                val pulse=RecoverySupervisorState.read(this@RecoverySupervisorService)
                val fresh=pulse!=null && pulse.at<=now && now-pulse.at<45_000L
                if(fresh && pulse?.restartRequested!=true){
                    if(healthySince==0L)healthySince=now
                    if(now-healthySince>=600_000L){attempts=0;nextAttempt=0L}
                    return
                }
                healthySince=0L
                if(now-startedAt<45_000L || now<nextAttempt)return
                // Do not create a restart loop while the OS reports critical
                // temperature. The regular agent already protects resources.
                if(getSystemService(PowerManager::class.java).currentThermalStatus>=4)return
                attempts=(attempts+1).coerceAtMost(1000000)
                nextAttempt=now+maxOf(45_000L,ProcessRecoveryPolicy.retryDelayMs(attempts))
                if(!RecoverySupervisorState.armed(this@RecoverySupervisorService))return
                val running=getSystemService(ActivityManager::class.java).runningAppProcesses.orEmpty()
                val capture=running.firstOrNull {it.uid==Process.myUid() && it.processName==packageName &&
                    it.pid!=Process.myPid() && pulse?.pid==it.pid}
                // Never kill based on a stale, unrelated or unverified PID.
                if(capture!=null && pulse!=null && pulse.at<=now &&
                    (pulse.restartRequested || now-pulse.at>=45_000L)){
                    val newest=RecoverySupervisorState.read(this@RecoverySupervisorService)
                    if(newest==pulse && RecoverySupervisorState.armed(this@RecoverySupervisorService))
                        Process.killProcess(capture.pid)
                }else{
                    runCatching {startForegroundService(Intent(this@RecoverySupervisorService,CameraService::class.java)
                        .setAction(CameraService.SUPERVISOR_RESUME_ACTION))}
                }
            }catch(_:Exception){
                // Failure to inspect or restart cannot permanently stop retries.
            }finally{
                if(RecoverySupervisorState.armed(this@RecoverySupervisorService))handler.postDelayed(this,10_000L)
            }
        }
    }
    override fun onDestroy(){handler.removeCallbacksAndMessages(null);stopForeground(STOP_FOREGROUND_REMOVE);super.onDestroy()}
}

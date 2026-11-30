package cam.monitoria.agent

import android.Manifest
import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Debug
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import org.json.JSONObject
import java.time.Instant
import java.io.File
import java.time.ZoneId
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean

class CameraService:Service() {
    companion object {
        const val CHANNEL="monitoria.private.capture"
        const val ID=210
        const val BOOT_RESUME_ACTION="cam.monitoria.agent.RESUME_AUTHORIZED_BOOT"
        const val SUPERVISOR_RESUME_ACTION="cam.monitoria.agent.RESUME_SUPERVISOR"
        const val MANUAL_START_ACTION="cam.monitoria.agent.START_FROM_ACTIVITY"
        internal data class TestPdvState(
            val phase: PdvConnectivityGuard.Phase,
            val generation: Long,
            val failures: Int,
            val queueReady: Boolean,
            val leaseApplied: Boolean
        )
        @Volatile internal var testPdvObserver: ((TestPdvState) -> Unit)?=null
        @Volatile internal var testTransport:(()->AgentTransport)?=null
        private val pdvServiceWorkersOwned=AtomicBoolean(false)
    }
    private val main=Handler(Looper.getMainLooper())
    private fun pdvExecutor(name:String)=Executors.newSingleThreadExecutor { work ->
        Thread({
            Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
            work.run()
        },"monitoria-$name")
    }
    private val io=if(BuildConfig.PDV_CHANNEL)pdvExecutor("control") else Executors.newSingleThreadExecutor()
    private val videoIo=if(BuildConfig.PDV_CHANNEL)pdvExecutor("video") else Executors.newSingleThreadExecutor()
    private val fiscalCaptureIo=if(BuildConfig.PDV_CHANNEL)java.util.concurrent.ThreadPoolExecutor(
        1,1,0L,java.util.concurrent.TimeUnit.SECONDS,java.util.concurrent.SynchronousQueue(), { work ->
            Thread({
                Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
                work.run()
            },"monitoria-fiscal-capture")
        }
    ) else null
    private val videoBusy=AtomicBoolean(false)
    private var lastVideoPoll=0L
    private var lastVideoPrune:Long?=null
    private val videoProgress=VideoWorkProgress()
    @Volatile private var videoPauseUntil=0L
    private var videoRecoveryAttempts=0
    private var recoveryNotBefore=0L
    private var serviceStartedAt=0L
    private var lastSupervisorPulse=0L
    private val supervisorIo=if(BuildConfig.PDV_CHANNEL)pdvExecutor("supervisor-pulse") else null
    private val supervisorBusy=AtomicBoolean(false)
    private var lastSupervisorStartAttempt=0L
    @Volatile private var lastInternalFailure=""
    @Volatile private var lastMediaFailure=""
    @Volatile private var emergencyMode=false
    @Volatile private var remoteEconomy=false
    private var emergencySafeTicks=0
    private fun videoEnabled():Boolean {
        val p=getSharedPreferences("ui",MODE_PRIVATE)
        return p.getBoolean("videoPipelineEnabled",false) &&
            PdvUpgradeConsent.matches(p.getString("videoPipelineApprovedVersion","").orEmpty(),BuildConfig.VERSION_NAME)
    }
    private fun videoStage(stage:String){
        videoProgress.update(stage,SystemClock.elapsedRealtime())
    }
    private fun mayProcessVideo():Boolean {
        val configAt=lastConfig
        return !stopped && !resourcePause && !authorizationPause &&
            configAt>0 && SystemClock.elapsedRealtime()<configurationDeadline &&
            lastThermalLevel<=3 && (lastThermalLevel<3 || supervisedThermal) && videoEnabled() &&
            (!BuildConfig.PDV_CHANNEL || (pdvNetworkReady() && pdvSourceReady && !emergencyMode && SystemClock.elapsedRealtime()>=videoPauseUntil))
    }
    private val fiscalUploadIo=if(BuildConfig.PDV_CHANNEL)pdvExecutor("fiscal-upload") else null
    private val fiscalUploadBusy=AtomicBoolean(false)
    @Volatile private var fiscalUploadSince=0L
    @Volatile private var eventUploadSince=0L
    private val eventUploadIo=if(BuildConfig.PDV_CHANNEL)pdvExecutor("event-upload") else null
    private val eventUploadBusy=AtomicBoolean(false)
    private var lastEventUpload=0L
    private var lastFiscalUpload=0L
    private var saleVideoWorker:PdvSaleVideoWorker?=null
    private lateinit var eventVideoWorker:EventVideoWorker
    private lateinit var evidenceEnricher:AndroidEventEvidenceEnricher
    private data class EventEnrichment(val id:String,val expiresAt:Long,
                                       val result:CompletableFuture<ByteArray?>)
    private var eventEnrichment:EventEnrichment?=null // ordinary event upload executor only
    private val busy=AtomicBoolean(false)
    private val controlProgress=ControlLoopProgress()
    private val pdvNetwork=PdvConnectivityGuard()
    @Volatile private var pdvSourceReady=false
    @Volatile private var pdvQueueReady=false
    @Volatile private var pdvRestReason="startup"
    private val pendingFinalizations=java.util.concurrent.ConcurrentHashMap<Lane,Long>()
    @Volatile private var fiscalSamplingSince=0L
    @Volatile private var lastPdvQueueRetention=0L
    private var pdvLocalConfig=JSONObject() // main looper snapshot supplied by control
    private val pdvFinalizer=if(BuildConfig.PDV_CHANNEL)pdvExecutor("finalize") else null
    private data class QueueStats(val count:Long=0,val held:Long=0,val purged:Long=0,val oldestAge:Long=0)
    @Volatile private var pdvQueueStats=QueueStats()
    private var lastPdvState=""
    private var lastPdvStateAt=0L
    private fun refreshPdvQueueStats(){
        pdvQueueStats=QueueStats(queue.count(),queue.heldCount(),queue.purgedTemporalCount(),queue.oldestAge())
    }
    private fun pdvNetworkReady()=!BuildConfig.PDV_CHANNEL || pdvNetwork.mediaAllowed()
    private fun enterPdvNetworkRest(reason:String,epoch:Long,now:Long) {
        if(!BuildConfig.PDV_CHANNEL || !pdvNetwork.fail(epoch,now))return
        pdvRestReason=reason;pdvSourceReady=false;pdvQueueReady=false
        if(backend is Backend)Backend.cancelPdvNetworkPending()
        main.post {if(!stopped && !pdvNetworkReady()){
            lastConfig=0L
            if(lanes.isNotEmpty())stopLanes()
        }}
    }
    @Volatile private var lastHeartbeatAck=0L
    @Volatile private var lastEventAck=0L
    @Volatile private var consecutiveEventUploadFailures=0
    private fun controlStage(name:String)=controlProgress.enter(name,SystemClock.elapsedRealtime())
    private fun ageSeconds(at:Long):Long=if(at<=0L)-1L else
        ((SystemClock.elapsedRealtime()-at).coerceAtLeast(0L)/1000L)
    private val sessionIds=mutableMapOf<String,String>() // IO executor only
    private val cameraStatuses=java.util.concurrent.ConcurrentHashMap<String,JSONObject>()
    private val lanes=mutableMapOf<String,Lane>()
    private lateinit var vault:Vault;private lateinit var queue:OfflineQueue
    @Volatile private var backend:AgentTransport?=null
    @Volatile private var lastConfig=0L
    @Volatile private var configurationDeadline=0L
    private var lastPoll=0L;private var lastCpu=0L;private var lastTick=0L
    @Volatile private var resourcePause=false
    private var safeTicks=0;private var cpuHighWindows=0
    private var lastProtectionNotice=0L
    @Volatile private var lastThermalLevel=0
    @Volatile private var supervisedThermal=false
    @Volatile private var observedAgentCpuPercent=-1
    @Volatile private var lastAvailableRamBytes=0L
    @Volatile private var lastProcessMemory=0L
    private var networkRegistered=false
    private var ownsPdvWorkers=false
    private var pendingStart:Runnable?=null
    private var pendingStartSince=0L
    private var lastNetworkRecovery=0L
    private val networkRecoveryPosted=AtomicBoolean(false)
    private val networkCallback=object:ConnectivityManager.NetworkCallback(){
        override fun onAvailable(network:Network){scheduleNetworkRecovery()}
        override fun onLost(network:Network){scheduleNetworkRecovery()}
        // Android's validation is a hint only. A failed validation must not
        // prevent an authenticated probe (private networks may lack validation).
        private var validation:Pair<Network,Boolean>?=null
        override fun onCapabilitiesChanged(network:Network,capabilities:NetworkCapabilities){
            if(!BuildConfig.PDV_CHANNEL)return
            val next=network to capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
            val previous=validation;validation=next
            if(previous!=null && previous.first==network && previous.second!=next.second)scheduleNetworkRecovery()
        }
    }
    /** If Wi-Fi/Ethernet changes, throw away the bound socket and re-authorize
     * against the latest server lease before reopening RTMP/RTSP. This does
     * not alter the pinned publisher IP, camera identity or stream key.
     */
    private fun scheduleNetworkRecovery(){
        if(BuildConfig.PDV_CHANNEL && !networkRecoveryPosted.compareAndSet(false,true))return
        main.post {
            networkRecoveryPosted.set(false)
            if(stopped || lastTick==0L)return@post
            val now=SystemClock.elapsedRealtime()
            if(now-lastNetworkRecovery<1500)return@post
            lastNetworkRecovery=now
            if(BuildConfig.PDV_CHANNEL){
                pdvNetwork.networkChanged(now)
                pdvRestReason="network_changed";pdvSourceReady=false;pdvQueueReady=false
                if(backend is Backend)Backend.cancelPdvNetworkPending()
            }
            stopLanes()
            lastConfig=0L;lastPoll=0L
            runCatching {state("Rede mudou. Aguardando comunicação autorizada; fila preservada.")}
        }
    }
    private var resourcePauseReason:String?=null
    @Volatile private var authorizationPause=false
    @Volatile private var stopped=false
    private var configs=listOf<JSONObject>();private var maxCameras=1
    private class Lane(val fingerprint:String,val window:CaptureWindow,var source:CameraStream?,val ordinary:EventWindow,
        var mediaSlot:PdvMediaOwner.Slot?=null,var sourceStartedAt:Long=0L,
        var retryAt:Long=0,var failures:Int=0,@Volatile var generation:Int=0,var sourceError:String?=null,@Volatile var closing:Boolean=false,var healthySince:Long=0L)
    override fun onBind(intent:Intent?):IBinder?=null
    override fun onCreate(){
        super.onCreate();channel()
        // A startForegroundService request MUST be promoted even if enrollment is absent;
        // promote immediately, then fail closed/stop in onStartCommand. No camera runs before authorization.
        startForeground(ID,notification("Preparando verificação do piloto…"),android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        if(BuildConfig.PDV_CHANNEL){
            ownsPdvWorkers=pdvServiceWorkersOwned.compareAndSet(false,true)
            if(!ownsPdvWorkers)return
        }
        initialize()
    }

    private fun initialize(){
        vault=Vault(this);queue=OfflineQueue(this,vault)
        if(BuildConfig.PDV_CHANNEL){
            recoverInterruptedCommand()
            remoteEconomy=remoteRecoveryEnabled() && getSharedPreferences("ui",MODE_PRIVATE).getBoolean("remoteEconomy",false)
        }
        if(!BuildConfig.PDV_CHANNEL && !queue.recover()){resourcePause=true;resourcePauseReason="queue_recovery"}
        if(BuildConfig.PDV_CHANNEL)saleVideoWorker=PdvSaleVideoWorker(File(noBackupFilesDir,"sale-mp4-work"))
        eventVideoWorker=EventVideoWorker(File(noBackupFilesDir,"event-mp4-work"))
        evidenceEnricher=AndroidEventEvidenceEnricher(File(noBackupFilesDir,"video-ring"))
        runCatching {val state=vault.read();backend=if(BuildConfig.DEBUG && testTransport!=null)testTransport!!.invoke() else if(state.has("agentId"))Backend(state) else null}
        // This debug scenario supplies its own WAN. Android's real default
        // network does not describe that synthetic transport.
        if(BuildConfig.DEBUG && testPdvObserver!=null && testTransport!=null)return
        runCatching {
            val request=NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET).build()
            val manager=getSystemService(ConnectivityManager::class.java)
            if(BuildConfig.PDV_CHANNEL)manager.registerDefaultNetworkCallback(networkCallback)
            else manager.registerNetworkCallback(request,networkCallback)
            networkRegistered=true
        }
    }
    private fun channel(){getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel(CHANNEL,"Monitoramento privado",NotificationManager.IMPORTANCE_LOW))}
    private fun notification(text:String):Notification {
        val open=PendingIntent.getActivity(this,0,Intent(this,MainActivity::class.java),PendingIntent.FLAG_IMMUTABLE)
        val stop=PendingIntent.getService(this,1,Intent(this,CameraService::class.java).setAction("pause"),PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this,CHANNEL).setSmallIcon(android.R.drawable.ic_menu_view).setContentTitle("MonitorIA Agent Android").setContentText(text).setContentIntent(open).setOngoing(true).addAction(Notification.Action.Builder(null,"Pausar",stop).build()).build()
    }
    override fun onStartCommand(intent:Intent?,flags:Int,startId:Int):Int {
        // Every startForegroundService request needs promotion, even on an existing
        // instance or when rejected. onCreate alone cannot acknowledge later starts.
        startForeground(ID,notification("Verificando solicitação do piloto…"),android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        pendingStart?.let {main.removeCallbacks(it)}
        if(BuildConfig.PDV_CHANNEL && !ownsPdvWorkers){
            if(pdvServiceWorkersOwned.compareAndSet(false,true)){
                ownsPdvWorkers=true
                initialize()
            }else{
                val now=SystemClock.elapsedRealtime()
                if(pendingStartSince==0L)pendingStartSince=now
                if(intent?.action=="pause" || now-pendingStartSince>=25_000L)stopSelfResult(startId)
                else {
                    pendingStart=Runnable {onStartCommand(intent,flags,startId)}
                    main.postDelayed(checkNotNull(pendingStart),2_000L)
                }
                return START_NOT_STICKY
            }
        }
        pendingStart=null;pendingStartSince=0L
        val prefs=getSharedPreferences("ui",MODE_PRIVATE)
        if(intent?.action=="pause"){
            if(BuildConfig.PDV_CHANNEL)RecoverySupervisorState.disarm(this)
            prefs.edit().putBoolean("autoResumeArmed",false)
                .putBoolean("processRecoveryArmed",false).commit()
            stopSelfResult(startId);return START_NOT_STICKY
        }
        // A null intent is only a recovery request from Android, not consent.
        val processRestart=intent==null || (BuildConfig.PDV_CHANNEL && intent.action==SUPERVISOR_RESUME_ACTION)
        if(!processRestart && intent?.action!=MANUAL_START_ACTION &&
            intent?.action!=BOOT_RESUME_ACTION){
            stopSelfResult(startId);return START_NOT_STICKY
        }
        // A repeated supervisor start must not reset or postpone a healthy service.
        if(processRestart && BuildConfig.PDV_CHANNEL && lastTick>0L)
            return if(RecoverySupervisorState.armed(this))START_STICKY else START_NOT_STICKY
        if(processRestart){
            val saved=runCatching {vault.read()}.getOrNull()
            val allowed=ProcessRecoveryPolicy.allowed(
                prefs.getBoolean("processRecoveryEnabled",false),
                prefs.getBoolean("processRecoveryArmed",false),
                prefs.getBoolean("requested",false),
                prefs.getString("processRecoveryApprovedVersion","").orEmpty(),
                BuildConfig.VERSION_NAME,saved?.has("agentId")==true,
                (saved?.optJSONObject("cameras")?.length()?:0)>0)
            // A supervisor start must correspond to a durable, version-scoped opt-in.
            val authorized=allowed && (!BuildConfig.PDV_CHANNEL || RecoverySupervisorState.armed(this))
            val now=SystemClock.elapsedRealtime()
            val previous=prefs.getLong("processRecoveryWindow",-1L)
            val count=prefs.getInt("processRecoveryAttempts",0)
            val attempt=if(authorized) {
                if(BuildConfig.PDV_CHANNEL)ProcessRecoveryPolicy.nextContinuousAttempt(now,previous,count)
                else ProcessRecoveryPolicy.nextAttempt(now,previous,count)
            } else null
            if(attempt!=null && BuildConfig.PDV_CHANNEL)
                recoveryNotBefore=now+ProcessRecoveryPolicy.retryDelayMs(attempt.count)
            if(attempt==null || !prefs.edit()
                    .putLong("processRecoveryWindow",attempt.windowStartedAt)
                    .putInt("processRecoveryAttempts",attempt.count).commit()){
                if(!BuildConfig.PDV_CHANNEL) prefs.edit().putBoolean("processRecoveryArmed",false).apply()
                stopSelfResult(startId);return START_NOT_STICKY
            }
        }
        if(intent?.action==BOOT_RESUME_ACTION){
            val saved=runCatching {vault.read()}.getOrNull()
            val allowed=BootState.autoResumeAllowed(
                prefs.getBoolean("autoResumeEnabled",false),
                prefs.getBoolean("autoResumeArmed",false),
                saved?.has("agentId")==true,
                (saved?.optJSONObject("cameras")?.length()?:0)>0)
            val safe=FiscalMediaWorkPolicy.mayResumeAfterBoot(
                prefs.getBoolean("autoResumeEnabled",false),
                prefs.getBoolean("autoResumeArmed",false),
                prefs.getString("autoResumeApprovedVersion","").orEmpty(),
                BuildConfig.VERSION_NAME)
            if(!allowed || !safe){stopSelfResult(startId);return START_NOT_STICKY}
        }
        if(checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED||backend==null){stopSelfResult(startId);return START_NOT_STICKY}
        startForeground(ID,notification("Validando autorização e câmeras…"),android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        val recoveryEnabled=prefs.getBoolean("processRecoveryEnabled",false) &&
            PdvUpgradeConsent.matches(prefs.getString("processRecoveryApprovedVersion","").orEmpty(),BuildConfig.VERSION_NAME)
        val edit=prefs.edit().putBoolean("requested",true)
            .putBoolean("processRecoveryArmed",recoveryEnabled)
        if(!processRestart)edit.putLong("processRecoveryWindow",-1L).putInt("processRecoveryAttempts",0)
        // Do not ask Android to recreate a service without a durable approval.
        val persisted=edit.commit()
        if(BuildConfig.PDV_CHANNEL && recoveryEnabled && persisted){
            runCatching {
                if(!processRestart)RecoverySupervisorState.arm(this)
                RecoverySupervisorState.pulse(this,false)
                startForegroundService(Intent(this,RecoverySupervisorService::class.java))
            }.onFailure {lastInternalFailure="supervisor_start_failed"}
        }
        if(lastTick==0L){serviceStartedAt=SystemClock.elapsedRealtime();lastTick=serviceStartedAt;lastCpu=Process.getElapsedCpuTime();main.post(tick)}
        return if(recoveryEnabled && persisted) START_STICKY else START_NOT_STICKY
    }
    private fun state(message:String){
        if(stopped)return
        val now=SystemClock.elapsedRealtime()
        val stats=if(BuildConfig.PDV_CHANNEL)pdvQueueStats else QueueStats(count=queue.count(),purged=queue.purgedTemporalCount())
        val text=if(stats.purged>0)message+" • ${stats.purged} sequência(s) com imagens expiradas após 24h; recibos locais preservados por 7 dias." else message
        if(BuildConfig.PDV_CHANNEL && lastPdvState==text && now-lastPdvStateAt<30000L)return
        lastPdvState=text;lastPdvStateAt=now
        getSharedPreferences("ui",MODE_PRIVATE).edit().putString("state",text).putLong("stateAt",System.currentTimeMillis()).putLong("queued",stats.count).apply()
        getSystemService(NotificationManager::class.java).notify(ID,notification(text))
    }
    private val tick=object:Runnable { override fun run(){
        if(stopped)return
        var stage="recuperação da fila"
        try {
        // Never run SQLite maintenance on the UI / RTMP control thread.
        // The IO poll already performs the bounded retention pass.
        val now=SystemClock.elapsedRealtime()
        if(BuildConfig.PDV_CHANNEL)lastThermalLevel=getSystemService(PowerManager::class.java).currentThermalStatus
        if(BuildConfig.PDV_CHANNEL && now-lastSupervisorPulse>=5_000L && supervisorBusy.compareAndSet(false,true)){
            val internalStall=when {
                PdvMediaOwner.stalled(now)->"media_lifecycle_stalled"
                pendingFinalizations.values.any {now-it>90_000L}->"event_finalize_stalled"
                fiscalSamplingSince.let {it>0L && now-it>90_000L}->"fiscal_capture_stalled"
                PdvConnectivityGuard.workStalled(fiscalUploadSince,now,240_000L)->"fiscal_upload_stalled"
                PdvConnectivityGuard.workStalled(eventUploadSince,now,240_000L)->"event_upload_stalled"
                busy.get() && controlProgress.ageMs(now)>240_000L->"control_stalled"
                videoBusy.get() && videoProgress.ageMs(now)>300_000L->"video_stalled"
                else->null
            }
            if(internalStall!=null)lastInternalFailure=internalStall
            lastSupervisorPulse=now
            supervisorIo!!.execute {
                try {
                    if(!stopped && RecoverySupervisorState.armed(this@CameraService)){
                        RecoverySupervisorState.pulse(this@CameraService,lastThermalLevel<4 && internalStall!=null)
                        val supervisorAge=RecoverySupervisorState.supervisorAgeSeconds(this@CameraService)
                        if((supervisorAge<0L || supervisorAge>45L) && now-lastSupervisorStartAttempt>=60_000L){
                            lastSupervisorStartAttempt=now
                            runCatching {startForegroundService(Intent(this@CameraService,RecoverySupervisorService::class.java))}
                                .onFailure {lastInternalFailure="supervisor_start_failed"}
                        }
                    }
                } finally {supervisorBusy.set(false)}
            }
        }
        if(BuildConfig.PDV_CHANNEL && now<recoveryNotBefore){
            state("Recuperação automática agendada. Aguardando intervalo seguro; fila preservada.")
            return
        }
        // Protect the checkout while the cloud is unreachable. Do not query
        // SQLite, poll storage, assemble video, or repeatedly recreate codecs.
        // The supervisor still gets a pulse; loss of Internet is not a crash.
        if(BuildConfig.PDV_CHANNEL){
            if(pdvNetworkReady() && lastHeartbeatAck>0L && now-lastHeartbeatAck>=90_000L)
                enterPdvNetworkRest("heartbeat_stale",pdvNetwork.snapshot().generation,now)
            if(!pdvNetworkReady()){
                if(lanes.isNotEmpty())stopLanes()
                lastTick=now;lastCpu=Process.getElapsedCpuTime()
                if(busy.get() && controlProgress.requestRecovery(now) && backend is Backend)Backend.cancelControlPending()
                state(if(pdvNetwork.snapshot().phase==PdvConnectivityGuard.Phase.VERIFYING)
                    "Conexão em validação. Caixa protegido; mídia pausada."
                    else "Proteção do caixa: aguardando rede/servidor. Captura e vídeo pausados; fila preservada.")
                if(!busy.get() && pdvNetwork.canProbe(now)){lastPoll=now;work()}
                // The ring is closed. Only rare retention cleanup may run in rest.
                if(now-serviceStartedAt>=600_000L && lastThermalLevel<4)scheduleVideoWork(now)
                return
            }
        }
        val cpu=Process.getElapsedCpuTime();val elapsed=(now-lastTick).coerceAtLeast(1)
        stage="proteção de recursos"
        val cpuPercent=ResourceBudget.cpuPercent(cpu-lastCpu,elapsed);lastCpu=cpu;lastTick=now
        val pss=if(BuildConfig.PDV_CHANNEL)lastProcessMemory else Debug.getPss()*1024L
        val thermal=if(BuildConfig.PDV_CHANNEL)lastThermalLevel else getSystemService(PowerManager::class.java).currentThermalStatus
        val memory=ActivityManager.MemoryInfo().also {getSystemService(ActivityManager::class.java).getMemoryInfo(it)}
        // Consent is per installation, OFF by default. Android itself still
        // controls device throttling; this never changes the OS thermal HAL.
        val allowSevere=getSharedPreferences("ui",MODE_PRIVATE)
            .getBoolean("thermalSupervisedPilot",false)
        lastThermalLevel=thermal
        supervisedThermal=(thermal==3 && allowSevere)
        observedAgentCpuPercent=if(cpuPercent.isFinite())cpuPercent.coerceIn(0.0,1000.0).toInt() else -1
        lastAvailableRamBytes=memory.availMem
        val reason=ResourceBudget.pauseReason(filesDir.usableSpace,pss,thermal,cpuPercent,
            if(BuildConfig.PDV_CHANNEL)pdvQueueStats.oldestAge else queue.oldestAge(),memory.totalMem,memory.availMem,
            allowSupervisedSevere=allowSevere)
        // Preserve image capture during transient pressure; never bypass the
        // Android critical thermal limit, disk/RAM floor or queue protection.
        if(BuildConfig.PDV_CHANNEL){
            if(!remoteRecoveryEnabled())remoteEconomy=false
            // Conservative heavy-media limits for a payment terminal only.
            val pressure=remoteEconomy || thermal>=3 ||
                cpuPercent>55 || memory.availMem<512L*1024*1024
            if(pressure){emergencyMode=true;emergencySafeTicks=0}
            else if(emergencyMode && ++emergencySafeTicks>=30)emergencyMode=false
        }
        cpuHighWindows=if(reason=="cpu") (cpuHighWindows+1).coerceAtMost(CapturePausePolicy.REQUIRED_CPU_WINDOWS) else 0
        if(CapturePausePolicy.shouldPause(reason,cpuHighWindows)){
            val detail=when(reason){
                "cpu" -> "CPU elevada por vários ciclos (${cpuPercent.toInt()}% de um núcleo)"
                "disk" -> "espaço livre insuficiente"
                "ram" -> "memória livre insuficiente para o PDV"
                "process_memory" -> "memória usada pelo Agent acima do limite"
                "thermal" -> "estado térmico do Android $thermal; captura protegida"
                "queue" -> "evidências antigas na fila"
                else -> "proteção de recursos"
            }
            if(!resourcePause || resourcePauseReason!=reason)
                state("Cobertura pausada: $detail. Fila preservada.")
            resourcePause=true;resourcePauseReason=reason;safeTicks=0;stopLanes()
        }else if(resourcePause){
            // Require consecutive truly safe windows to restart a source.
            if(reason!=null)safeTicks=0
            else if(++safeTicks>=30){
                resourcePause=false;resourcePauseReason=null;safeTicks=0
            }
        }
        stage="autorização e vídeo"
        val lease=lastConfig>0 && now<configurationDeadline
        if(!lease || authorizationPause){stopLanes();state(if(authorizationPause)"Autorização suspensa. Fila preservada." else "Aguardando configuração autorizada. Fila preservada.")}
        if(lease&&!resourcePause&&!authorizationPause){
            if(BuildConfig.PDV_CHANNEL){
                if(pdvQueueReady && pendingFinalizations.isEmpty())reconcile(now)
                else state("Aguardando finalização segura da fila. Captura pausada; dados preservados.")
            }else if(lanes.isEmpty()&&!queue.recover()){
                resourcePause=true;resourcePauseReason="queue_recovery"
                state("Fila protegida indisponível. Captura pausada; dados preservados.")
            }else reconcile(now)
        }
        if(lease&&resourcePause&&!authorizationPause&&now-lastProtectionNotice>10_000){
            val detail=when(resourcePauseReason){
                "queue_recovery"->"Fila local protegida não recuperada"
                "thermal"->"Proteção térmica do Android: estado $thermal"
                "cpu"->"CPU do Agent acima do limite; reduzindo carga"
                "disk"->"Espaço livre insuficiente"
                "ram"->"RAM disponível insuficiente"
                "process_memory"->"Memória do Agent elevada"
                "queue"->"Fila de evidências com retenção vencida"
                else->"Proteção de recursos do PDV"
            }
            state("$detail. Monitoramento pausado; fila preservada.")
            lastProtectionNotice=now
        }
        if(busy.get() && controlProgress.requestRecovery(now)){
            if(backend is Backend)Backend.cancelControlPending()
            state("Controle do Agent sem progresso. Tentando recuperar a conexão; fila preservada.")
        }
        if(!busy.get() && now-lastPoll>=20_000){lastPoll=now;work()}
        if(lease && !authorizationPause && pdvNetworkReady() && (!BuildConfig.PDV_CHANNEL || thermal<4)){
            if(now-lastFiscalUpload>=5_000L){lastFiscalUpload=now;uploadFiscal()}
            if(now-lastEventUpload>=10_000L){lastEventUpload=now;uploadEvents()}
        }
        // Fiscal MP4 encoding/assembly must never stall heartbeat or JPEG outbox.
        // The SK210 is a payment terminal. After each APK update, video
        // processing requires an approval applicable to this installation.
        // PDV pauses a stalled video worker temporarily; the supervisor can
        // recover it without revoking the operator’s version-scoped consent.
        if(videoBusy.get() && videoEnabled() && videoProgress.stalled(now)) {
            if(BuildConfig.PDV_CHANNEL){
                if(now>=videoPauseUntil){
                    videoRecoveryAttempts=(videoRecoveryAttempts+1).coerceAtMost(1000000)
                    videoPauseUntil=now+maxOf(30_000L,ProcessRecoveryPolicy.retryDelayMs(videoRecoveryAttempts))
                    lastInternalFailure="video_stage_timeout"
                    state("Vídeo temporariamente em recuperação; fotos e fila preservadas.")
                }
            }else{
                getSharedPreferences("ui",MODE_PRIVATE).edit().putBoolean("videoPipelineEnabled",false).apply()
                state("Vídeos pausados por proteção de desempenho. Fotos e fila preservadas.")
            }
        }else if(BuildConfig.PDV_CHANNEL && !videoBusy.get() && now>=videoPauseUntil && videoProgress.name()=="cycle_complete"){
            videoRecoveryAttempts=0
        }
        if(BuildConfig.PDV_CHANNEL && now-serviceStartedAt>=600_000L &&
            lastHeartbeatAck>0 && now-lastHeartbeatAck<60_000L &&
            lanes.values.any {it.ordinary.lastProcessedFrame>0 && now-it.ordinary.lastProcessedFrame<15_000L}){
            val prefs=getSharedPreferences("ui",MODE_PRIVATE)
            if(prefs.getInt("processRecoveryAttempts",0)>0)
                prefs.edit().putLong("processRecoveryWindow",-1L).putInt("processRecoveryAttempts",0).apply()
        }
        scheduleVideoWork(now)
        } catch(_:Exception) {
            // Never leave an indefinitely stale "Validando autorização..." banner.
            // Preserve the durable outbox and release only the affected capture.
            runCatching {stopLanes()}
            lastInternalFailure="capture_tick_failure"
            val reason="Falha interna no estágio $stage. Captura pausada; fila preservada."
            runCatching {state(reason)}.onFailure {
                getSharedPreferences("ui",MODE_PRIVATE).edit()
                    .putString("state",reason).putLong("stateAt",System.currentTimeMillis()).apply()
            }
        } finally {
            if(BuildConfig.DEBUG && BuildConfig.PDV_CHANNEL){
                testPdvObserver?.let {observe->
                    val snapshot=pdvNetwork.snapshot()
                    observe(TestPdvState(snapshot.phase,snapshot.generation,snapshot.failures,
                        pdvQueueReady,lastConfig>0L && SystemClock.elapsedRealtime()<configurationDeadline))
                }
            }
            if(!stopped)main.postDelayed(this,2000)
        }
    }}
    private fun scheduled(config:JSONObject):Boolean {
        val schedule=config.optJSONObject("monitoringSchedule") ?: return false
        if(schedule.optString("mode")=="always")return true
        if(schedule.optString("mode")!="weekly")return false
        // significant_only outside hours requires a different detector contract; fail closed for this pilot.
        val date=Instant.now().atZone(ZoneId.of(config.optString("timezone","America/Sao_Paulo")))
        val minute=date.hour*60+date.minute;val windows=schedule.optJSONArray("weekly") ?: return false
        for(i in 0 until windows.length()) {val w=windows.getJSONObject(i);if(w.optInt("day")!=date.dayOfWeek.value%7)continue
            fun minutes(text:String):Int {val parts=text.split(":");return parts[0].toInt()*60+parts[1].toInt()}
            val start=minutes(w.getString("start"));val end=minutes(w.getString("end"));if(end>start&&minute in start until end)return true
        };return false
    }
    private fun reconcile(now:Long){
        val saved=if(BuildConfig.PDV_CHANNEL)pdvLocalConfig else vault.read()
        val local=saved.optJSONObject("cameras") ?: JSONObject()
        val rtmpPeers=saved.optJSONObject("rtmpPeers") ?: JSONObject()
        val eligible=configs.take(maxCameras).filter {it.optBoolean("monitoringEnabled")&&it.optBoolean("monitoringAllowed")&&it.has("captureSessionId")&&scheduled(it)&&
            (it.optString("captureEndsAt").isBlank() || it.optString("captureEndsAt")=="null" || Instant.parse(it.getString("captureEndsAt")).isAfter(Instant.now()))}
        val ids=eligible.map {it.getString("id")}.toSet()
        for(id in lanes.keys.toList())if(id !in ids){lanes.remove(id)?.let {closeLane(it,now)}}
        if(BuildConfig.PDV_CHANNEL && pendingFinalizations.isNotEmpty())return
        for(config in eligible){val id=config.getString("id");val url=local.optString(id);if(url.isBlank())continue
            val peer=rtmpPeers.optString(id)
            val rtmp=if(url.startsWith("rtmp://") && peer.isNotBlank())runCatching{
                RtmpLocalBinding.parse(url,peer)
            }.getOrNull() else null
            val playback=if(!BuildConfig.PDV_CHANNEL && peer.isBlank())RtmpPlaybackTarget.parse(url) else null
            if(rtmp==null && playback==null && !LocalCameraAddress.valid(url))continue
            // Camera status changes every time real frames start/stop. It is
            // telemetry, NOT a capture configuration revision. Never close
            // the RTMP publish port when status flips online/offline.
            val pdv=BuildConfig.PDV_CHANNEL && PdvCapturePolicy.valid(config,System.currentTimeMillis())
            val recordingAllowed = pdv || config.optBoolean("clipEnabled")
            val fingerprint=CameraConfigFingerprint.from(config,url,peer,independentFiscal=true)+"|$recordingAllowed"
            var lane=lanes[id]
            if(lane!=null&&lane.fingerprint!=fingerprint){
                lanes.remove(id);closeLane(lane,now);lane=null
                if(BuildConfig.PDV_CHANNEL && pendingFinalizations.isNotEmpty())return
            }
            if(lane==null){
                fun persist(kind:String,payload:JSONObject,finalized:Boolean):Boolean = try {
                    val key=if(kind=="pdv")payload.getJSONObject("sequence").getString("sessionId") else payload.getString("eventId")
                    val bytes=payload.toString().toByteArray()
                    val ok=if(finalized)queue.enqueue(key,id,bytes,kind=kind) else queue.checkpoint(key,id,bytes,kind=kind)
                    if(!ok && kind=="event")main.post {resourcePause=true;state("Fila cheia. Captura pausada; evidências preservadas.")}
                    ok
                } catch(_:Exception){if(kind=="event")main.post {resourcePause=true};false}
                val ordinary=EventWindow(config,{persist("event",it,true)},{persist("event",it,false)})
                val window=fiscalCaptureIo?.let { executor ->
                    val trackedExecutor=java.util.concurrent.Executor { task ->
                        executor.execute {
                            fiscalSamplingSince=SystemClock.elapsedRealtime()
                            try { task.run() } finally { fiscalSamplingSince=0L }
                        }
                    }
                    CombinedCaptureWindow(ordinary,trackedExecutor,{!stopped && pdvNetworkReady() && !resourcePause && !authorizationPause && !supervisedThermal && !emergencyMode}) { fiscalConfig ->
                        PdvTemporalWindow(fiscalConfig,{persist("pdv",it,true)},{persist("pdv",it,false)}) { mono ->
                            vault.reservePdvWindow(mono,getSharedPreferences("ui",MODE_PRIVATE).getInt("bootCount",-1))
                        }
                    }
                } ?: ordinary
                lane=Lane(fingerprint,window,null,ordinary);lanes[id]=lane
            }
            lane.window.refresh(config)
            val detectorStalled=BuildConfig.PDV_CHANNEL && lane.source?.lastFrame?.let {it>0 && now-it<15_000L}==true &&
                lane.sourceStartedAt>0 && now-maxOf(lane.sourceStartedAt,lane.ordinary.lastProcessedFrame)>25_000L
            val stalledStage=if(BuildConfig.PDV_CHANNEL)lane.source?.stalledStage(now) else null
            if(stalledStage!=null || detectorStalled)lastMediaFailure=stalledStage?:"detector_stalled"
            if(stalledStage!=null || detectorStalled || lane.source?.stalled(now)==true || lane.source?.excessiveFrameRate()==true){disconnect(id,now)}
            if(BuildConfig.PDV_CHANNEL){
                val fresh=lane.source?.lastFrame?.let {it>0L && now-it<15000L}==true
                if(fresh){if(lane.healthySince==0L)lane.healthySince=now
                    if(now-lane.healthySince>=60000L)lane.failures=0
                }else lane.healthySince=0L
            }
            if(lane.source==null && lane.mediaSlot==null && !lane.closing && now>=lane.retryAt){
                val slot=if(BuildConfig.PDV_CHANNEL)PdvMediaOwner.reserve()?:continue else null
                val owner=if(slot==null)main else PdvMediaOwner.handler
                val current=lane;current.generation++;val generation=current.generation
                current.mediaSlot=slot
                current.sourceStartedAt=now
                val failurePosted=AtomicBoolean(false)
                val onError:()->Unit={
                    if(!BuildConfig.PDV_CHANNEL || failurePosted.compareAndSet(false,true))main.post {
                        if(lanes[id]===current && current.generation==generation)
                            disconnect(id,SystemClock.elapsedRealtime())
                    }
                }
                val stillCurrent={ !BuildConfig.PDV_CHANNEL || (!stopped && pdvNetworkReady() && !authorizationPause &&
                    !resourcePause && SystemClock.elapsedRealtime()<configurationDeadline &&
                    current.generation==generation && !current.closing) }
                val onSample:(android.graphics.Bitmap,Long)->Unit={bitmap,time->
                    if(stillCurrent())current.window.sample(bitmap,time) else bitmap.recycle()
                }
                val onTimestamp:(Long,Long)->Unit={mono,pts->if(stillCurrent())current.window.sourceTimestamp(mono,pts)}
                val canSample:(Long)->Boolean={mono->stillCurrent() && current.window.maySample(mono)}
                val canRecord={ !BuildConfig.PDV_CHANNEL || (stillCurrent() && !emergencyMode && !supervisedThermal) }
                val ring=if(recordingAllowed)File(noBackupFilesDir,"video-ring/$id") else null
                val open={
                    if(!stillCurrent()){
                        onError()
                    }else try {
                        val source=if(rtmp!=null || playback!=null)
                            RtmpCamera(this,rtmp,onSample,onError,
                                sampleIntervalMs=current.window.intervalMs,
                                onSampleTimestamp=onTimestamp,shouldSample=canSample,videoRoot=ring,playback=playback,owner=owner,shouldRecord=canRecord)
                        else RtspCamera(this,url,onSample,onError,
                                sampleIntervalMs=current.window.intervalMs,
                                onSampleTimestamp=onTimestamp,shouldSample=canSample,videoRoot=ring,owner=owner,shouldRecord=canRecord)
                        if(slot==null)current.source=source
                        else {
                            slot.source=source
                            main.post {
                                if(stillCurrent() && lanes[id]===current){
                                    current.source=source
                                    PdvMediaOwner.opened(slot)
                                }else if(lanes[id]===current && current.generation==generation){
                                    disconnect(id,SystemClock.elapsedRealtime())
                                }
                            }
                        }
                    }catch(error:Exception){
                        if(slot!=null && error is PdvMediaCleanupIncomplete)slot.cleanupIncomplete=true
                        val category=when {
                            error is java.net.BindException -> "Porta RTMP em uso por outro receptor."
                            error.message=="local_receiver_ip_changed" ->
                                "O IP local do SK210 mudou. Confirme a rede Wi-Fi/Ethernet e o destino RTMP salvo."
                            error.message=="local_receiver_network_missing" ->
                                "Wi-Fi/Ethernet local indisponível. Receptor aguarda a rede voltar."
                            else -> "Receptor de vídeo não iniciou. Confira rede, autorização e recursos do PDV."
                        }
                        main.post {
                            if(lanes[id]===current && current.generation==generation){
                                current.sourceError=category
                                disconnect(id,SystemClock.elapsedRealtime())
                            }
                        }
                    }
                }
                if(slot==null)open() else owner.post {open()}
            }
        }
        for(config in configs){val id=config.getString("id");val live=lanes[id]?.source
            val real=live?.lastFrame?.let {it>0&&now-it<15_000}==true
            val detectorHealthy=lanes[id]?.ordinary?.lastProcessedFrame?.let {it>0 && now-it<15_000L}==true
            val monitoringHealthy=real && (!BuildConfig.PDV_CHANNEL || detectorHealthy)
            cameraStatuses[id]=JSONObject().put("status",if(monitoringHealthy)"online" else "offline").put("metadata",JSONObject().put("continuousMonitoring",monitoringHealthy).put("sourceProtocol",when {
                rtmpPeers.has(id) -> "rtmp_local"
                RtmpPlaybackTarget.parse(local.optString(id))!=null -> "rtmp_pull"
                else -> "rtsp_local"
            }).put("captureMode",if(lanes[id]?.window is CombinedCaptureWindow && PdvCapturePolicy.valid(config,System.currentTimeMillis()))"pdv_temporal" else "ordinary").put("temporalSampleIntervalMs",lanes[id]?.window?.intervalMs?:1000).put("temporalTimingVerified",false).put("temporalCoverageState",lanes[id]?.window?.coverageState?:"paused").put("framesObserved",live?.framesObserved?:0).put("detectorHealthy",detectorHealthy).put("detectorProcessedFrames",lanes[id]?.ordinary?.processedFrames?:0).put("detectorAgeSeconds",ageSeconds(lanes[id]?.ordinary?.lastProcessedFrame?:0L)).put("videoRecorderState",live?.videoState()?:"offline").put("activeProfileVersion",config.optInt("activeProfileVersion")).put("planCode",config.optString("plan")))
        }
        val healthy=lanes.values.count {lane->lane.source?.lastFrame?.let {t->t>0&&now-t<15_000}==true &&
            (!BuildConfig.PDV_CHANNEL || (lane.ordinary.lastProcessedFrame>0 && now-lane.ordinary.lastProcessedFrame<15_000L))}
        if(BuildConfig.PDV_CHANNEL)pdvSourceReady=healthy>0
        val recording=lanes.values.count { it.source?.videoState()=="recording" }
        val hasAllowed=configs.any {it.optBoolean("monitoringEnabled")&&it.optBoolean("monitoringAllowed")}
        val hasLocalSource=configs.any { local.has(it.optString("id")) }
        val rtmpPresent=configs.any { local.optString(it.optString("id")).startsWith("rtmp") }
        val videoHint=lanes.values.asSequence().mapNotNull {it.source?.videoState()}.firstOrNull()
        val videoLabel=when(videoHint){
            "recording" -> "$recording MP4 com segmentos confirmados"
            "video_awaiting_closed_segment" -> "MP4 aguardando primeiro segmento completo"
            "video_hardware_unavailable","video_encoder_failed" -> "MP4 indisponível no codificador do Android"
            "video_copy_awaiting_decoded_dimensions" -> "MP4 H.264 direto aguardando dimensões reais do vídeo"
            "video_copy_muxer_failed" -> "Falha ao finalizar MP4 H.264 direto; quadros continuam protegidos"
            "video_clock_discontinuity" -> "MP4 reiniciando por descontinuidade de relógio"
            null -> "MP4 sem fonte ativa"
            else -> "MP4: $videoHint"
        }
        val explanation=when {
            healthy>0->"$healthy câmera(s) com quadros recentes • $videoLabel • ${if(BuildConfig.PDV_CHANNEL)pdvQueueStats.count else queue.count()} na fila (${if(BuildConfig.PDV_CHANNEL)pdvQueueStats.held else queue.heldCount()} retido(s) por idade)"
            !hasAllowed->"Servidor ainda não autorizou a captura desta câmera. Consulte autorização e vigência; fila preservada."
            eligible.isEmpty()->"Configuração fiscal ou sessão autorizada ainda não está pronta. Fila preservada; aguardando nova verificação."
            !hasLocalSource->"Sem fonte de vídeo salva para a câmera autorizada. Pause e confirme a imagem antes de iniciar."
            rtmpPresent->lanes.values.asSequence().mapNotNull {it.source?.connectionHint()?:it.sourceError}.firstOrNull()
                ?: "Fonte RTMP salva, mas receptor ainda não iniciou. Confira a rede local e a sessão autorizada."
            else->"Sem quadros confirmados. Verifique a conexão da câmera."
        }
        state(if(supervisedThermal)
            "$explanation • Operação térmica supervisionada (estado 3); vídeo fiscal em cadência reduzida."
            else explanation)
    }
    private fun closeLane(lane:Lane,now:Long){
        if(!BuildConfig.PDV_CHANNEL){lane.source?.release();lane.source=null;lane.window.discontinuity(now);return}
        pdvSourceReady=false
        if(lane.closing)return
        lane.generation++;lane.closing=true;lane.healthySince=0L
        val slot=lane.mediaSlot
        lane.mediaSlot=null
        lane.source=null
        if(slot!=null){
            PdvMediaOwner.begin(slot)
            val owner=PdvMediaOwner.handler
            owner.post {
                val source=slot.source
                val releaseStarted=runCatching {source?.release()}.isSuccess
                fun checkReleased(){
                    when {
                        !releaseStarted || slot.cleanupIncomplete || source?.releaseFailed()==true -> {
                            lastMediaFailure="media_cleanup_incomplete"
                        }
                        source==null || source.awaitReleased(0L)->PdvMediaOwner.released(slot)
                        else->owner.postDelayed({checkReleased()},2_000L)
                    }
                }
                checkReleased()
            }
        }
        pendingFinalizations[lane]=now
        try {
            pdvFinalizer!!.execute {
                try {lane.window.discontinuity(now)}
                catch(_:Exception){pdvQueueReady=false;lastInternalFailure="source_finalize_failed"}
                finally {
                    lane.closing=false
                    pendingFinalizations.remove(lane)
                }
            }
        }catch(_:RejectedExecutionException){
            lane.closing=false;pdvQueueReady=false
            pendingFinalizations.remove(lane)
        }
    }
    private fun disconnect(id:String,now:Long){lanes[id]?.let {
        if(it.closing)return
        closeLane(it,now)
        it.failures=(it.failures+1).coerceAtMost(1000000)
        it.retryAt=now+if(BuildConfig.PDV_CHANNEL)PdvConnectivityGuard.sourceDelayMs(it.failures)
            else (2000L shl it.failures.coerceAtMost(5)).coerceAtMost(60_000)
    }}
    private fun stopLanes(){
        for(id in cameraStatuses.keys)cameraStatuses[id]=JSONObject().put("status","offline")
        if(BuildConfig.PDV_CHANNEL){pdvSourceReady=false;if(lanes.isNotEmpty())pdvQueueReady=false}
        val previous=lanes.values.toList();lanes.clear()
        for(lane in previous)closeLane(lane,SystemClock.elapsedRealtime())
    }

    private fun scheduleVideoWork(now:Long){
        // Retention remains independent of media admission, including when
        // the camera is offline or the operator has disabled video. In WAN
        // rest it is low cadence and never claims or assembles any video.
        val interval=if(BuildConfig.PDV_CHANNEL && !pdvNetworkReady())600_000L else 60_000L
        val prune=lastVideoPrune?.let {now-it>=interval}?:true
        val poll=mayProcessVideo() &&
            now-lastVideoPoll>=FiscalMediaWorkPolicy.pollInterval(supervisedThermal)
        if(!prune && !poll)return
        if(!videoBusy.compareAndSet(false,true))return
        videoStage("video_work_scheduled")
        // Capture a main-thread snapshot: do not read mutable lanes from IO.
        val available=if(poll)lanes.mapNotNull { (id,lane)->
            lane.source?.takeIf { it.canProvideClip() }?.let { id to it }
        }.toMap() else emptyMap()
        if(poll)lastVideoPoll=now
        val epoch=pdvNetwork.snapshot().generation
        videoIo.execute {
            Backend.setPdvPermit {pdvNetwork.isCurrent(epoch) && mayProcessVideo()}
            try {
                val completedPrune=LocalVideoWork.tryRun {
                    val saleRoot=File(noBackupFilesDir,"sale-mp4-work")
                    val eventRoot=File(noBackupFilesDir,"event-mp4-work")
                    if(prune){
                        videoStage("video_retention")
                        runCatching {VideoWorkRetention.prune(saleRoot)}
                        runCatching {VideoWorkRetention.prune(eventRoot)}
                    }
                    if(poll && mayProcessVideo()){
                        backend?.let { remote->
                            val saleReady=available.isNotEmpty() || VideoWorkRetention.hasFinalizedClip(saleRoot)
                            val eventReady=available.isNotEmpty() || VideoWorkRetention.hasFinalizedClip(eventRoot)
                            pollVideoClips(remote,available,saleReady,eventReady,epoch)
                        }
                    }
                    prune
                }
                if(completedPrune==true)main.post {lastVideoPrune=now}
            } catch(_:SecurityException) {
                if(BuildConfig.PDV_CHANNEL)enterPdvNetworkRest("video_authorization",epoch,SystemClock.elapsedRealtime())
                else {
                    authorizationPause=true
                    main.post {stopLanes();state("Autorização Android suspensa. Fila preservada.")}
                }
            } catch(_:Exception) {
                // Video errors must not stop ordinary event delivery or fiscal sync.
            } finally {Backend.setPdvPermit(null);videoBusy.set(false)}
        }
    }

    private fun pollVideoClips(remote:AgentTransport,available:Map<String,CameraStream>,
                               saleReady:Boolean,eventReady:Boolean,epoch:Long){
        if(!saleReady && !eventReady){videoStage("waiting_finalized_mp4");return}
        if(BuildConfig.PDV_CHANNEL && saleReady)try {
            // The deadline may send a completed clip from a separate thread.
            // An already uploaded MP4 can still be acknowledged under resource
            // pressure, but only inside the same authenticated network generation.
            val fiscalRemote=object:AgentTransport by remote {
                override fun completeVideo(path:String,payload:JSONObject):JSONObject =
                    Backend.withPdvPermit({networkUploadAllowed(epoch)}) {
                        if(!networkUploadAllowed(epoch))throw VideoWorkPaused()
                        remote.completeVideo(path,payload)
                    }
            }
            saleVideoWorker?.once(fiscalRemote,available,supervisedThermal={supervisedThermal},
                keepWorking={pdvNetwork.isCurrent(epoch) && mayProcessVideo()},onStage=::videoStage)
        } catch(e:SecurityException){throw e}
        catch(_:Exception){videoStage("sale_worker_error")}
        if(eventReady)repeat(2) {
            val keepWorking={pdvNetwork.isCurrent(epoch) && mayProcessVideo()}
            if(!keepWorking())return
            val result=eventVideoWorker.once(remote,available,keepWorking,::videoStage)
            if(result!="ready")return
        }
        videoStage("cycle_complete")
    }

    private fun startEventEnrichment(item:OfflineQueue.Item):Boolean {
        val previous=eventEnrichment
        if(previous!=null && SystemClock.elapsedRealtime()<previous.expiresAt)return false
        if(!videoBusy.compareAndSet(false,true))return false
        val result=CompletableFuture<ByteArray?>()
        val epoch=pdvNetwork.snapshot().generation
        videoStage("event_jpegs")
        try {
            videoIo.execute {
                try {
                    result.complete(LocalVideoWork.tryRun {
                        evidenceEnricher.enrich(item) {
                            !result.isCancelled && pdvNetwork.isCurrent(epoch) && mayProcessVideo() && !supervisedThermal
                        }
                    })
                } catch(_:Exception) {
                    result.complete(null)
                } finally {
                    videoBusy.set(false)
                }
            }
        } catch(_:RejectedExecutionException) {
            videoBusy.set(false)
            return false
        }
        previous?.result?.cancel(false)
        eventEnrichment=EventEnrichment(item.id,SystemClock.elapsedRealtime()+35_000,result)
        return true
    }

    private fun uploadFiscal() {
        val executor=fiscalUploadIo ?:return
        if(stopped || !pdvNetworkReady() || !fiscalUploadBusy.compareAndSet(false,true))return
        val epoch=pdvNetwork.snapshot().generation
        executor.execute {
            fiscalUploadSince=SystemClock.elapsedRealtime()
            Backend.setPdvPermit {networkUploadAllowed(epoch)}
            try {
                if(stopped || !pdvNetworkReady() || !pdvNetwork.isCurrent(epoch) || authorizationPause || SystemClock.elapsedRealtime()>=configurationDeadline)return@execute
                val client=backend ?:return@execute
                val item=queue.nextFiscal(preferRecent=true) ?:return@execute
                if(!vault.reservePdvUpload(SystemClock.elapsedRealtime(),getSharedPreferences("ui",MODE_PRIVATE).getInt("bootCount",-1)))return@execute
                if(!networkUploadAllowed(epoch) || !queue.beginDelivery(item,protectPdv=true))return@execute
                try {
                    queue.acknowledge(item,client.upload(item))
                } catch(e:Exception) {
                    if(e is SecurityException || e is java.io.IOException)
                        enterPdvNetworkRest(if(e is SecurityException)"fiscal_authorization" else "fiscal_transport",epoch,SystemClock.elapsedRealtime())
                }
            } catch(_:Exception) {
                // Fiscal storage or delivery cannot pause the ordinary lane.
            } finally { Backend.setPdvPermit(null);fiscalUploadSince=0L;fiscalUploadBusy.set(false) }
        }
    }

    private fun remoteRecoveryEnabled():Boolean {
        val p=getSharedPreferences("ui",MODE_PRIVATE)
        return BuildConfig.PDV_CHANNEL && PdvUpgradeConsent.matches(p.getString("remoteRecoveryApprovedVersion","").orEmpty(),BuildConfig.VERSION_NAME) &&
            p.getBoolean("remoteRecoveryEnabled",false)
    }
    /** Journal before action. If a process dies mid-command, report interrupted,
     * never blindly replay a command. Server retries delivery, not execution. */
    private fun recoveryReceipt():JSONObject? {
        if(!BuildConfig.PDV_CHANNEL)return null
        val p=getSharedPreferences("recovery-command",MODE_PRIVATE)
        val id=p.getString("id",null)?:return null
        if(!id.matches(Regex("[a-f0-9-]{36}",RegexOption.IGNORE_CASE)))return null
        val code=p.getString("receipt",null)?:return null
        if(code=="started")return null
        return JSONObject().put("id",id).put("result",code)
    }
    private fun recoverInterruptedCommand(){
        val p=getSharedPreferences("recovery-command",MODE_PRIVATE)
        if(p.getString("receipt","")=="started")
            p.edit().putString("receipt","interrupted").commit()
    }
    private fun handleRecoveryCommand(command:JSONObject?,epoch:Long){
        if(!BuildConfig.PDV_CHANNEL||command==null)return
        val id=command.optString("id")
        if(!id.matches(Regex("[a-f0-9-]{36}",RegexOption.IGNORE_CASE)))return
        val expires=runCatching {Instant.parse(command.getString("expiresAt")).toEpochMilli()}.getOrNull()?:return
        main.post {
            if(stopped || !pdvNetwork.isCurrent(epoch) || !pdvNetworkReady())return@post
            val p=getSharedPreferences("recovery-command",MODE_PRIVATE)
            if(p.getString("id","")==id || p.getString("id",null)!=null)return@post
            val now=SystemClock.elapsedRealtime()
            val wall=System.currentTimeMillis()
            if(!p.edit().putString("id",id).putString("receipt","started").commit())return@post
            val result=try{
                if(!remoteRecoveryEnabled() || authorizationPause || now>=configurationDeadline ||
                    expires<=wall || expires-wall>600_000L)"rejected"
                else when(command.optString("kind")){
                    "diagnostics"->"accepted"
                    "restart_capture"->{
                        if(resourcePause || lastThermalLevel>=4)"deferred"
                        else {stopLanes();lastConfig=0L;lastPoll=0L;"accepted"}
                    }
                    "recover_video"->{
                        if(!videoEnabled())"rejected"
                        else if(videoBusy.get() || emergencyMode || resourcePause || lastThermalLevel>=4)"deferred"
                        else {videoPauseUntil=0L;lastVideoPoll=0L;"accepted"}
                    }
                    "economy_on"->{if(!getSharedPreferences("ui",MODE_PRIVATE).edit().putBoolean("remoteEconomy",true).commit())"interrupted" else {remoteEconomy=true;emergencyMode=true;emergencySafeTicks=0;"accepted"}}
                    "economy_auto"->{if(!getSharedPreferences("ui",MODE_PRIVATE).edit().putBoolean("remoteEconomy",false).commit())"interrupted" else {remoteEconomy=false;emergencySafeTicks=0;"accepted"}}
                    else->"rejected"
                }
            }catch(_:Exception){"interrupted"}
            p.edit().putString("receipt",result).commit()
        }
    }
    private fun networkUploadAllowed(epoch:Long)=!stopped && pdvNetwork.isCurrent(epoch) && pdvNetworkReady() &&
        !authorizationPause && SystemClock.elapsedRealtime()<configurationDeadline

    private fun work(){
        if(!busy.compareAndSet(false,true))return
        val epoch=pdvNetwork.snapshot().generation
        io.execute {
            Backend.setPdvPermit {!stopped && pdvNetwork.isCurrent(epoch)}
            try {
                if(stopped || (BuildConfig.PDV_CHANNEL && !pdvNetwork.isCurrent(epoch)))return@execute
                if(!BuildConfig.PDV_CHANNEL){controlStage("queue_retention");queue.quarantineExpired()}
                val client=backend ?: return@execute
                // Reopen the camera with a new session boundary after network
                // recovery. The backend must distinguish the interrupted timeline.
                if(BuildConfig.PDV_CHANNEL && !pdvNetworkReady())sessionIds.clear()
                controlStage("config")
                val config=client.request("/api/agent/android/config")
                require(config.optBoolean("ok"))
                require(kotlin.math.abs(Instant.parse(config.getString("serverTime")).toEpochMilli()-System.currentTimeMillis())<90_000) {"clock_not_synchronized"}
                val array=config.getJSONArray("cameras");val next=(0 until array.length()).map {array.getJSONObject(it)}
                // Lease lifetime is measured from this authenticated response on a monotonic clock.
                val receivedAt=SystemClock.elapsedRealtime();val serverAt=Instant.parse(config.getString("serverTime")).toEpochMilli()
                val originalDeadline=receivedAt+600_000L
                val authorization=config.optString("captureAuthorizationExpiresAt","")
                val deadline=if(authorization.isBlank())originalDeadline else receivedAt+
                    (Instant.parse(authorization).toEpochMilli()-serverAt).coerceIn(0L,600_000L)
                for(camera in next){
                    val temporal=camera.optJSONObject("pdvTemporal")
                    val deadline=if(BuildConfig.PDV_CHANNEL && temporal!=null)runCatching {
                        receivedAt+(Instant.parse(temporal.getString("expiresAt")).toEpochMilli()-serverAt).coerceIn(0,60_000)
                    }.getOrNull() else null
                    if(deadline!=null) temporal?.put("leaseDeadlineMonotonicMs",deadline)
                    else camera.remove("pdvTemporal")
                }
                val cap=config.getInt("maximumCameras");require(cap in 1..2 && next.size<=cap)
                val saved=vault.read()
                val local=saved.optJSONObject("cameras")?:JSONObject()
                val active=next.filter {it.optBoolean("monitoringEnabled")&&it.optBoolean("monitoringAllowed")&&local.has(it.getString("id"))}
                if(!BuildConfig.PDV_CHANNEL){
                    openCameraSessions(client,active,epoch)
                    main.post {
                        configs=next;maxCameras=cap;configurationDeadline=deadline;lastConfig=receivedAt;authorizationPause=false
                    }
                }
                if(stopped || (BuildConfig.PDV_CHANNEL && !pdvNetwork.isCurrent(epoch)))return@execute
                controlStage("heartbeat")
                if(BuildConfig.PDV_CHANNEL)lastProcessMemory=Debug.getPss()*1024L
                val heartbeatBody=JSONObject().put("version",BuildConfig.VERSION_NAME).put("platform","android").put("architecture",android.os.Build.SUPPORTED_ABIS.joinToString(",")).put("queuedEvents",if(BuildConfig.PDV_CHANNEL)pdvQueueStats.count else queue.count()).put("memoryBytes",if(BuildConfig.PDV_CHANNEL)lastProcessMemory else Debug.getPss()*1024L).put("diskFreeBytes",filesDir.usableSpace).put("metadata",JSONObject().put("androidPrivatePilot",BuildConfig.PDV_CHANNEL)
                    .put("processRecoveryAttempts",getSharedPreferences("ui",MODE_PRIVATE).getInt("processRecoveryAttempts",0))
                    .put("controlStage",controlProgress.name())
                    .put("controlRecoveryAttempts",controlProgress.recoveryAttempts)
                    .put("lastConfigAgeSeconds",ageSeconds(receivedAt))
                    .put("lastHeartbeatAckAgeSeconds",ageSeconds(lastHeartbeatAck))
                    .put("lastEventAckAgeSeconds",ageSeconds(lastEventAck))
                    .put("consecutiveEventUploadFailures",consecutiveEventUploadFailures)
                    .put("networkGuardState",if(BuildConfig.PDV_CHANNEL)pdvNetwork.snapshot().phase.name.lowercase() else "not_applicable")
                    .put("networkGuardFailures",if(BuildConfig.PDV_CHANNEL)pdvNetwork.snapshot().failures else 0)
                    .put("networkGuardReason",if(BuildConfig.PDV_CHANNEL)pdvRestReason else "")
                    .put("cameraSourceReady",BuildConfig.PDV_CHANNEL && pdvSourceReady)
                    .put("lastMediaFailure",lastMediaFailure)
                    .put("thermalStatus",lastThermalLevel)
                    .put("supervisedThermal",supervisedThermal)
                    .put("agentCpuOneCorePercent",observedAgentCpuPercent)
                    .put("availableRamBytes",lastAvailableRamBytes)
                    .put("videoProcessingEnabled",videoEnabled())
                    .put("emergencyMode",emergencyMode)
                    .put("remoteRecoveryEnabled",remoteRecoveryEnabled())
                    .put("remoteEconomy",remoteEconomy)
                    .put("videoRecoveryAttempts",videoRecoveryAttempts)
                    .put("videoRetryInSeconds",((videoPauseUntil-SystemClock.elapsedRealtime()).coerceAtLeast(0L)/1000L))
                    .put("lastInternalFailure",lastInternalFailure)
                    .put("supervisorArmed",BuildConfig.PDV_CHANNEL && RecoverySupervisorState.armed(this))
                    .put("supervisorAgeSeconds",if(BuildConfig.PDV_CHANNEL)RecoverySupervisorState.supervisorAgeSeconds(this) else -1L)
                    .put("detectorHealthyCount",cameraStatuses.values.count {it.optJSONObject("metadata")?.optBoolean("detectorHealthy")==true})
                    .put("detectorProcessedFrames",cameraStatuses.values.sumOf {it.optJSONObject("metadata")?.optLong("detectorProcessedFrames")?:0L})
                    .put("detectorMaxAgeSeconds",cameraStatuses.values.mapNotNull {it.optJSONObject("metadata")?.optLong("detectorAgeSeconds",-1L)}.maxOrNull()?:-1L)
                    .put("videoWorkStage",if(videoEnabled())videoProgress.name() else "operator_off")
                    .put("videoWorkBusy",videoBusy.get())
                    .put("videoWorkStageAgeSeconds",
                        (videoProgress.ageMs(SystemClock.elapsedRealtime())/1000L).coerceAtMost(3600L)))
                val receipt=recoveryReceipt()
                if(receipt!=null)heartbeatBody.put("recoveryReceipt",receipt)
                val heartbeat=client.request("/api/agent/heartbeat",heartbeatBody)
                if(BuildConfig.PDV_CHANNEL){
                    require(heartbeat.optBoolean("ok")){"heartbeat_not_acknowledged"}
                    if(!pdvNetwork.acknowledge(epoch,SystemClock.elapsedRealtime()))return@execute
                    if(pdvNetworkReady())pdvRestReason="online"
                }
                if(heartbeat.optBoolean("ok")){
                    lastHeartbeatAck=SystemClock.elapsedRealtime()
                    if(BuildConfig.PDV_CHANNEL){
                        val ack=heartbeat.optString("recoveryReceiptId","")
                        if(receipt!=null && ack==receipt.optString("id")){
                            val journal=getSharedPreferences("recovery-command",MODE_PRIVATE)
                            if(journal.getString("id","")==ack)journal.edit().clear().commit()
                        }
                    }
                }
                if(BuildConfig.PDV_CHANNEL){
                    if(!pdvNetworkReady() || !pdvNetwork.isCurrent(epoch))return@execute
                    openCameraSessions(client,active,epoch)
                    controlStage("queue_retention")
                    // Recovery/checkpoint I/O must never block the UI or first
                    // authenticated probe. Do not reopen while old windows close.
                    if(pendingFinalizations.isNotEmpty())return@execute
                    val now=SystemClock.elapsedRealtime()
                    val recovered=if(!pdvQueueReady)queue.recover()
                        else if(now-lastPdvQueueRetention>=60_000L){queue.quarantineExpired();true}
                        else true
                    if(now-lastPdvQueueRetention>=60_000L)lastPdvQueueRetention=now
                    refreshPdvQueueStats()
                    if(!pdvNetwork.isCurrent(epoch) || !pdvNetworkReady())return@execute
                    pdvQueueReady=recovered
                    main.post {
                        if(!stopped && pdvNetworkReady() && pdvNetwork.isCurrent(epoch)){
                            pdvLocalConfig=saved;configs=next;maxCameras=cap;configurationDeadline=deadline;lastConfig=receivedAt;authorizationPause=false
                        }
                    }
                    handleRecoveryCommand(heartbeat.optJSONObject("recoveryCommand"),epoch)
                    if(!pdvQueueReady)return@execute
                }
                for((id,status)in cameraStatuses)if(next.any {it.getString("id")==id}) {
                    if(stopped || (BuildConfig.PDV_CHANNEL && !pdvNetwork.isCurrent(epoch)))return@execute
                    controlStage("camera_status")
                    try { client.request("/api/agent/cameras/$id/status",status) }
                    catch(_:AgentOperationForbidden) { /* Scope changed after configuration was read. */ }
                }
                if(stopped)return@execute
                if(!BuildConfig.PDV_CHANNEL)drainEvents(client,epoch)

            }catch(_:SecurityException){
                sessionIds.clear()
                if(BuildConfig.PDV_CHANNEL)enterPdvNetworkRest("authorization",epoch,SystemClock.elapsedRealtime())
                else main.post {authorizationPause=true;stopLanes();state("Autorização suspensa. Fila preservada.")}
            }
            catch(e:Exception){
                if(BuildConfig.PDV_CHANNEL){
                    val stage=controlProgress.name()
                    if(stage=="config" || stage=="heartbeat" || stage=="camera_session" || stage=="camera_status" || e is java.io.IOException)
                        enterPdvNetworkRest("control_"+stage,epoch,SystemClock.elapsedRealtime())
                    else {pdvQueueReady=false;lastInternalFailure="control_"+stage}
                }
                main.post {state("Conexão ou fila indisponível. Caixa protegido; evidências preservadas.")}
            }
            finally {
                Backend.setPdvPermit(null)
                controlStage("idle")
                busy.set(false)
            }
        }
    }

    private fun openCameraSessions(client:AgentTransport,active:List<JSONObject>,epoch:Long){
        sessionIds.keys.retainAll(active.map {it.getString("id")}.toSet())
        for(camera in active){
            val id=camera.getString("id")
            if(stopped || (BuildConfig.PDV_CHANNEL && !pdvNetwork.isCurrent(epoch)))return
            try {
                if(!sessionIds.containsKey(id)){
                    controlStage("camera_session")
                    val metadata=JSONObject().put("platform","android").put("version",BuildConfig.VERSION_NAME)
                    val action=JSONObject().put("action","start").put("metadata",metadata)
                    val session=client.request("/api/agent/cameras/$id/session",action)
                    if(BuildConfig.PDV_CHANNEL && !pdvNetwork.isCurrent(epoch))return
                    val sessionId=session.getString("sessionId")
                    require(session.optBoolean("ok") && sessionId.matches(Regex("[a-fA-F0-9-]{36}")))
                    sessionIds[id]=sessionId
                }
                camera.put("captureSessionId",sessionIds.getValue(id))
            }catch(_:AgentOperationForbidden){
                sessionIds.remove(id)
            }
        }
    }

    private fun uploadEvents(){
        val executor=eventUploadIo?:return
        if(!eventUploadBusy.compareAndSet(false,true))return
        val epoch=pdvNetwork.snapshot().generation
        executor.execute {
            eventUploadSince=SystemClock.elapsedRealtime()
            Backend.setPdvPermit {networkUploadAllowed(epoch)}
            try {
                if(stopped || !pdvNetwork.isCurrent(epoch) || !pdvNetworkReady() || authorizationPause ||
                    SystemClock.elapsedRealtime()>=configurationDeadline)return@execute
                backend?.let {drainEvents(it,epoch)}
            } catch(_:SecurityException){
                enterPdvNetworkRest("event_authorization",epoch,SystemClock.elapsedRealtime())
            } catch(_:Exception){
                lastInternalFailure="event_outbox_failure"
            } finally {Backend.setPdvPermit(null);eventUploadSince=0L;eventUploadBusy.set(false)}
        }
    }

    private fun drainEvents(client:AgentTransport,epoch:Long){
        // PDV sends one event per cycle on its own worker. The conventional
        // channel keeps its existing bounded control-loop drain.
        val drainStarted=SystemClock.elapsedRealtime()
        for(attempt in 0 until (if(BuildConfig.PDV_CHANNEL)1 else 3)){
            if(stopped || !pdvNetworkReady() || (BuildConfig.PDV_CHANNEL && !pdvNetwork.isCurrent(epoch)) || SystemClock.elapsedRealtime()-drainStarted>10_000)break
            if(!BuildConfig.PDV_CHANNEL)controlStage("event_queue")
            var item=queue.next(includePdv=false,preferRecent=BuildConfig.PDV_CHANNEL) ?:break
            // Motion thumbnails (320x180) are only for local detection.
            // Before first HTTP send, upgrade the three evidence images
            // from finalized original-H264 MP4 segments, atomically.
            // A short delay lets the active segment close; after 35s use
            // the durable original rather than lose an event.
            if(item.kind=="event" && item.attempt==0){
                val age=System.currentTimeMillis()-item.created
                val enhancement=eventEnrichment?.takeIf {it.id==item.id}
                val mayEnrich=mayProcessVideo() && !supervisedThermal
                if(enhancement?.result?.isDone==true){
                    eventEnrichment=null
                    val enhanced=enhancement.result.getNow(null)
                    if(enhanced!=null)item=queue.upgradeUnsentEvent(item,enhanced)?:item
                }else if(mayEnrich && age in 0..7_999){
                    queue.deferUnsentEvent(item,8_000)
                    continue
                }else if(mayEnrich && age in 8_000..35_000 &&
                    (enhancement!=null || startEventEnrichment(item))){
                    queue.deferUnsentEvent(item,8_000)
                    continue
                }else if(enhancement!=null){
                    enhancement.result.cancel(false)
                    eventEnrichment=null
                }
            }
            if(item.created>System.currentTimeMillis()-(if(item.kind=="pdv")86400_000L else 7L*86400*1000)){
                if(!BuildConfig.PDV_CHANNEL)controlStage("event_upload")
                if(BuildConfig.PDV_CHANNEL && (!networkUploadAllowed(epoch) || !queue.beginDelivery(item,protectPdv=true)))break
                try{
                    if(queue.acknowledge(item,client.upload(item))){
                        lastEventAck=SystemClock.elapsedRealtime()
                        consecutiveEventUploadFailures=0
                    }else{
                        consecutiveEventUploadFailures=(consecutiveEventUploadFailures+1).coerceAtMost(1000000)
                        // A rejected item is not a lost link. Back off this
                        // immutable receipt without pausing fresh capture.
                        if(!BuildConfig.PDV_CHANNEL)queue.retry(item)
                    }
                }catch(e:SecurityException){throw e}
                catch(e:Exception){
                    consecutiveEventUploadFailures=(consecutiveEventUploadFailures+1).coerceAtMost(1000000)
                    if(!BuildConfig.PDV_CHANNEL)queue.retry(item)
                    if(BuildConfig.PDV_CHANNEL && e is java.io.IOException)
                        enterPdvNetworkRest("event_transport",epoch,SystemClock.elapsedRealtime())
                }
            }
        }
    }

    private fun closeRemoteSessions(){
        val client=backend?:return
        val epoch=pdvNetwork.snapshot().generation
        fun allowed()=!BuildConfig.PDV_CHANNEL || (pdvNetwork.isCurrent(epoch) && pdvNetworkReady() &&
            !authorizationPause && SystemClock.elapsedRealtime()<configurationDeadline)
        Backend.withPdvPermit(::allowed) {
            for((id,session)in sessionIds){
                if(!allowed())break
                runCatching {client.request("/api/agent/cameras/$id/status",JSONObject().put("status","offline"))}
                if(!allowed())break
                runCatching {client.request("/api/agent/cameras/$id/session",JSONObject().put("action","end")
                    .put("sessionId",session).put("endedReason","android_paused"))}
            }
        }
    }

    override fun onDestroy(){
        stopped=true
        getSystemService(NotificationManager::class.java).cancel(ID)
        if(networkRegistered)runCatching {
            getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(networkCallback)
        }
        stopForeground(STOP_FOREGROUND_REMOVE)
        main.removeCallbacksAndMessages(null)
        if(BuildConfig.PDV_CHANNEL){
            if(ownsPdvWorkers){
                Backend.cancelPdvNetworkPending()
                stopLanes()
                io.execute {closeRemoteSessions()}
                io.shutdown()
                val workers=listOfNotNull(videoIo,fiscalCaptureIo,fiscalUploadIo,eventUploadIo,supervisorIo)
                workers.forEach {it.shutdownNow()}
                // Queued finalizers still complete pending encrypted checkpoints.
                // Keep ownership if any old worker can still access this database.
                pdvFinalizer!!.execute {
                    for(worker in workers+io){
                        while(!worker.awaitTermination(15,java.util.concurrent.TimeUnit.SECONDS)){
                            lastInternalFailure="service_teardown_waiting"
                        }
                    }
                    queue.close()
                    pdvServiceWorkersOwned.set(false)
                }
                pdvFinalizer.shutdown()
                val armed=RecoverySupervisorState.armed(this)
                getSharedPreferences("ui",MODE_PRIVATE).edit().putBoolean("requested",armed)
                    .putString("state",if(armed)"Serviço interrompido. Recuperação automática armada." else "Pausado. Fila preservada.").apply()
            }
        }else{
            if(backend is Backend)Backend.cancelPending()
            stopLanes()
            io.execute {closeRemoteSessions()}
            io.shutdown()
            videoIo.shutdownNow()
            getSharedPreferences("ui",MODE_PRIVATE).edit().putBoolean("requested",false)
                .putString("state","Pausado. Fila preservada.").apply()
        }
        super.onDestroy()
    }
}

package cam.monitoria.agent

import org.json.JSONObject

/** Camera identity/status is telemetry, not a video-source reconfiguration.
 * Keep authorization, schedule, temporal zone, entitlement and video policy
 * in the signature; only remove fields that change during regular polling.
 */
internal object CameraConfigFingerprint {
    fun from(config:JSONObject,source:String,publisherIp:String,independentFiscal:Boolean=false):String {
        val stable=JSONObject(config.toString())
        stable.remove("status") // online/offline heartbeat must never restart RTMP
        if(independentFiscal)stable.remove("pdvTemporal")
        stable.optJSONObject("pdvTemporal")?.let{
            it.remove("expiresAt") // short-lived capture lease, refreshed on each poll
            it.remove("leaseDeadlineMonotonicMs")
        }
        return stable.toString()+Proof.sha((source+publisherIp).toByteArray())
    }
}

/** CPU spikes during video encoding must not stop the camera after one tick.
 * Other limits remain immediate; an overloaded CPU stops after 3 consecutive
 * monitoring windows (~6 s on the SK210), with normal recovery policy intact.
 */
internal object CapturePausePolicy {
    const val REQUIRED_CPU_WINDOWS=3
    fun shouldPause(reason:String?,consecutiveCpuWindows:Int):Boolean =
        reason!=null && (reason!="cpu" || consecutiveCpuWindows>=REQUIRED_CPU_WINDOWS)
}

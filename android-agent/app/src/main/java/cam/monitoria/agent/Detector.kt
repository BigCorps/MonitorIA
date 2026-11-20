package cam.monitoria.agent

import kotlin.math.abs

/** Monotonic timestamps measure motion/watchdog; wall time is only evidence metadata. */
class FrameDetector {
    var lastRealFrame:Long = 0; private set
    private var reference:ByteArray? = null
    fun reset() { reference=null;lastRealFrame=0 }
    fun frame(gray:ByteArray,now:Long,ignore:BooleanArray=BooleanArray(gray.size)):Double? {
        require(ignore.size==gray.size)
        val old=reference; reference=gray.copyOf();lastRealFrame=now
        if(old==null || old.size!=gray.size) return null
        var changed=0;var considered=0
        for(i in gray.indices) if(!ignore[i]) { considered++;if(abs((gray[i].toInt() and 255)-(old[i].toInt() and 255))>24) changed++ }
        return if(considered==0)0.0 else changed*100.0/considered
    }
    fun stalled(now:Long,startedAt:Long):Boolean = now-(if(lastRealFrame==0L)startedAt else lastRealFrame)>15_000
}
object ResourceBudget {
    fun cpuPercent(cpuDelta:Long,elapsed:Long):Double = if(cpuDelta<0||elapsed<0)Double.POSITIVE_INFINITY else if(elapsed<1000)0.0 else cpuDelta*100.0/elapsed
    const val MIN_DISK = 512L*1024*1024
    // The old 160 MiB / 25%-of-one-core pilot gates prevented video encoding
    // on a 4 GiB PDV even when the Android OS had ample free memory.
    // Use the *actual device* RAM and process pressure. Never take the last
    // OS/PDV memory, ignore thermal severity or fill the device storage.
    // Operator-supervised SK210 pilot only. Status 3 already denotes
    // severe Android throttling: reduce our CPU envelope and background
    // video-work cadence. Never bypass status >=4, disk/RAM/queue limits.
    fun pauseReason(disk:Long,pss:Long,thermal:Int,cpuOneCorePercent:Double,queueAge:Long,
                    totalRam:Long=4L*1024*1024*1024,availableRam:Long=1024L*1024*1024,
                    allowSupervisedSevere:Boolean=false):String? {
        val maximumPss = (totalRam*45/100).coerceAtLeast(256L*1024*1024)
        return when {
            disk<MIN_DISK -> "disk"
            availableRam<128L*1024*1024 -> "ram"
            pss>maximumPss -> "process_memory"
            thermal>=4 || (thermal==3 && !allowSupervisedSevere) -> "thermal"
            queueAge>7L*86400*1000 -> "queue"
            cpuOneCorePercent>(if(thermal==3)65 else 85) -> "cpu"
            else -> null
        }
    }
    fun mayCapture(disk:Long,pss:Long,thermal:Int,cpuOneCorePercent:Double,queueAge:Long,
                   totalRam:Long=4L*1024*1024*1024,availableRam:Long=1024L*1024*1024,
                   allowSupervisedSevere:Boolean=false):Boolean =
        pauseReason(disk,pss,thermal,cpuOneCorePercent,queueAge,totalRam,availableRam,
            allowSupervisedSevere)==null
}

/** No RTSP credentials are sent outside an RFC1918 IPv4 LAN by this private pilot. */
object LocalCameraAddress {
    fun valid(value:String):Boolean = try {
        val uri=java.net.URI(value)
        val octets=uri.host?.split(".")?.map {it.toInt()} ?: emptyList()
        uri.scheme=="rtsp" && value.length<=2048 && !value.contains('\n') && !value.contains('\r') && uri.fragment==null &&
            octets.size==4 && octets.all {it in 0..255} && (octets[0]==10 || (octets[0]==172&&octets[1] in 16..31) || (octets[0]==192&&octets[1]==168))
    } catch(_:Exception){false}
}

package cam.monitoria.agent

import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import android.os.SystemClock
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Semaphore

/** One lifecycle looper per process. Keep a slot reserved until all native
 * owners have stopped, including across Service destruction and recreation. */
internal object PdvMediaOwner {
    val handler by lazy {
        Handler(HandlerThread("monitoria-pdv-media",Process.THREAD_PRIORITY_BACKGROUND).apply { start() }.looper)
    }
    private val permits=Semaphore(2)
    private val transitions=ConcurrentHashMap<Slot,Long>()

    class Slot {
        // Only the media looper may write or release this instance.
        var source:CameraStream?=null
        var cleanupIncomplete=false
    }

    fun reserve():Slot? {
        if(transitions.isNotEmpty() || !permits.tryAcquire())return null
        return Slot().also {begin(it)}
    }

    fun begin(slot:Slot){transitions[slot]=SystemClock.elapsedRealtime()}
    fun opened(slot:Slot){transitions.remove(slot)}
    fun released(slot:Slot){transitions.remove(slot);permits.release()}
    fun stalled(now:Long)=transitions.values.any {now-it>=30_000L}
}

internal class PdvMediaCleanupIncomplete:IllegalStateException("media_cleanup_incomplete")

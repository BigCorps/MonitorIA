package cam.monitoria.agent

import android.graphics.Bitmap
import org.json.JSONObject
import java.util.concurrent.Executor
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicLong

/** One decoder feeds ordinary monitoring and the authorized fiscal window.
 * The fiscal executor has no backlog. Under load it drops fiscal samples,
 * leaving ordinary capture and durable delivery independent.
 */
internal class CombinedCaptureWindow(
    private val ordinary: CaptureWindow,
    private val executor: Executor,
    private val fiscalAllowed: () -> Boolean,
    private val createFiscal: (JSONObject) -> PdvTemporalWindow,
) : CaptureWindow {
    private data class Lease(val config: JSONObject, val scope: String, val expiresAt: Long)
    @Volatile private var lease: Lease? = null
    private var previousConfig: JSONObject? = null // service thread
    private val revision = AtomicLong()
    private var fiscal: PdvTemporalWindow? = null // fiscal executor only
    private var fiscalScope: String? = null
    private var fiscalRevision = -1L
    private var refreshed: Lease? = null
    @Volatile private var fiscalCoverage = "waiting_authorization"
    private var lastOrdinary = -1000L // decoder thread
    private var timestamp: Pair<Long,Long>? = null
    override val intervalMs = 250L
    override val coverageState: String get() = fiscalCoverage

    override fun refresh(config: JSONObject) {
        if (previousConfig === config) return
        previousConfig = config
        val previous = lease
        lease = if (PdvCapturePolicy.valid(config,System.currentTimeMillis())) {
            val temporal = config.getJSONObject("pdvTemporal")
            Lease(config,temporal.getString("scopeRevision"),temporal.getLong("leaseDeadlineMonotonicMs"))
        } else null
        if (previous != null && lease?.scope != previous.scope) invalidate()
    }

    override fun maySample(mono: Long): Boolean = mono-lastOrdinary>=1000L || eligible(mono)
    private fun eligible(mono: Long): Boolean = fiscalAllowed() && (lease?.expiresAt ?: 0L)>mono
    override fun sourceTimestamp(mono: Long, ptsNanos: Long) { timestamp=mono to ptsNanos }

    override fun sample(bitmap: Bitmap, now: Long) {
        val ordinaryDue = now-lastOrdinary>=1000L
        val authorized = lease
        try {
            if (authorized!=null && eligible(now)) {
                val fiscalBitmap = if (ordinaryDue) bitmap.copy(Bitmap.Config.ARGB_8888,true) else bitmap
                if (fiscalBitmap!=null) {
                    val sourceTimestamp=timestamp?.takeIf { it.first==now }?.second
                    val generation=revision.get()
                    val accepted=submit {
                        try {
                            if (revision.get()!=generation || lease?.scope!=authorized.scope ||
                                !eligible(android.os.SystemClock.elapsedRealtime())) return@submit
                            if (fiscalRevision!=generation || fiscalScope!=authorized.scope) {
                                finishFiscal(now)
                                fiscal=createFiscal(authorized.config)
                                fiscalScope=authorized.scope
                                fiscalRevision=generation
                            }
                            val active=checkNotNull(fiscal)
                            if (refreshed!==authorized) {
                                active.refresh(authorized.config)
                                refreshed=authorized
                            }
                            if (sourceTimestamp!=null) active.sourceTimestamp(now,sourceTimestamp)
                            active.sample(fiscalBitmap,now)
                            fiscalCoverage=active.coverageState
                        } finally {
                            if (!fiscalBitmap.isRecycled) fiscalBitmap.recycle()
                            if (revision.get()!=generation) finishFiscal(now)
                        }
                    }
                    if (!accepted) fiscalBitmap.recycle()
                    if (!ordinaryDue) return
                }
            }
            if (ordinaryDue) {
                lastOrdinary=now
                ordinary.sample(bitmap,now)
            } else bitmap.recycle()
        } catch (error: Exception) {
            if (!bitmap.isRecycled) bitmap.recycle()
            throw error
        }
    }

    private fun submit(task: () -> Unit): Boolean = try {
        executor.execute {
            try { task() } catch (_: Exception) { fiscalCoverage="fiscal_processing_failed" }
        }
        true
    } catch (_: RejectedExecutionException) { false }

    private fun finishFiscal(now: Long) {
        fiscal?.discontinuity(now)
        fiscal=null
        fiscalScope=null
        refreshed=null
        fiscalCoverage="waiting_authorization"
    }

    private fun invalidate(now: Long = android.os.SystemClock.elapsedRealtime()) {
        revision.incrementAndGet()
        submit { finishFiscal(now) }
    }

    override fun close(reason: String, now: Long): Boolean {
        invalidate(now)
        return ordinary.close(reason,now)
    }
    override fun discontinuity(now: Long) {
        invalidate(now)
        ordinary.discontinuity(now)
    }
}

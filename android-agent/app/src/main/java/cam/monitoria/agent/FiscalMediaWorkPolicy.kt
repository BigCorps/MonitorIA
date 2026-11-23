package cam.monitoria.agent

import org.json.JSONObject

/**
 * The SK210 is a point-of-sale device FIRST. A fiscal video may be preserved
 * without its optional 64-frame AI interpretation, never the reverse.
 *
 * Fiscal claims expire on the backend in five minutes. Reserve time for
 * completing the receipt after MP4/preview upload and cap optional decoding.
 * This policy never changes source timestamps, claim rights or video integrity.
 */
internal object FiscalMediaWorkPolicy {
    const val CLAIM_LEASE_MS=300_000L
    // Backend ACK can legally consume up to 50s. Add 15s for Android
    // scheduling, server clock skew, and work cleanup before the 5min lease.
    const val ACK_RESERVE_MS=65_000L
    const val MAX_UPLOAD_MS=120_000L
    private const val PREVIEW_UPLOAD_RESERVE_MS=20_000L
    const val VISUAL_BUDGET_MS=75_000L
    const val POST_DISPATCH_MARGIN_MS=5_000L
    const val VISUAL_POST_MIN_MS=5_000L
    const val VISUAL_POST_MAX_MS=30_000L
    const val THERMAL_POLL_MS=30_000L
    const val NORMAL_POLL_MS=20_000L

    fun pollInterval(supervisedThermal:Boolean):Long =
        if(supervisedThermal) THERMAL_POLL_MS else NORMAL_POLL_MS

    fun mandatoryUploadTimeoutMs(claimedAtMs:Long,nowMs:Long,preview:Boolean):Long {
        if(nowMs<claimedAtMs)return 0L
        val remaining=CLAIM_LEASE_MS-ACK_RESERVE_MS-(nowMs-claimedAtMs)
        return (remaining-if(preview)0L else PREVIEW_UPLOAD_RESERVE_MS)
            .coerceIn(0L,MAX_UPLOAD_MS)
    }

    fun visualDeadline(claimedAtMs:Long,visualStartMs:Long):Long =
        minOf(claimedAtMs+CLAIM_LEASE_MS-ACK_RESERVE_MS,
            visualStartMs+VISUAL_BUDGET_MS)

    fun visualAllowed(claimedAtMs:Long,visualStartMs:Long,nowMs:Long):Boolean =
        claimedAtMs>=0 && visualStartMs>=claimedAtMs &&
            nowMs<visualDeadline(claimedAtMs,visualStartMs)

    /** Positive timeout is the hard HTTP callTimeout for the OPTIONAL fiscal
     * AI POST. Never enter transport when less than the minimum remains.
     * The final 65 seconds of the lease are ONLY for /complete.
     */
    fun visualPostTimeoutMs(claimedAtMs:Long,nowMs:Long):Long {
        if(claimedAtMs<0L || nowMs<claimedAtMs)return 0L
        val remaining=(claimedAtMs+CLAIM_LEASE_MS-ACK_RESERVE_MS)-
            nowMs-POST_DISPATCH_MARGIN_MS
        return if(remaining>=VISUAL_POST_MIN_MS)
            remaining.coerceAtMost(VISUAL_POST_MAX_MS)
        else 0L
    }

    /** Clock and transport are explicit for deterministic failure simulation.
     * No HTTP retry, source substitution or post-lease visual submission.
     * Return false on an omitted/declined optional analysis; the video MUST
     * still be confirmed independently by the caller.
     */
    fun submitOptionalVisual(claimedAtMs:Long,visualStartMs:Long,
        expectedSessionId:String,nowMs:()->Long,keepWorking:()->Boolean,
        build:((()->Boolean))->JSONObject,
        post:(JSONObject,Long)->JSONObject):Boolean {
        val completeBy=CLAIM_LEASE_MS-ACK_RESERVE_MS-VISUAL_BUDGET_MS
        if(!keepWorking() || visualStartMs<claimedAtMs ||
            visualStartMs-claimedAtMs>=completeBy)return false
        val body=build {keepWorking() &&
            visualAllowed(claimedAtMs,visualStartMs,nowMs())}
        if(!keepWorking())return false
        val timeout=visualPostTimeoutMs(claimedAtMs,nowMs())
        if(timeout<=0L)return false
        val ack=post(body,timeout)
        return ack.optBoolean("ok") && ack.optString("status")=="queued" &&
            ack.optString("sessionId")==expectedSessionId
    }

    /** First launch after an update must not automatically restart a pilot
     * whose previous version may have stalled the retail terminal.
     */
    fun mayResumeAfterBoot(enabled:Boolean,armed:Boolean,
                           approvedVersion:String,currentVersion:String):Boolean =
        enabled && armed && approvedVersion.isNotBlank() &&
            approvedVersion==currentVersion
}

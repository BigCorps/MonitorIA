package cam.monitoria.agent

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
    const val ACK_RESERVE_MS=35_000L
    const val VISUAL_BUDGET_MS=75_000L
    const val THERMAL_POLL_MS=30_000L
    const val NORMAL_POLL_MS=20_000L

    fun pollInterval(supervisedThermal:Boolean):Long =
        if(supervisedThermal) THERMAL_POLL_MS else NORMAL_POLL_MS

    fun visualDeadline(claimedAtMs:Long,visualStartMs:Long):Long =
        minOf(claimedAtMs+CLAIM_LEASE_MS-ACK_RESERVE_MS,
            visualStartMs+VISUAL_BUDGET_MS)

    fun visualAllowed(claimedAtMs:Long,visualStartMs:Long,nowMs:Long):Boolean =
        claimedAtMs>=0 && visualStartMs>=claimedAtMs &&
            nowMs<visualDeadline(claimedAtMs,visualStartMs)

    /** First launch after an update must not automatically restart a pilot
     * whose previous version may have stalled the retail terminal.
     */
    fun mayResumeAfterBoot(enabled:Boolean,armed:Boolean,
                           approvedVersion:String,currentVersion:String):Boolean =
        enabled && armed && approvedVersion.isNotBlank() &&
            approvedVersion==currentVersion
}

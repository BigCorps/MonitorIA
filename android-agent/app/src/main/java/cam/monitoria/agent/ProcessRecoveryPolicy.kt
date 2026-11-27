package cam.monitoria.agent

/** Recover an OS-killed foreground service only with explicit consent for this
 * exact APK and a previously running, still-paired installation. A fresh
 * server lease is required by CameraService before starting any capture. */
internal object ProcessRecoveryPolicy {
    const val WINDOW_MS = 15 * 60_000L
    const val MAX_ATTEMPTS = 3
    data class Attempt(val windowStartedAt: Long, val count: Int)

    fun allowed(enabled: Boolean, armed: Boolean, requested: Boolean,
                approvedVersion: String, currentVersion: String,
                hasPairing: Boolean, hasSource: Boolean): Boolean =
        enabled && armed && requested && approvedVersion.isNotBlank() &&
            approvedVersion == currentVersion && hasPairing && hasSource

    fun nextAttempt(now: Long, previousStart: Long, previousCount: Int): Attempt? {
        if (now < 0L) return null
        if (previousStart < 0L || now < previousStart ||
            now - previousStart >= WINDOW_MS) return Attempt(now, 1)
        if (previousCount < 0 || previousCount >= MAX_ATTEMPTS) return null
        return Attempt(previousStart, previousCount + 1)
    }
}

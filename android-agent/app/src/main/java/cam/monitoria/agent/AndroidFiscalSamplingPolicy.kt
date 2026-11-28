package cam.monitoria.agent

/**
 * Fiscal visual sampling follows the validated Linux timeline cadence, not
 * the Android motion detector cadence. The backend still selects no more
 * than 16 evidence images for its single existing AI request.
 *
 * The three gallery positions keep the higher 960px quality introduced in
 * 0.2.12; the remaining dense frames are bounded to fit the existing
 * 2,500 KiB per-sale ingress limit without another model call.
 */
internal object AndroidFiscalSamplingPolicy {
    private const val TARGET_INTERVAL_MS=1_500L
    const val MAX_FRAMES=64
    const val REQUEST_BUDGET_BYTES=2_500*1024
    const val GALLERY_BYTES=80*1024
    const val TRACKING_BYTES=36*1024

    fun frameCount(durationMs:Long):Int {
        require(durationMs in 1L..180_000L)
        return ((durationMs+TARGET_INTERVAL_MS-1L)/TARGET_INTERVAL_MS)
            .toInt().coerceIn(4,MAX_FRAMES)
    }

    fun offsetMs(index:Int, count:Int, durationMs:Long):Long {
        require(count in 4..MAX_FRAMES && index in 0 until count)
        require(durationMs in 1L..180_000L)
        return (index+1L)*durationMs/(count+1L)
    }

    fun galleryIndex(index:Int,count:Int):Boolean {
        require(count in 4..MAX_FRAMES && index in 0 until count)
        return index==0 || index==(count-1)/2 || index==count-1
    }
    fun maxWidth(index:Int,count:Int)=if(galleryIndex(index,count))960 else 640
    fun maxBytes(index:Int,count:Int)=if(galleryIndex(index,count))GALLERY_BYTES else TRACKING_BYTES

    fun totalBytesCap(count:Int):Int {
        require(count in 4..MAX_FRAMES)
        return (0 until count).sumOf {maxBytes(it,count)}
    }
}

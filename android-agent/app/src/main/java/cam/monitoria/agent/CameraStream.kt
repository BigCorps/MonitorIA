package cam.monitoria.agent

import java.io.File

/** Shared verified-video contract for RTSP pull and authenticated local RTMP push.
 * Each source owns the same FrameSurface, MP4 ring and bounded JPEG sampling path.
 */
internal interface CameraStream {
    val lastFrame: Long
    val framesObserved: Long
    fun stalled(now: Long): Boolean
    fun excessiveFrameRate(): Boolean
    fun videoState(): String
    fun buildSaleMp4(startMs: Long, endMs: Long, requestId: String, workdir: File): AndroidMp4Assembler.Clip
    /** Credential-free diagnosis while the authorized source is offline. */
    fun connectionHint():String? = null
    fun release()
}

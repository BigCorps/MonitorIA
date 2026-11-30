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
    /** A finalized MP4 segment remains usable even if the 15-second
     * health badge is temporarily stale. Never claim a video with no
     * finalized segment in the active source. */
    fun canProvideClip():Boolean = videoState()=="recording"
    fun buildSaleMp4(startMs:Long,endMs:Long,requestId:String,workdir:File,
                    keepWorking:()->Boolean={true}):AndroidMp4Assembler.Clip
    /** Credential-free diagnosis while the authorized source is offline. */
    fun connectionHint():String? = null
    /** PDV lifecycle must drain both media threads before admitting a replacement. */
    fun awaitReleased(timeoutMs:Long):Boolean
    fun releaseFailed():Boolean=false
    fun stalledStage(now:Long):String?=null
    fun release()
}

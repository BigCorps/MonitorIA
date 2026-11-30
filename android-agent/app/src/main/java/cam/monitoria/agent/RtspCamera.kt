package cam.monitoria.agent

import android.content.Context
import java.io.File
import kotlin.math.roundToInt
import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.media3.common.MediaItem
import androidx.media3.common.C
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.exoplayer.rtsp.RtspMediaSource

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
internal class RtspCamera(context:Context,url:String,onFrame:(Bitmap,Long)->Unit,private val failure:()->Unit,hardwareRequired:Boolean=true,sampleIntervalMs:Long=1000,onSampleTimestamp:(Long,Long)->Unit={_,_->},shouldSample:(Long)->Boolean={true},videoRoot:File?=null,forceTcp:Boolean=true,onPlaybackError:(PlaybackException)->Unit={},owner:Handler=Handler(Looper.getMainLooper()),shouldRecord:()->Boolean={true}) : CameraStream {
    @Volatile override var lastFrame=0L;private set
    @Volatile override var framesObserved=0L;private set
    val startedAt=SystemClock.elapsedRealtime()
    private var activePlayer:ExoPlayer?=null
    private var releaseTimedOut=false
    private val surface=FrameSurface(onFrame,{lastFrame=it;framesObserved++},failure,{target->
        activePlayer?.let {player->player.setVideoSurface(target);player.prepare();player.playWhenReady=true}
    },sampleIntervalMs,onSampleTimestamp,shouldSample,videoRoot,owner,shouldRecord)
    init {
        androidx.media3.common.util.Log.setLogLevel(androidx.media3.common.util.Log.LOG_LEVEL_OFF)
        androidx.media3.common.util.Log.setLogStackTraces(false)
        require(hardwareRequired || BuildConfig.DEBUG)
        require(Looper.myLooper()==owner.looper)
        val renderer=DefaultRenderersFactory(context).setEnableDecoderFallback(false).setMediaCodecSelector { mime,secure,tunnel ->
            MediaCodecSelector.DEFAULT.getDecoderInfos(mime,secure,tunnel).filter {(it.hardwareAccelerated || !hardwareRequired) && mime=="video/avc"}
        }
        val buffers=DefaultLoadControl.Builder().setBufferDurationsMs(500,1500,250,500).setTargetBufferBytes(2*1024*1024).setPrioritizeTimeOverSizeThresholds(false).build()
        try {
        val player=ExoPlayer.Builder(context,renderer).setLoadControl(buffers).setLooper(owner.looper).build()
        activePlayer=player
        player.trackSelectionParameters=player.trackSelectionParameters.buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_AUDIO,true).setTrackTypeDisabled(C.TRACK_TYPE_TEXT,true).build()
        player.addListener(object:Player.Listener {
            override fun onPlayerError(error:PlaybackException){
                if((error.cause as? androidx.media3.exoplayer.ExoTimeoutException)?.timeoutOperation==
                    androidx.media3.exoplayer.ExoTimeoutException.TIMEOUT_OPERATION_RELEASE)releaseTimedOut=true
                onPlaybackError(error);failure()
            }
            override fun onVideoSizeChanged(videoSize:VideoSize){
                val format=player.videoFormat
                val rate=(format?.frameRate ?: 15f).let {if(it.isFinite()&&it>0f)it.roundToInt() else 15}
                surface.updateVideoSize(videoSize.width,videoSize.height,rate)
            }
        })
        // TCP avoids UDP socket races behind kiosk LAN/firewall; no audio and no software decoder fallback.
        val origin=java.net.URI(url)
        val lan=LocalLanDiscovery(context).networkForCamera(origin.host)
        // Synthetic loopback in debug instrumentation is the only exception:
        // production may never send camera credentials over a non-LAN route.
        require(lan!=null || (BuildConfig.DEBUG && origin.host=="127.0.0.1")) { "camera_not_on_local_lan" }
        player.setMediaSource(RtspMediaSource.Factory().setSocketFactory(PinnedRtspSocketFactory(origin.host,if(origin.port>0)origin.port else 554,lan?.socketFactory)).setDebugLoggingEnabled(false).setForceUseRtpTcp(forceTcp).setTimeoutMs(10_000).createMediaSource(MediaItem.fromUri(url)))
        }catch(e:Exception){
            val released=runCatching {
                release()
                owner.looper==Looper.getMainLooper() || awaitReleased(15_000L)
            }.getOrDefault(false)
            if(owner.looper!=Looper.getMainLooper() && !released)throw PdvMediaCleanupIncomplete()
            throw e
        }
    }
    // Video rate/resolution are constrained by the device's *hardware codec*,
    // available memory and thermal headroom, not a fixed 15fps/640x360 pilot ceiling.
    override fun excessiveFrameRate()=false
    override fun videoState()=surface.videoState()
    override fun canProvideClip()=surface.hasFinalizedSegment()
    override fun buildSaleMp4(startMs:Long,endMs:Long,requestId:String,workdir:File,
                              keepWorking:()->Boolean):AndroidMp4Assembler.Clip =
        surface.assembleVideoClip(startMs,endMs,requestId,workdir,keepWorking)
    override fun stalled(now:Long)=now-(if(lastFrame==0L)startedAt else lastFrame)>15_000
    fun awaitRelease(timeout:Long)=awaitReleased(timeout)
    override fun awaitReleased(timeoutMs:Long)=surface.awaitReleased(timeoutMs) && !releaseTimedOut
    override fun releaseFailed()=releaseTimedOut || surface.releaseFailed()
    override fun stalledStage(now:Long)=surface.stalledStage(now)
    override fun release(){try {activePlayer?.release()} finally {activePlayer=null;surface.release()}}
}

package cam.monitoria.agent

import android.graphics.Bitmap
import android.graphics.SurfaceTexture
import android.opengl.EGL14
import android.opengl.EGLExt
import android.opengl.EGLConfig
import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.view.Surface
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Offscreen GPU downsample. No Activity/View required. CPU readback is capped to one 320x180 sample/s. */
class FrameSurface(private val onFrame:(Bitmap,Long)->Unit,private val onRealFrame:(Long)->Unit,private val onFailure:()->Unit,private val onReady:(Surface)->Unit,private val sampleIntervalMs:Long=1000,private val onSampleTimestamp:(Long,Long)->Unit={_,_->},private val shouldSample:(Long)->Boolean={true},private val videoRoot:File?=null,private val owner:Handler=Handler(android.os.Looper.getMainLooper()),private val shouldRecord:()->Boolean={true}) {
    companion object {private val permits=java.util.concurrent.Semaphore(2)}
    private val reserved=permits.tryAcquire().also {check(it){"decoder_slots_busy"}}
    private val closed=java.util.concurrent.atomic.AtomicBoolean(false)
    private val releaseDone=CountDownLatch(1)
    private var releaseSucceeded=false
    private val thread=HandlerThread("monitoria-frame",if(BuildConfig.PDV_CHANNEL)android.os.Process.THREAD_PRIORITY_BACKGROUND else android.os.Process.THREAD_PRIORITY_DEFAULT).apply {start()}
    private val handler=Handler(thread.looper)
    lateinit var surface:Surface; private set
    private lateinit var texture:SurfaceTexture
    private var display=EGL14.EGL_NO_DISPLAY
    private var eglContext=EGL14.EGL_NO_CONTEXT
    private var eglSurface=EGL14.EGL_NO_SURFACE
    private var eglEncoderSurface=EGL14.EGL_NO_SURFACE
    private var eglConfig:EGLConfig?=null
    @Volatile private var videoRecorder:HardwareMp4Ring?=null
    @Volatile private var recordingState:String="initializing"
    private var nativeWidth=640
    private var nativeHeight=360
    private var nativeFps=15
    private var lastSample=0L
    @Volatile private var released=false
    @Volatile private var activeSince=SystemClock.elapsedRealtime()
    @Volatile private var stage="surface_initialize"
    internal fun stalledStage(now:Long)=stage.takeIf {PdvConnectivityGuard.workStalled(activeSince,now)}
    private var program=0
    private val pixels=ByteBuffer.allocateDirect(320*180*4).order(ByteOrder.nativeOrder())
    private val transform=FloatArray(16)
    private val vertices=ByteBuffer.allocateDirect(8*4).order(ByteOrder.nativeOrder()).asFloatBuffer().apply {
        put(floatArrayOf(-1f,-1f,1f,-1f,-1f,1f,1f,1f))
        position(0)
    }
    private var vertexLocation=-1
    private var transformLocation=-1
    private var samplerLocation=-1
    init {
        require(sampleIntervalMs==1000L || sampleIntervalMs==250L)
        handler.post {
            try {initialize();owner.post {if(!released)try {onReady(surface)}catch(_:Exception){onFailure();release()}}}
            catch(_:Exception){onFailure();release()}
            finally {activeSince=0L}
        }
    }
    private fun shader(type:Int,source:String):Int = GLES20.glCreateShader(type).also { GLES20.glShaderSource(it,source);GLES20.glCompileShader(it);val ok=IntArray(1);GLES20.glGetShaderiv(it,GLES20.GL_COMPILE_STATUS,ok,0);check(ok[0]!=0) }
    private fun initialize() {
        display=EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY);check(display!=EGL14.EGL_NO_DISPLAY)
        check(EGL14.eglInitialize(display,IntArray(2),0,IntArray(2),1))
        val configs=arrayOfNulls<EGLConfig>(1);val count=IntArray(1)
        check(EGL14.eglChooseConfig(display,intArrayOf(EGL14.EGL_RED_SIZE,8,EGL14.EGL_GREEN_SIZE,8,EGL14.EGL_BLUE_SIZE,8,EGL14.EGL_RENDERABLE_TYPE,EGL14.EGL_OPENGL_ES2_BIT,EGL14.EGL_SURFACE_TYPE,EGL14.EGL_PBUFFER_BIT or EGL14.EGL_WINDOW_BIT,EGLExt.EGL_RECORDABLE_ANDROID,1,EGL14.EGL_NONE),0,configs,0,1,count,0)&&count[0]>0)
        eglConfig=configs[0]
        eglContext=EGL14.eglCreateContext(display,configs[0],EGL14.EGL_NO_CONTEXT,intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION,2,EGL14.EGL_NONE),0)
        eglSurface=EGL14.eglCreatePbufferSurface(display,configs[0],intArrayOf(EGL14.EGL_WIDTH,320,EGL14.EGL_HEIGHT,180,EGL14.EGL_NONE),0)
        check(EGL14.eglMakeCurrent(display,eglSurface,eglSurface,eglContext))
        program=GLES20.glCreateProgram()
        GLES20.glAttachShader(program,shader(GLES20.GL_VERTEX_SHADER,"attribute vec2 a; varying vec2 uv; uniform mat4 t; void main(){gl_Position=vec4(a,0.,1.);uv=(t*vec4((a.x+1.)/2.,(1.-a.y)/2.,0.,1.)).xy;}"))
        GLES20.glAttachShader(program,shader(GLES20.GL_FRAGMENT_SHADER,"#extension GL_OES_EGL_image_external : require\nprecision mediump float;varying vec2 uv;uniform samplerExternalOES s;void main(){gl_FragColor=texture2D(s,uv);}"))
        GLES20.glLinkProgram(program)
        vertexLocation=GLES20.glGetAttribLocation(program,"a")
        transformLocation=GLES20.glGetUniformLocation(program,"t")
        samplerLocation=GLES20.glGetUniformLocation(program,"s")
        check(vertexLocation>=0 && transformLocation>=0 && samplerLocation>=0)
        val ids=IntArray(1);GLES20.glGenTextures(1,ids,0);GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,ids[0])
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,GLES20.GL_TEXTURE_MIN_FILTER,GLES20.GL_LINEAR)
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,GLES20.GL_TEXTURE_MAG_FILTER,GLES20.GL_LINEAR)
        texture=SurfaceTexture(ids[0]).apply {setDefaultBufferSize(640,360)}
        surface=Surface(texture)
        beginVideoEncoding()
        texture.setOnFrameAvailableListener({
            if(!released)try {
                stage="surface_frame";activeSince=SystemClock.elapsedRealtime()
                texture.updateTexImage();val now=SystemClock.elapsedRealtime();onRealFrame(now)
                if(shouldRecord()){
                    if(recordingState=="video_resource_paused")beginVideoEncoding()
                    encodeVideoFrame()
                }else if(videoRoot!=null && recordingState!="video_resource_paused"){
                    stopVideoEncoding()
                    recordingState="video_resource_paused"
                }
                if(now-lastSample>=sampleIntervalMs&&shouldSample(now)){lastSample=now;sample(now)}
            }catch(_:Exception){onFailure()}
            finally {activeSince=0L}
        },handler)
    }
    private fun render(width:Int,height:Int) {
        GLES20.glViewport(0,0,width,height);GLES20.glUseProgram(program)
        texture.getTransformMatrix(transform)
        GLES20.glUniformMatrix4fv(transformLocation,1,false,transform,0)
        GLES20.glUniform1i(samplerLocation,0)
        GLES20.glEnableVertexAttribArray(vertexLocation)
        GLES20.glVertexAttribPointer(vertexLocation,2,GLES20.GL_FLOAT,false,0,vertices)
        GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP,0,4)
    }
    private fun sample(now:Long) {
        render(320,180)
        pixels.clear();GLES20.glReadPixels(0,0,320,180,GLES20.GL_RGBA,GLES20.GL_UNSIGNED_BYTE,pixels)
        check(GLES20.glGetError()==GLES20.GL_NO_ERROR)
        pixels.rewind();val bitmap=Bitmap.createBitmap(320,180,Bitmap.Config.ARGB_8888);bitmap.copyPixelsFromBuffer(pixels);onSampleTimestamp(now,texture.timestamp);stage="detector_sample";onFrame(bitmap,now)
    }

    private fun beginVideoEncoding() {
        if(videoRoot==null) { recordingState="disabled";return }
        if(!shouldRecord()){recordingState="video_resource_paused";return}
        try {
            val encoder=HardwareMp4Ring(videoRoot,nativeWidth,nativeHeight,nativeFps)
            val surface=EGL14.eglCreateWindowSurface(display,eglConfig,encoder.inputSurface,intArrayOf(EGL14.EGL_NONE),0)
            if(surface==EGL14.EGL_NO_SURFACE) { encoder.close();error("video_encoder_egl_unavailable") }
            videoRecorder=encoder
            eglEncoderSurface=surface
            recordingState="recording"
        } catch (_:Exception) {
            recordingState="video_hardware_unavailable"
        }
    }
    private fun stopVideoEncoding() {
        val encoder=videoRecorder
        videoRecorder=null
        if(eglEncoderSurface!=EGL14.EGL_NO_SURFACE) {
            EGL14.eglMakeCurrent(display,eglSurface,eglSurface,eglContext)
            EGL14.eglDestroySurface(display,eglEncoderSurface)
            eglEncoderSurface=EGL14.EGL_NO_SURFACE
        }
        runCatching { encoder?.close() }
    }
    private fun encodeVideoFrame() {
        val encoder=videoRecorder?:return
        if(!encoder.clockIsValid()) {
            recordingState="video_clock_discontinuity"
            stopVideoEncoding()
            beginVideoEncoding()
            return
        }
        try {
            encoder.drain()
            check(EGL14.eglMakeCurrent(display,eglEncoderSurface,eglEncoderSurface,eglContext))
            try {
                render(nativeWidth,nativeHeight)
                check(EGLExt.eglPresentationTimeANDROID(display,eglEncoderSurface,SystemClock.elapsedRealtimeNanos()))
                check(EGL14.eglSwapBuffers(display,eglEncoderSurface))
            } finally {
                check(EGL14.eglMakeCurrent(display,eglSurface,eglSurface,eglContext))
            }
            encoder.drain()
        } catch (_:Exception) {
            recordingState="video_encoder_failed"
            stopVideoEncoding()
            // JPEG motion capture continues, but the camera is not video-healthy.
        }
    }
    fun updateVideoSize(width:Int,height:Int,fps:Int) {
        if(width<32 || height<32) return
        handler.post {
            if(released)return@post
            stage="surface_resize";activeSince=SystemClock.elapsedRealtime()
            try {
            val w=width - width%2;val h=height - height%2
            val desiredFps=fps.coerceIn(1,120)
            if(nativeWidth!=w || nativeHeight!=h || nativeFps!=desiredFps) {
                stopVideoEncoding()
                nativeWidth=w;nativeHeight=h;nativeFps=desiredFps
                if(::texture.isInitialized)texture.setDefaultBufferSize(width,height)
                beginVideoEncoding()
            }
            }finally{activeSince=0L}
        }
    }
    /** CPU-free snapshot: writer timestamp is volatile and does not
     * traverse disk or block the UI/event loop. */
    fun hasFinalizedSegment():Boolean=(videoRecorder?.lastFinalizedAtMs ?: 0L)>0L
    fun videoState():String {
        val current = videoRecorder ?: return recordingState
        val last = current.lastFinalizedAtMs
        return if (recordingState == "recording" &&
                   last > 0 && System.currentTimeMillis() - last in 0..15_000)
            "recording"
        else "video_awaiting_closed_segment"
    }
    internal fun assembleVideoClip(startMs:Long,endMs:Long,requestId:String,workdir:File,
                                  keepWorking:()->Boolean):AndroidMp4Assembler.Clip {
        require(requestId.matches(Regex("[a-fA-F0-9-]{36}")))
        // Request an immediate sync-frame, then wait for the final closed MP4;
        // never read the active .writing file or create a fabricated coverage.
        val recorder=videoRecorder?:error("video_recorder_unavailable")
        val posted=java.util.concurrent.CountDownLatch(1)
        handler.post {runCatching {if(keepWorking())recorder.requestSegmentBoundary()};posted.countDown()}
        check(posted.await(3,TimeUnit.SECONDS)){"video_encoder_not_responding"}
        val deadline=SystemClock.elapsedRealtime()+7000
        while(SystemClock.elapsedRealtime()<deadline) {
            if(!keepWorking())throw VideoWorkPaused()
            if(recorder.store.list().lastOrNull()?.endMs ?: 0 >= endMs-1500)break
            Thread.sleep(150)
        }
        return AndroidMp4Assembler.assemble(recorder.store,startMs,endMs,File(workdir,"clip.mp4"),keepWorking)
    }

    fun release(){
        released=true
        if(!closed.compareAndSet(false,true))return
        handler.post {try {
            if(::texture.isInitialized)texture.setOnFrameAvailableListener(null)
            stopVideoEncoding()
            if(::surface.isInitialized)surface.release()
            if(::texture.isInitialized)texture.release()
            if(display!=EGL14.EGL_NO_DISPLAY){GLES20.glDeleteProgram(program);EGL14.eglMakeCurrent(display,EGL14.EGL_NO_SURFACE,EGL14.EGL_NO_SURFACE,EGL14.EGL_NO_CONTEXT);EGL14.eglDestroySurface(display,eglSurface);EGL14.eglDestroyContext(display,eglContext);EGL14.eglTerminate(display)}
            releaseSucceeded=true
        }catch(_:Exception){
            // The PDV media owner treats incomplete native teardown as a stall.
        }finally{if(reserved)permits.release();releaseDone.countDown();thread.quitSafely()}}
    }
    internal fun releaseFailed()=releaseDone.count==0L && !releaseSucceeded
    fun awaitReleased(timeout:Long)=releaseDone.await(timeout,TimeUnit.MILLISECONDS) && releaseSucceeded
}

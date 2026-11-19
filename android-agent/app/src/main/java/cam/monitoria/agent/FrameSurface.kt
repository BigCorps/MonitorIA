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
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Offscreen GPU downsample. No Activity/View required. CPU readback is capped to one 320x180 sample/s. */
class FrameSurface(private val onFrame:(Bitmap,Long)->Unit,private val onRealFrame:(Long)->Unit,private val onFailure:()->Unit,private val onReady:(Surface)->Unit,private val sampleIntervalMs:Long=1000,private val onSampleTimestamp:(Long,Long)->Unit={_,_->},private val shouldSample:(Long)->Boolean={true}) {
    companion object {private val permits=java.util.concurrent.Semaphore(2)}
    private val reserved=permits.tryAcquire().also {check(it){"decoder_slots_busy"}}
    private val closed=java.util.concurrent.atomic.AtomicBoolean(false)
    private val releaseDone=CountDownLatch(1)
    private val thread=HandlerThread("monitoria-frame").apply {start()}
    private val handler=Handler(thread.looper)
    lateinit var surface:Surface; private set
    private lateinit var texture:SurfaceTexture
    private var display=EGL14.EGL_NO_DISPLAY
    private var eglContext=EGL14.EGL_NO_CONTEXT
    private var eglSurface=EGL14.EGL_NO_SURFACE
    private var lastSample=0L
    @Volatile private var released=false
    private var program=0
    private val pixels=ByteBuffer.allocateDirect(320*180*4).order(ByteOrder.nativeOrder())
    init {
        require(sampleIntervalMs==1000L || sampleIntervalMs==250L)
        handler.post {
            try {initialize();Handler(android.os.Looper.getMainLooper()).post {if(!released)onReady(surface)}}
            catch(_:Exception){onFailure();release()}
        }
    }
    private fun shader(type:Int,source:String):Int = GLES20.glCreateShader(type).also { GLES20.glShaderSource(it,source);GLES20.glCompileShader(it);val ok=IntArray(1);GLES20.glGetShaderiv(it,GLES20.GL_COMPILE_STATUS,ok,0);check(ok[0]!=0) }
    private fun initialize() {
        display=EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY);check(display!=EGL14.EGL_NO_DISPLAY)
        check(EGL14.eglInitialize(display,IntArray(2),0,IntArray(2),1))
        val configs=arrayOfNulls<EGLConfig>(1);val count=IntArray(1)
        check(EGL14.eglChooseConfig(display,intArrayOf(EGL14.EGL_RED_SIZE,8,EGL14.EGL_GREEN_SIZE,8,EGL14.EGL_BLUE_SIZE,8,EGL14.EGL_RENDERABLE_TYPE,EGL14.EGL_OPENGL_ES2_BIT,EGL14.EGL_SURFACE_TYPE,EGL14.EGL_PBUFFER_BIT,EGL14.EGL_NONE),0,configs,0,1,count,0)&&count[0]>0)
        eglContext=EGL14.eglCreateContext(display,configs[0],EGL14.EGL_NO_CONTEXT,intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION,2,EGL14.EGL_NONE),0)
        eglSurface=EGL14.eglCreatePbufferSurface(display,configs[0],intArrayOf(EGL14.EGL_WIDTH,320,EGL14.EGL_HEIGHT,180,EGL14.EGL_NONE),0)
        check(EGL14.eglMakeCurrent(display,eglSurface,eglSurface,eglContext))
        program=GLES20.glCreateProgram()
        GLES20.glAttachShader(program,shader(GLES20.GL_VERTEX_SHADER,"attribute vec2 a; varying vec2 uv; uniform mat4 t; void main(){gl_Position=vec4(a,0.,1.);uv=(t*vec4((a.x+1.)/2.,(1.-a.y)/2.,0.,1.)).xy;}"))
        GLES20.glAttachShader(program,shader(GLES20.GL_FRAGMENT_SHADER,"#extension GL_OES_EGL_image_external : require\nprecision mediump float;varying vec2 uv;uniform samplerExternalOES s;void main(){gl_FragColor=texture2D(s,uv);}"))
        GLES20.glLinkProgram(program)
        val ids=IntArray(1);GLES20.glGenTextures(1,ids,0);GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,ids[0])
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,GLES20.GL_TEXTURE_MIN_FILTER,GLES20.GL_LINEAR)
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,GLES20.GL_TEXTURE_MAG_FILTER,GLES20.GL_LINEAR)
        texture=SurfaceTexture(ids[0]).apply {setDefaultBufferSize(640,360)}
        surface=Surface(texture)
        texture.setOnFrameAvailableListener({
            if(!released)try {
                texture.updateTexImage();val now=SystemClock.elapsedRealtime();onRealFrame(now)
                if(now-lastSample>=sampleIntervalMs&&shouldSample(now)){lastSample=now;sample(now)}
            }catch(_:Exception){onFailure()}
        },handler)
    }
    private fun sample(now:Long) {
        GLES20.glViewport(0,0,320,180);GLES20.glUseProgram(program)
        val transform=FloatArray(16);texture.getTransformMatrix(transform)
        GLES20.glUniformMatrix4fv(GLES20.glGetUniformLocation(program,"t"),1,false,transform,0)
        GLES20.glUniform1i(GLES20.glGetUniformLocation(program,"s"),0)
        val vertices=ByteBuffer.allocateDirect(8*4).order(ByteOrder.nativeOrder()).asFloatBuffer().apply {put(floatArrayOf(-1f,-1f,1f,-1f,-1f,1f,1f,1f));position(0)}
        val a=GLES20.glGetAttribLocation(program,"a");GLES20.glEnableVertexAttribArray(a);GLES20.glVertexAttribPointer(a,2,GLES20.GL_FLOAT,false,0,vertices)
        GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP,0,4);pixels.clear();GLES20.glReadPixels(0,0,320,180,GLES20.GL_RGBA,GLES20.GL_UNSIGNED_BYTE,pixels)
        check(GLES20.glGetError()==GLES20.GL_NO_ERROR)
        pixels.rewind();val bitmap=Bitmap.createBitmap(320,180,Bitmap.Config.ARGB_8888);bitmap.copyPixelsFromBuffer(pixels);onSampleTimestamp(now,texture.timestamp);onFrame(bitmap,now)
    }
    fun release(){
        released=true
        if(!closed.compareAndSet(false,true))return
        handler.post {try {
            if(::surface.isInitialized)surface.release()
            if(::texture.isInitialized)texture.release()
            if(display!=EGL14.EGL_NO_DISPLAY){GLES20.glDeleteProgram(program);EGL14.eglMakeCurrent(display,EGL14.EGL_NO_SURFACE,EGL14.EGL_NO_SURFACE,EGL14.EGL_NO_CONTEXT);EGL14.eglDestroySurface(display,eglSurface);EGL14.eglDestroyContext(display,eglContext);EGL14.eglTerminate(display)}
        }finally{if(reserved)permits.release();releaseDone.countDown();thread.quitSafely()}}
    }
    fun awaitReleased(timeout:Long)=releaseDone.await(timeout,TimeUnit.MILLISECONDS)
}

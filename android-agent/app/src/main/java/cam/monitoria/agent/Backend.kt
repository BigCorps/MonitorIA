package cam.monitoria.agent

import android.os.SystemClock
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.MultipartBody
import java.io.File
import java.io.FileInputStream
import java.net.URI
import java.security.MessageDigest
import okhttp3.Call
import okhttp3.Response
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.Base64
import java.util.concurrent.TimeUnit

interface AgentTransport {
    fun request(path:String,payload:JSONObject?=null):JSONObject
    fun completeVideo(path:String,payload:JSONObject):JSONObject=request(path,payload)
    /** Fail closed if a custom transport cannot enforce an HTTP deadline.
     * Fiscal media ACK must never be delayed by a best-effort AI POST. */
    fun submitFiscalVisual(payload:JSONObject,timeoutMs:Long):JSONObject =
        error("bounded_fiscal_visual_transport_required")
    fun upload(item:OfflineQueue.Item):JSONObject
    /** Signed uploads are only for server-issued video jobs, never arbitrary URLs. */
    fun uploadSigned(url:String,file:File,mime:String,timeoutMs:Long,
                     keepWorking:()->Boolean):Pair<Long,String> = error("signed_upload_unavailable")
}
internal class AgentOperationForbidden : IllegalStateException("agent_operation_forbidden")

class Backend(private val identity:JSONObject):AgentTransport {
    companion object {
        val ORIGINS=setOf("https://monitoria.cam","https://vip.monitoria.cam")
        private val client=OkHttpClient.Builder().connectTimeout(10,TimeUnit.SECONDS).readTimeout(40,TimeUnit.SECONDS).callTimeout(50,TimeUnit.SECONDS)
            .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false).build()
        private val completionClient=client.newBuilder().dispatcher(okhttp3.Dispatcher()).build()
        private val controlClient=client.newBuilder().dispatcher(okhttp3.Dispatcher()).build()
        private val pdvProbeClient=controlClient.newBuilder().connectTimeout(5,TimeUnit.SECONDS)
            .readTimeout(8,TimeUnit.SECONDS).writeTimeout(8,TimeUnit.SECONDS).callTimeout(12,TimeUnit.SECONDS).build()
        internal fun pdvProbePath(path:String):Boolean =
            path=="/api/agent/android/config" || path=="/api/agent/heartbeat" ||
                Regex("^/api/agent/cameras/[a-fA-F0-9-]{36}/(status|session)$").matches(path)
        private val pdvPermit=ThreadLocal<(() -> Boolean)?>()
        private val pdvCalls=mutableSetOf<Call>()

        internal fun setPdvPermit(permit:(() -> Boolean)?){
            if(!BuildConfig.PDV_CHANNEL)return
            if(permit==null)pdvPermit.remove() else pdvPermit.set(permit)
        }

        internal fun <T> withPdvPermit(permit:()->Boolean,work:()->T):T {
            val previous=pdvPermit.get()
            setPdvPermit(permit)
            try {return work()} finally {setPdvPermit(previous)}
        }

        fun cancelPdvNetworkPending(){
            // A synchronous Call can be canceled even before OkHttp registers
            // it with its dispatcher. The generation predicate fences any
            // worker which reached transport after that cancellation.
            synchronized(pdvCalls){pdvCalls.toList()}.forEach(Call::cancel)
        }

        internal fun <T> execute(call:Call,consume:(Response)->T):T {
            val allowed=pdvPermit.get()
            if(allowed!=null)synchronized(pdvCalls){
                if(!allowed())throw java.io.IOException("pdv_network_generation_changed")
                pdvCalls+=call
            }
            try {return call.execute().use(consume)}
            finally {if(allowed!=null)synchronized(pdvCalls){pdvCalls-=call}}
        }
        internal fun controlPath(path:String):Boolean =
            path=="/api/agent/android/config" || path=="/api/agent/heartbeat" ||
                Regex("^/api/agent/cameras/[a-fA-F0-9-]{36}/(status|session)$").matches(path) ||
                Regex("^/api/agent/android/cameras/[a-fA-F0-9-]{36}/events$").matches(path)
        // Cancel only the ordinary control lane; never interrupt a fiscal ACK.
        fun cancelControlPending(){controlClient.dispatcher.cancelAll()}
        fun cancelPending(){client.dispatcher.cancelAll();cancelControlPending()}
        internal fun exchange(origin:String,path:String,body:ByteArray?,token:String?=null,
                     proof:String?=null,timeoutMs:Long?=null,mediaCompletion:Boolean=false,
                     setupImage:SetupCameraImage?=null):JSONObject {
            require(origin in ORIGINS && path.startsWith("/api/agent/") && !path.contains("..") && !path.contains('?'))
            val b=Request.Builder().url(origin+path).header("Cache-Control","no-store")
            if(token!=null)b.header("Authorization","Bearer $token")
            if(proof!=null)b.header("x-monitoria-installation-proof",proof)
            if(body!=null)b.post(body.toRequestBody((if(setupImage==null)"application/json" else "image/jpeg").toMediaType()))
            if(setupImage!=null)b.header("X-MonitorIA-Captured-At",setupImage.capturedAt)
                .header("X-MonitorIA-Width",setupImage.width.toString())
                .header("X-MonitorIA-Height",setupImage.height.toString())
                .header("X-MonitorIA-Stream-Label","stream0")
            // Only the optional fiscal-analysis call may customize this timeout.
            // All other existing request/heartbeat/ACK contracts stay unchanged.
            val http=if(timeoutMs!=null) {
                require(timeoutMs in 1..FiscalMediaWorkPolicy.VISUAL_POST_MAX_MS)
                client.newBuilder().callTimeout(timeoutMs,TimeUnit.MILLISECONDS).build()
            } else if(mediaCompletion)completionClient else if(BuildConfig.PDV_CHANNEL && pdvProbePath(path))pdvProbeClient else if(controlPath(path))controlClient else client
            return execute(http.newCall(b.build())) { response ->
                if(response.code==401) throw SecurityException("authorization_paused")
                if(response.code==403) throw AgentOperationForbidden()
                require(response.isSuccessful) { "service_unavailable" }
                val source=response.body?.source() ?: error("empty_response")
                require(!source.request(1024*1024+1)) { "response_too_large" }
                JSONObject(source.readUtf8())
            }
        }
    }
    private val seed=Base64.getDecoder().decode(identity.getString("seed"))
    val origin=identity.getString("origin").also {require(it in ORIGINS)}
    val agent=identity.getString("agentId")
    override fun request(path:String,payload:JSONObject?):JSONObject {
        val bytes=payload?.toString()?.toByteArray() ?: ByteArray(0)
        return exchange(origin,path,if(payload==null)null else bytes,identity.getString("token"),Proof.header(seed,agent,if(payload==null)"GET" else "POST",origin+path,bytes))
    }
    internal fun sendSetupImage(cameraId:String,image:SetupCameraImage) {
        require(!BuildConfig.PDV_CHANNEL && cameraId.matches(Regex("[a-fA-F0-9-]{36}")) &&
            image.bytes.size in 1024..300_000)
        val path="/api/agent/cameras/$cameraId/snapshot"
        val receipt=exchange(origin,path,image.bytes,identity.getString("token"),
            Proof.header(seed,agent,"POST",origin+path,image.bytes),setupImage=image)
        check(receipt.optBoolean("ok") && receipt.optString("cameraId")==cameraId &&
            receipt.optString("assetId").isNotBlank())
    }
    override fun completeVideo(path:String,payload:JSONObject):JSONObject {
        val body=payload.toString().toByteArray()
        return exchange(origin,path,body,identity.getString("token"),
            Proof.header(seed,agent,"POST",origin+path,body),mediaCompletion=true)
    }
    override fun submitFiscalVisual(payload:JSONObject,timeoutMs:Long):JSONObject {
        require(timeoutMs in FiscalMediaWorkPolicy.VISUAL_POST_MIN_MS..
            FiscalMediaWorkPolicy.VISUAL_POST_MAX_MS)
        val deadline=SystemClock.elapsedRealtime()+timeoutMs
        val path="/api/agent/pdv/sequences"
        val bytes=payload.toString().toByteArray()
        val proof=Proof.header(seed,agent,"POST",origin+path,bytes)
        val remaining=deadline-SystemClock.elapsedRealtime()
        check(remaining>0L){"fiscal_visual_deadline"}
        return exchange(origin,path,bytes,identity.getString("token"),proof,remaining)
    }
    override fun uploadSigned(url:String,file:File,mime:String,timeoutMs:Long,
                              keepWorking:()->Boolean):Pair<Long,String> {
        require(timeoutMs in 1..FiscalMediaWorkPolicy.MAX_UPLOAD_MS)
        val deadline=SystemClock.elapsedRealtime()+timeoutMs
        fun checkUploadAllowed(){
            if(!keepWorking())throw VideoWorkPaused()
            check(SystemClock.elapsedRealtime()<deadline){"signed_upload_deadline"}
        }
        checkUploadAllowed()
        require(mime=="video/mp4" || mime=="image/jpeg")
        val uri=URI(url)
        val bucket=when { mime=="image/jpeg" -> "pdv-sale-frames"
            uri.path.startsWith("/storage/v1/object/upload/sign/event-clips/") -> "event-clips"
            else -> "pdv-sale-clips" }
        require(uri.scheme=="https" && uri.host=="xwejfayeackbrilipgrj.supabase.co" &&
            uri.port==-1 && uri.userInfo==null && uri.fragment==null &&
            uri.path.startsWith("/storage/v1/object/upload/sign/$bucket/") &&
            uri.rawQuery?.split("&")?.any {it.startsWith("token=")}==true) { "invalid_signed_upload_target" }
        require(file.isFile && file.length() > 0 && file.length() <= if(mime=="video/mp4")100L*1024*1024 else 524288L)
        val length=file.length()
        val digest=MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use {input->
            val block=ByteArray(65536)
            while(true) {
                checkUploadAllowed()
                val n=input.read(block)
                if(n<0)break
                digest.update(block,0,n)
            }
        }
        val sha=digest.digest().joinToString(""){"%02x".format(it)}
        val form=MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("file",file.name,file.asRequestBody(mime.toMediaType()))
            .addFormDataPart("cacheControl","3600").build()
        // A five-minute server clip claim must leave time for the immutable
        // completion ACK and optional bounded analysis; the SK210 must not
        // spend four minutes blocked on one signed storage upload.
        val request=Request.Builder().url(url).put(form).header("x-upsert","true").build()
        checkUploadAllowed()
        val remainingMs=(deadline-SystemClock.elapsedRealtime()).coerceAtLeast(1)
        // JPEG follows a successful MP4 PUT. Never reuse that connection
        // for the thumbnail: a stale pooled HTTP/2 stream must not stall
        // the next sale or consume the remaining fiscal claim.
        if(mime=="image/jpeg" && BuildConfig.PDV_CHANNEL){
            var sent=false
            for(attempt in 0..1){
                checkUploadAllowed()
                val budget=(deadline-SystemClock.elapsedRealtime()).coerceAtMost(10_000L)
                if(budget<=0L)break
                val isolated=client.newBuilder()
                    .connectionPool(okhttp3.ConnectionPool(0,1,TimeUnit.SECONDS))
                    .protocols(listOf(okhttp3.Protocol.HTTP_1_1))
                    .connectTimeout(budget,TimeUnit.MILLISECONDS)
                    .callTimeout(budget,TimeUnit.MILLISECONDS)
                    .writeTimeout(budget,TimeUnit.MILLISECONDS)
                    .readTimeout(budget,TimeUnit.MILLISECONDS).build()
                try{
                    val status=execute(isolated.newCall(request)){it.code}
                    if(status in 200..299){sent=true;break}
                    if(status!=429 && status !in 500..599)break
                }catch(e:java.io.IOException){
                    // An offline/generation change is not a retry permission.
                    checkUploadAllowed()
                    if(attempt==1)throw e
                }finally{isolated.connectionPool.evictAll()}
            }
            check(sent){"signed_preview_upload_failed"}
        }else{
            val videoClient=client.newBuilder().callTimeout(remainingMs,TimeUnit.MILLISECONDS)
                .writeTimeout(remainingMs,TimeUnit.MILLISECONDS).readTimeout(40,TimeUnit.SECONDS).build()
            execute(videoClient.newCall(request)) {require(it.isSuccessful){"signed_upload_failed"}}
        }
        require(file.length()==length){"video_file_changed_during_upload"}
        return length to sha
    }
    override fun upload(item:OfflineQueue.Item):JSONObject {
        val path=if(item.kind=="pdv")"/api/agent/android/cameras/${item.camera}/pdv/sequences" else "/api/agent/android/cameras/${item.camera}/events"
        return exchange(origin,path,item.payload,identity.getString("token"),Proof.header(seed,agent,"POST",origin+path,item.payload))
    }
}

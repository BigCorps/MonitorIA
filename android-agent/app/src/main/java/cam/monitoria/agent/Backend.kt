package cam.monitoria.agent

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.Base64
import java.util.concurrent.TimeUnit

interface AgentTransport {
    fun request(path:String,payload:JSONObject?=null):JSONObject
    fun upload(item:OfflineQueue.Item):JSONObject
}
class Backend(private val identity:JSONObject):AgentTransport {
    companion object {
        val ORIGINS=setOf("https://monitoria.cam","https://vip.monitoria.cam")
        private val client=OkHttpClient.Builder().connectTimeout(10,TimeUnit.SECONDS).readTimeout(40,TimeUnit.SECONDS).callTimeout(50,TimeUnit.SECONDS)
            .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false).build()
        fun cancelPending(){client.dispatcher.cancelAll()}
        fun exchange(origin:String,path:String,body:ByteArray?,token:String?=null,proof:String?=null):JSONObject {
            require(origin in ORIGINS && path.startsWith("/api/agent/") && !path.contains("..") && !path.contains('?'))
            val b=Request.Builder().url(origin+path).header("Cache-Control","no-store")
            if(token!=null)b.header("Authorization","Bearer $token")
            if(proof!=null)b.header("x-monitoria-installation-proof",proof)
            if(body!=null)b.post(body.toRequestBody("application/json".toMediaType()))
            client.newCall(b.build()).execute().use { response ->
                if(response.code==401||response.code==403) throw SecurityException("authorization_paused")
                require(response.isSuccessful) { "service_unavailable" }
                val source=response.body?.source() ?: error("empty_response")
                require(!source.request(1024*1024+1)) { "response_too_large" }
                return JSONObject(source.readUtf8())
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
    override fun upload(item:OfflineQueue.Item):JSONObject {
        val path=if(item.kind=="pdv")"/api/agent/android/cameras/${item.camera}/pdv/sequences" else "/api/agent/android/cameras/${item.camera}/events"
        return exchange(origin,path,item.payload,identity.getString("token"),Proof.header(seed,agent,"POST",origin+path,item.payload))
    }
}

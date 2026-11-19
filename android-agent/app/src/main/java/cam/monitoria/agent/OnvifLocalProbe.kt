package cam.monitoria.agent

import android.content.Context
import android.net.Network
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import org.w3c.dom.Element
import org.w3c.dom.Node
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.time.Instant
import javax.xml.parsers.DocumentBuilderFactory

/**
 * Read-only ONVIF media discovery. Runs on an operator-triggered worker thread.
 * Targets exactly one camera on the Android's Wi-Fi/Ethernet LAN. Never stores
 * credentials, follows redirects or sends credentials to returned XAddr hosts.
 */
internal class OnvifLocalProbe(private val context:Context) {
    data class Result(val streams:List<String>,val snapshots:List<String>,val notice:String)
    private val factory=DocumentBuilderFactory.newInstance().apply {
        isNamespaceAware=true
        setFeature("http://apache.org/xml/features/disallow-doctype-decl",true)
        setFeature("http://xml.org/sax/features/external-general-entities",false)
        setFeature("http://xml.org/sax/features/external-parameter-entities",false)
        setFeature("http://apache.org/xml/features/nonvalidating/load-external-dtd",false)
        isXIncludeAware=false
        isExpandEntityReferences=false
    }
    private fun esc(v:String)=v.replace("&","&amp;").replace("<","&lt;").replace(">","&gt;").replace("\"","&quot;").replace("'","&apos;")
    private fun element(node:Node,key:String):List<Element> {
        val found=(node as? Element)?.getElementsByTagNameNS("*",key)?:return emptyList()
        return (0 until found.length).mapNotNull {found.item(it) as? Element}
    }
    private fun parse(input:ByteArray):Element {
        require(input.size in 1..131072)
        return factory.newDocumentBuilder().parse(input.inputStream()).documentElement
    }
    private fun soap(body:String,user:String,pass:String):ByteArray {
        val nonce=ByteArray(16).also {java.security.SecureRandom().nextBytes(it)}
        val created=Instant.now().toString()
        val digest=MessageDigest.getInstance("SHA-1").digest(
            nonce+created.toByteArray(StandardCharsets.UTF_8)+pass.toByteArray(StandardCharsets.UTF_8))
        val header=if(user.isEmpty()) "" else
            "<wsse:Security xmlns:wsse=\"http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd\" " +
            "xmlns:wsu=\"http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd\">" +
            "<wsse:UsernameToken><wsse:Username>"+esc(user)+"</wsse:Username>" +
            "<wsse:Password Type=\"http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest\">" +
            Base64.encodeToString(digest,Base64.NO_WRAP)+"</wsse:Password>" +
            "<wsse:Nonce EncodingType=\"http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary\">" +
            Base64.encodeToString(nonce,Base64.NO_WRAP)+"</wsse:Nonce><wsu:Created>"+esc(created)+"</wsu:Created>" +
            "</wsse:UsernameToken></wsse:Security>"
        return ("<?xml version=\"1.0\" encoding=\"UTF-8\"?>"+
            "<s:Envelope xmlns:s=\"http://www.w3.org/2003/05/soap-envelope\" "+
            "xmlns:tds=\"http://www.onvif.org/ver10/device/wsdl\" "+
            "xmlns:trt=\"http://www.onvif.org/ver10/media/wsdl\" "+
            "xmlns:tt=\"http://www.onvif.org/ver10/schema\"><s:Header>"+header+
            "</s:Header><s:Body>"+body+"</s:Body></s:Envelope>").toByteArray(StandardCharsets.UTF_8)
    }
    private fun validateEndpoint(raw:String,host:String):URL {
        val uri=URI(raw)
        require(uri.scheme in listOf("http","https") && uri.host==host &&
            uri.userInfo==null && uri.fragment==null && uri.port in -1..65535 &&
            (uri.port==-1 || uri.port>0) && uri.rawPath.length<512)
        return uri.toURL()
    }
    private fun digestHeader(challenge:String,method:String,path:String,user:String,pass:String):String? {
        if(!challenge.startsWith("Digest ",true))return null
        val values=Regex("""(\w+)=(?:"([^"]*)"|([^,\s]+))""")
            .findAll(challenge.substringAfter(' ')).associate {it.groupValues[1].lowercase() to (it.groupValues[2].ifEmpty{_->it.groupValues[3]})}
        val realm=values["realm"]?:return null
        val nonce=values["nonce"]?:return null
        if(realm.length>256||nonce.length>256)return null
        val md5={v:String->MessageDigest.getInstance("MD5").digest(v.toByteArray(StandardCharsets.UTF_8)).joinToString(""){"%02x".format(it)}}
        val ha1=md5("$user:$realm:$pass")
        val ha2=md5("$method:$path")
        val cnonce=java.util.UUID.randomUUID().toString().replace("-","")
        val qop=values["qop"]?.split(",")?.map{it.trim()}?.firstOrNull{it=="auth"}
        val auth=if(qop!=null)md5("$ha1:$nonce:00000001:$cnonce:$qop:$ha2") else md5("$ha1:$nonce:$ha2")
        val common="Digest username=\""+user.replace("\"","")+
            "\", realm=\""+realm.replace("\"","")+
            "\", nonce=\""+nonce.replace("\"","")+
            "\", uri=\""+path+"\", response=\""+auth+"\""
        return common+(if(qop!=null)", algorithm=MD5, qop=auth, nc=00000001, cnonce=\"$cnonce\"" else "")
    }
    private fun exchange(network:Network,raw:String,host:String,user:String,pass:String,body:ByteArray?):ByteArray {
        val url=validateEndpoint(raw,host)
        val method=if(body==null)"GET" else "POST"
        val endpoint=(url.file.ifEmpty { "/" })
        var auth:String?=null
        repeat(2){iteration->
            val conn=(network.openConnection(url) as HttpURLConnection)
            try {
                conn.instanceFollowRedirects=false
                conn.connectTimeout=1300
                conn.readTimeout=1800
                conn.useCaches=false
                conn.requestMethod=method
                conn.setRequestProperty("Accept","application/soap+xml, image/jpeg")
                if(auth!=null)conn.setRequestProperty("Authorization",auth)
                else if(user.isNotEmpty())conn.setRequestProperty("Authorization","Basic "+
                    Base64.encodeToString("$user:$pass".toByteArray(StandardCharsets.UTF_8),Base64.NO_WRAP))
                if(body!=null){
                    conn.doOutput=true
                    conn.setRequestProperty("Content-Type","application/soap+xml; charset=utf-8")
                    conn.setFixedLengthStreamingMode(body.size)
                    conn.outputStream.use{it.write(body)}
                }
                val code=conn.responseCode
                if(code==401 && iteration==0 && user.isNotEmpty()){
                    val challenge=conn.getHeaderField("WWW-Authenticate").orEmpty()
                    auth=digestHeader(challenge,method,endpoint,user,pass)
                    if(auth==null)error("onvif_auth_rejected")
                }else {
                    require(code==200) { "onvif_http_failure" }
                    require(conn.contentLengthLong<=524288 && conn.contentLengthLong !=0L)
                    conn.inputStream.use { stream->
                        val bytes=java.io.ByteArrayOutputStream()
                        val chunk=ByteArray(4096)
                        while(true){val n=stream.read(chunk);if(n<0)break;require(bytes.size()+n<=524288);bytes.write(chunk,0,n)}
                        return bytes.toByteArray()
                    }
                }
            }finally{conn.disconnect()}
        }
        error("onvif_auth_rejected")
    }
    private fun post(network:Network,url:String,host:String,user:String,pass:String,body:String):Element =
        parse(exchange(network,url,host,user,pass,soap(body,user,pass)))
    private fun rtspCandidate(raw:String,host:String,user:String,pass:String):String? = runCatching {
        val uri=URI(raw.trim())
        require(uri.scheme.equals("rtsp",true) && uri.host==host && uri.fragment==null)
        val withoutUser="rtsp://"+host+(if(uri.port>0)":"+uri.port else "")+
            (uri.rawPath?.ifEmpty { "/" } ?: "/")+(uri.rawQuery?.let{"?$it"}?:"")
        val complete=LocalCameraTestPlan.withCredentials(withoutUser,user,pass)
        require(LocalCameraAddress.valid(complete))
        complete
    }.getOrNull()
    private fun snapshotCandidate(raw:String,host:String):String? =
        runCatching{validateEndpoint(raw,host).toExternalForm()}.getOrNull()
    fun probe(host:String,user:String,pass:String):Result {
        require(LanSubnet.privateIp(host)&&user.length<=100&&pass.length<=256)
        val network=LocalLanDiscovery(context).networkForCamera(host)
            ?:return Result(emptyList(),emptyList(),"O dispositivo não está acessível pela rede local do PDV.")
        var attempted=false
        var mediaFound=false
        val streams=LinkedHashSet<String>()
        val snapshots=LinkedHashSet<String>()
        // ONVIF's advertised XAddr is preferred, but discovery is inconsistent on many cameras.
        for(port in listOf(80,8899,8080,5000)){
            val device="http://$host:$port/onvif/device_service"
            val cap=runCatching{post(network,device,host,user,pass,"<tds:GetCapabilities><tds:Category>Media</tds:Category></tds:GetCapabilities>")}.getOrNull() ?:continue
            attempted=true
            val mediaXaddr=element(cap,"Media").flatMap {element(it,"XAddr")}.map {it.textContent.trim()}
                .firstOrNull {runCatching{validateEndpoint(it,host)}.isSuccess}
                ?:device.replace("device_service","media_service")
            val profiles=runCatching {post(network,mediaXaddr,host,user,pass,"<trt:GetProfiles/>")}.getOrNull()?:continue
            mediaFound=true
            for(profile in element(profiles,"Profiles").take(8)){
                val token=profile.getAttribute("token").takeIf{it.isNotEmpty()&&it.length<=128}?:continue
                val response=runCatching{post(network,mediaXaddr,host,user,pass,
                    "<trt:GetStreamUri><trt:StreamSetup><tt:Stream>RTP-Unicast</tt:Stream>"+
                    "<tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport></trt:StreamSetup>"+
                    "<trt:ProfileToken>"+esc(token)+"</trt:ProfileToken></trt:GetStreamUri>")}.getOrNull()
                if(response!=null)element(response,"Uri").mapNotNull{rtspCandidate(it.textContent,host,user,pass)}.forEach{streams.add(it)}
                val snap=runCatching{post(network,mediaXaddr,host,user,pass,
                    "<trt:GetSnapshotUri><trt:ProfileToken>"+esc(token)+"</trt:ProfileToken></trt:GetSnapshotUri>")}.getOrNull()
                if(snap!=null)element(snap,"Uri").mapNotNull{snapshotCandidate(it.textContent,host)}.forEach{snapshots.add(it)}
                if(streams.size>=4)break
            }
            if(streams.isNotEmpty() || snapshots.isNotEmpty())break
        }
        return Result(streams.toList().take(4),snapshots.toList().take(2),
            when {streams.isNotEmpty()->"A câmera informou endereços de vídeo. Vamos validar a imagem."
                snapshots.isNotEmpty()->"A câmera ofereceu uma imagem avulsa. Reprodução contínua ainda não foi confirmada."
                mediaFound->"A câmera respondeu, mas não informou um vídeo compatível."
                attempted->"A câmera respondeu. Os perfis de vídeo não puderam ser consultados."
                else->"A câmera não respondeu ao pedido de configuração. Verifique se o recurso está habilitado e a chave de acesso."})
    }
    fun fetchSnapshot(host:String,url:String,user:String,pass:String):Bitmap? {
        val network=LocalLanDiscovery(context).networkForCamera(host)?:return null
        val bytes=exchange(network,url,host,user,pass,null)
        if(bytes.size>524288 || bytes.size<100)return null
        return BitmapFactory.decodeByteArray(bytes,0,bytes.size)
    }
}

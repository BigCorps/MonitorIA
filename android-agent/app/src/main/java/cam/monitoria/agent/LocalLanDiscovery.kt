package cam.monitoria.agent

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.SocketTimeoutException
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Owner-initiated LAN-only discovery, mirroring the Windows/Linux two layers:
 * ONVIF WS-Discovery first; bounded TCP RTSP port scan second.
 * A detected port never automatically binds a fiscally authorized camera.
 */
internal data class LocalDeviceCandidate(
    val host: String, val ports: List<Int>, val onvif: Boolean, val rtspReplied: Boolean
) {
    fun label(): String = host + (if (ports.isEmpty()) "" else " :" + ports.joinToString(",")) +
        (if (onvif) " • ONVIF" else "") +
        (if (rtspReplied) " • RTSP respondeu" else if (ports.isNotEmpty()) " • porta TCP" else "")
}
internal data class LocalDiscoveryReport(val candidates: List<LocalDeviceCandidate>, val notice: String)

/** Never scan an Internet network or a range larger than /24. */
internal object LanSubnet {
    fun value(ip: String): Long? {
        val parts = ip.split(".")
        if (parts.size != 4 || parts.any { it.isEmpty() || it.length > 3 || it.any { c -> c !in '0'..'9' } }) return null
        val values = parts.map { it.toIntOrNull() ?: return null }
        if (values.any { it !in 0..255 }) return null
        return values.fold(0L) { n, part -> (n shl 8) or part.toLong() }
    }
    fun privateIp(ip: String): Boolean {
        val n = value(ip) ?: return false
        val a = (n ushr 24).toInt()
        val b = ((n ushr 16) and 255).toInt()
        return a == 10 || (a == 172 && b in 16..31) || (a == 192 && b == 168)
    }
    private fun mask(prefix: Int) = (0xffffffffL shl (32 - prefix)) and 0xffffffffL
    private fun format(n: Long) = (24 downTo 0 step 8).joinToString(".") { ((n ushr it) and 255L).toString() }
    fun hosts(ip: String, prefix: Int): List<String> {
        val n = value(ip) ?: return emptyList()
        if (!privateIp(ip) || prefix !in 1..30) return emptyList()
        val effective = maxOf(prefix,24)
        val mask = mask(effective)
        val start = n and mask
        val end = start or (0xffffffffL xor mask)
        return (start + 1 until end).asSequence().filter { it != n }.map(::format).toList()
    }
    fun contains(ip: String, prefix: Int, candidate: String): Boolean {
        if (!privateIp(ip) || !privateIp(candidate) || prefix !in 1..32) return false
        return (value(ip)!! and mask(prefix)) == (value(candidate)!! and mask(prefix))
    }
    fun broadcast(ip: String, prefix: Int): String? {
        val n = value(ip) ?: return null
        if (!privateIp(ip) || prefix !in 1..30) return null
        val m = mask(prefix)
        return format((n and m) or (0xffffffffL xor m))
    }
}

internal class LocalLanDiscovery(private val context: Context) {
    private data class Lane(val network: Network, val ip: String, val prefix: Int, val wifi: Boolean)
    private val ports = listOf(554,8554)
    private val probeMatch = Regex("""<(?:(?:[\w-]+):)?ProbeMatch(?:\s|>)""")
    private fun localLanes(): List<Lane> {
        val cm = context.getSystemService(ConnectivityManager::class.java)
        return cm.allNetworks.flatMap { network ->
            val caps = cm.getNetworkCapabilities(network) ?: return@flatMap emptyList()
            val wifi = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
            if (!wifi && !caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) return@flatMap emptyList()
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) return@flatMap emptyList()
            cm.getLinkProperties(network)?.linkAddresses.orEmpty().mapNotNull { link ->
                val address = link.address as? Inet4Address ?: return@mapNotNull null
                val ip = address.hostAddress ?: return@mapNotNull null
                if (LanSubnet.privateIp(ip)) Lane(network,ip,link.prefixLength,wifi) else null
            }
        }.distinctBy { Triple(it.network,it.ip,it.prefix) }.take(4)
    }

    /** Network address of this physical device; never return a mobile-data or VPN address. */
    fun localReceiverAddress():Pair<String,Int>? =
        localLanes().sortedByDescending { it.wifi }.firstOrNull()?.let { it.ip to it.prefix }

    /** Bind video sockets to the same permitted LAN where discovery found the IP. */
    fun networkForCamera(host: String): Network? =
        localLanes().firstOrNull { LanSubnet.contains(it.ip, it.prefix, host) }?.network

    fun scan(): LocalDiscoveryReport {
        val lanes = localLanes()
        if (lanes.isEmpty()) return LocalDiscoveryReport(emptyList(),
            "Nenhuma rede Wi-Fi/Ethernet IPv4 privada encontrada. Confira a rede do PDV.")
        val found = ConcurrentHashMap<String,LocalDeviceCandidate>()
        for (lane in lanes) runCatching { onvif(lane,found) }
        val executor = Executors.newFixedThreadPool(32)
        try {
            val tasks = lanes.flatMap { lane ->
                LanSubnet.hosts(lane.ip,lane.prefix).flatMap { ip ->
                    ports.map { port -> Callable {
                        val tested = tcpRtsp(lane.network,ip,port)
                        if(tested != null) found.compute(ip) { _,current ->
                            val old = current ?: LocalDeviceCandidate(ip,emptyList(),false,false)
                            old.copy(ports=(old.ports+port).distinct().sorted(),
                                rtspReplied=old.rtspReplied || tested)
                        }
                        Unit
                    } }
                }
            }
            executor.invokeAll(tasks,12,TimeUnit.SECONDS)
        } finally { executor.shutdownNow() }
        // A reachable TCP port alone is not evidence of a camera. Keep only
        // authenticated-independent RTSP responders or ONVIF discovery results.
        val result = found.values.filter { candidate ->
            (candidate.onvif || candidate.rtspReplied) &&
                lanes.any { LanSubnet.contains(it.ip,it.prefix,candidate.host) }
        }.sortedWith(compareByDescending<LocalDeviceCandidate> { it.rtspReplied }
            .thenByDescending { it.onvif }.thenBy { it.host }).take(40)
        val message = if(result.isEmpty())
            "Nenhuma câmera encontrada. Confira isolamento de rede e RTSP ou use o endereço manual."
        else "Encontrados " + result.size + " candidato(s). Selecione e valide a imagem da câmera correta."
        return LocalDiscoveryReport(result,message)
    }

    /**
     * Diagnoses one explicit operator-provided URL without ever transmitting
     * its username or password. Auth-required is not an auth failure.
     * A 200 DESCRIBE proves SDP availability, not decoded H264 frames.
     */
    fun diagnose(url: String): String {
        if(!LocalCameraAddress.valid(url)) return "URL RTSP privada inválida."
        val uri = java.net.URI(url)
        val host = uri.host ?: return "IP privado inválido."
        val port = if(uri.port > 0)uri.port else 554
        val lane = localLanes().firstOrNull { LanSubnet.contains(it.ip,it.prefix,host) }
            ?: return "A câmera não está na sub-rede Wi-Fi/Ethernet deste Android. Verifique isolamento ou IP atual."
        val path = (uri.rawPath?.ifBlank { "/" } ?: "/") +
            (if(uri.rawQuery != null) "?" + uri.rawQuery else "")
        val target = "rtsp://" + host + ":" + port + path
        val socket = lane.network.socketFactory.createSocket()
        try {
            val number = LanSubnet.value(host) ?: return "IP inválido."
            val ip = InetAddress.getByAddress(byteArrayOf(
                (number ushr 24).toByte(),(number ushr 16).toByte(),
                (number ushr 8).toByte(),number.toByte()))
            try {
                socket.connect(InetSocketAddress(ip,port),1800)
            } catch (_: SocketTimeoutException) {
                return "Tempo esgotado para " + host + ":" + port + ". IP antigo, rede isolada ou câmera inacessível."
            } catch (_: java.net.ConnectException) {
                return "Conexão recusada por " + host + ":" + port + ". Confira porta RTSP."
            } catch (_: Exception) {
                return "O Android não consegue alcançar o IP da câmera nesta rede."
            }
            socket.soTimeout=1600
            // RTSP URL in request excludes userinfo; never probe with secrets.
            val request = "DESCRIBE " + target +
                " RTSP/1.0\r\nCSeq: 1\r\nAccept: application/sdp\r\nUser-Agent: MonitorIA-Android-Discovery\r\n\r\n"
            socket.getOutputStream().write(request.toByteArray(StandardCharsets.US_ASCII))
            val line = java.io.BufferedReader(java.io.InputStreamReader(
                socket.getInputStream(),StandardCharsets.US_ASCII)).readLine()
            return when {
                line?.startsWith("RTSP/1.0 200") == true -> "RTSP respondeu: caminho válido (SDP). Inicie para confirmar quadros."
                line?.startsWith("RTSP/1.0 401") == true -> "Câmera alcançada: autenticação exigida. Credenciais ainda não foram testadas."
                line?.startsWith("RTSP/1.0 403") == true -> "Câmera alcançada: acesso negado. Verifique credenciais/permissões."
                line?.startsWith("RTSP/1.0 404") == true -> "Câmera alcançada: caminho do vídeo não existe. Ajuste perfil/canal."
                line?.startsWith("RTSP/") == true -> "RTSP respondeu: " + (line.take(40)) + ". Vídeo ainda não validado."
                else -> "Porta acessível, mas resposta RTSP não reconhecida. Verifique o serviço."
            }
        } catch (_: SocketTimeoutException) {
            return "Porta acessível, mas sem resposta RTSP ao DESCRIBE."
        } catch (_: Exception) {
            return "Falha no teste de RTSP. Verifique rede, endereço e câmera."
        } finally { runCatching { socket.close() } }
    }

    /** RTSP OPTIONS has no credentials; open TCP is not proof of a usable stream. */
    private fun tcpRtsp(network: Network,host: String,port: Int): Boolean? = try {
        network.socketFactory.createSocket().use { sock ->
            val n = LanSubnet.value(host)!!
            val bytes = byteArrayOf((n ushr 24).toByte(),(n ushr 16).toByte(),
                (n ushr 8).toByte(),n.toByte())
            sock.connect(InetSocketAddress(InetAddress.getByAddress(bytes),port),500)
            sock.soTimeout=400
            val request="OPTIONS rtsp://" + host + ":" + port +
                "/ RTSP/1.0\r\nCSeq: 1\r\nUser-Agent: MonitorIA-Discovery\r\n\r\n"
            sock.getOutputStream().write(request.toByteArray(StandardCharsets.US_ASCII))
            val line=java.io.BufferedReader(
                java.io.InputStreamReader(sock.getInputStream(),StandardCharsets.US_ASCII)).readLine()
            line?.startsWith("RTSP/1.") == true
        }
    } catch (_: SocketTimeoutException) { false }
      catch (_: Exception) { null }

    /** ONVIF Probe: send-only multicast + local broadcast, receive short unicast replies. */
    private fun onvif(lane: Lane,found: ConcurrentHashMap<String,LocalDeviceCandidate>) {
        val wifi = context.applicationContext.getSystemService(WifiManager::class.java)
        val lock = if(lane.wifi) wifi?.createMulticastLock("monitoria-discovery") else null
        try {
            lock?.setReferenceCounted(false)
            lock?.acquire()
            DatagramSocket(null).use { sock ->
                sock.reuseAddress=true
                sock.bind(InetSocketAddress(0))
                lane.network.bindSocket(sock)
                sock.broadcast=true
                sock.soTimeout=350
                val xml="<?xml version=\"1.0\" encoding=\"UTF-8\"?>" +
                    "<s:Envelope xmlns:s=\"http://www.w3.org/2003/05/soap-envelope\" " +
                    "xmlns:a=\"http://schemas.xmlsoap.org/ws/2004/08/addressing\" " +
                    "xmlns:d=\"http://schemas.xmlsoap.org/ws/2005/04/discovery\" " +
                    "xmlns:dn=\"http://www.onvif.org/ver10/network/wsdl\">" +
                    "<s:Header><a:MessageID>urn:uuid:" + UUID.randomUUID().toString() +
                    "</a:MessageID><a:To s:mustUnderstand=\"1\">" +
                    "urn:schemas-xmlsoap-org:ws:2005:04:discovery</a:To>" +
                    "<a:Action s:mustUnderstand=\"1\">" +
                    "http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</a:Action>" +
                    "</s:Header><s:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types>" +
                    "</d:Probe></s:Body></s:Envelope>"
                val bytes=xml.toByteArray(StandardCharsets.UTF_8)
                val destinations=listOfNotNull("239.255.255.250",LanSubnet.broadcast(lane.ip,lane.prefix))
                val until=System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(3400)
                var nextProbe=0L
                val buffer=ByteArray(8192)
                while(System.nanoTime()<until) {
                    val now=System.nanoTime()
                    if(now>=nextProbe) {
                        for(dest in destinations)runCatching {
                            sock.send(DatagramPacket(bytes,bytes.size,InetAddress.getByName(dest),3702))
                        }
                        nextProbe=now+TimeUnit.MILLISECONDS.toNanos(1100)
                    }
                    try {
                        val response=DatagramPacket(buffer,buffer.size)
                        sock.receive(response)
                        val host=response.address.hostAddress ?: continue
                        if(!LanSubnet.contains(lane.ip,lane.prefix,host))continue
                        val body=String(response.data,response.offset,response.length,StandardCharsets.UTF_8)
                        if(!probeMatch.containsMatchIn(body))continue
                        found.compute(host) { _,current ->
                            (current ?: LocalDeviceCandidate(host,emptyList(),false,false)).copy(onvif=true)
                        }
                    } catch (_: SocketTimeoutException) { /* next */ }
                }
            }
        } finally { if(lock?.isHeld==true)lock.release() }
    }
}

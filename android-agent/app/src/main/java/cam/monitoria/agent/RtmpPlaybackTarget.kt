package cam.monitoria.agent

import java.net.InetSocketAddress
import java.net.Socket
import java.net.URI
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

/** Explicit, operator-configured playback. The address is kept in Vault. */
internal class RtmpPlaybackTarget private constructor(private val uri: URI) {
    private val tls = uri.scheme == "rtmps"
    private val port = if (uri.port > 0) uri.port else if (tls) 443 else 1935
    private val path = uri.rawPath.removePrefix("/")
    val application: String = path.substringBefore('/')
    val stream: String = path.substringAfter('/') + (uri.rawQuery?.let { "?$it" } ?: "")
    val connectionUrl: String = "${uri.scheme}://${uri.rawAuthority}/$application"

    fun open(track: (Socket) -> Unit): Socket {
        val raw = Socket()
        try {
            track(raw)
            raw.soTimeout = 12_000
            raw.connect(InetSocketAddress(uri.host, port), 8_000)
            if (!tls) return raw
            val factory = SSLSocketFactory.getDefault() as SSLSocketFactory
            val secure = factory.createSocket(raw, uri.host, port, true) as SSLSocket
            track(secure)
            secure.sslParameters = secure.sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS" }
            secure.soTimeout = 12_000
            secure.startHandshake()
            return secure
        } catch (error: Exception) {
            raw.close()
            throw error
        }
    }

    companion object {
        private val dnsName = Regex("(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\\.)+[a-zA-Z]{2,63}")
        fun parse(value: String): RtmpPlaybackTarget? = runCatching {
            require(value.length in 1..1800 && value.none { it.isWhitespace() || it.isISOControl() })
            val uri = URI(value)
            val host = requireNotNull(uri.host)
            require(uri.rawUserInfo == null && uri.rawFragment == null && (uri.port == -1 || uri.port in 1..65535))
            require(when (uri.scheme) {
                "rtmp" -> LanSubnet.privateIp(host)
                "rtmps" -> dnsName.matches(host)
                else -> false
            })
            val parts = uri.rawPath.removePrefix("/").split('/')
            require(parts.size >= 2 && parts.all { it.isNotEmpty() && it != "." && it != ".." })
            RtmpPlaybackTarget(uri)
        }.getOrNull()
    }
}

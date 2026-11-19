package cam.monitoria.agent

import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import javax.net.SocketFactory

/** Pin every control-socket reconnection to the configured IPv4 endpoint, including SDP/RTSP redirects. */
class PinnedRtspSocketFactory(private val host:String,private val port:Int,private val lanSocketFactory:SocketFactory?=null):SocketFactory() {
    private val address:InetAddress
    init {
        val octets=host.split('.').map {it.toInt()};require(octets.size==4&&octets.all {it in 0..255}&&port in 1..65535)
        address=InetAddress.getByAddress(octets.map {it.toByte()}.toByteArray())
    }
    private fun check(target:String,targetPort:Int){if(target!=host || targetPort!=port)throw SecurityException("camera_redirect_not_authorized")}
    private fun localSocket():Socket=lanSocketFactory?.createSocket()?:Socket()
    override fun createSocket():Socket=throw UnsupportedOperationException("unbound_camera_socket_not_allowed")
    override fun createSocket(host:String,port:Int):Socket {check(host,port);return localSocket().apply {try {connect(InetSocketAddress(address,port),5000)}catch(e:Exception){close();throw e}}}
    override fun createSocket(address:InetAddress,port:Int):Socket = createSocket(address.hostAddress!!,port)
    override fun createSocket(host:String,port:Int,localHost:InetAddress,localPort:Int):Socket {check(host,port);return localSocket().apply {try {bind(InetSocketAddress(localHost,localPort));connect(InetSocketAddress(address,port),5000)}catch(e:Exception){close();throw e}}}
    override fun createSocket(address:InetAddress,port:Int,localHost:InetAddress,localPort:Int):Socket=createSocket(address.hostAddress!!,port,localHost,localPort)
}

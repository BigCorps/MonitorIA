package cam.monitoria.agent

import java.net.URI

/** Decoder frame gaps must not tear down the TCP listening port.
 * A camera that pushes to the old socket may not retry after the listener
 * is removed. Only a failed listener itself should be recreated.
 */
internal enum class RtmpReceiverCondition {
    RECEIVER_FAILED, AWAITING_CAMERA, CAMERA_CONNECTED_NO_FRAMES, FRAMES_RECENT
}
internal object RtmpReceiverRecovery {
    fun condition(receiverFailed:Boolean, publisherConnected:Boolean, hasDecodedFrame:Boolean, lastFrameAgeMs:Long):RtmpReceiverCondition =
        when {
            receiverFailed -> RtmpReceiverCondition.RECEIVER_FAILED
            hasDecodedFrame && lastFrameAgeMs in 0..14_999 -> RtmpReceiverCondition.FRAMES_RECENT
            publisherConnected -> RtmpReceiverCondition.CAMERA_CONNECTED_NO_FRAMES
            else -> RtmpReceiverCondition.AWAITING_CAMERA
        }
}
/** Local-only RTMP source. Configured after a decoded preview and kept in AES-GCM Vault. */
internal data class RtmpLocalBinding(
    val receiverIp: String,
    val publisherIp: String,
    val port: Int,
    val streamKey: String
) {
    val url: String get() = "rtmp://$receiverIp:$port/live/$streamKey"

    companion object {
        fun parse(url: String, publisherIp: String): RtmpLocalBinding {
            require(LanSubnet.privateIp(publisherIp)) { "rtmp_publisher_not_private" }
            val uri=URI(url)
            require(uri.scheme=="rtmp" && uri.rawUserInfo==null && uri.host!=null &&
                uri.fragment==null && uri.rawQuery==null && uri.port in listOf(1935,1945))
                { "rtmp_local_url_invalid" }
            require(LanSubnet.privateIp(uri.host)) { "rtmp_receiver_not_private" }
            val path=uri.rawPath.orEmpty()
            require(path.matches(Regex("/live/[A-Za-z0-9_-]{32}")))
                { "rtmp_stream_key_invalid" }
            require(uri.rawAuthority=="${uri.host}:${uri.port}") { "rtmp_authority_not_allowed" }
            return RtmpLocalBinding(uri.host,publisherIp,uri.port,path.substringAfterLast('/'))
        }
    }
}

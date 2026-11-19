package cam.monitoria.agent

import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import org.json.JSONObject
import java.net.URI
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

/** Exact pop-v1 bytes shared with agent/src/v104/request-proof.ts. No JSON canonicalization of bodies. */
object Proof {
    fun sha(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    fun b64(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    fun nonce() = b64(ByteArray(24).also { SecureRandom().nextBytes(it) })
    fun publicDer(seed: ByteArray) = byteArrayOf(0x30,0x2a,0x30,0x05,0x06,0x03,0x2b,0x65,0x70,0x03,0x21,0x00) + Ed25519PrivateKeyParameters(seed,0).generatePublicKey().encoded
    fun publicPem(seed: ByteArray) = "-----BEGIN PUBLIC KEY-----\n" + Base64.getEncoder().encodeToString(publicDer(seed)) + "\n-----END PUBLIC KEY-----\n"
    fun sign(seed: ByteArray, bytes: ByteArray): String = b64(Ed25519Signer().run { init(true, Ed25519PrivateKeyParameters(seed,0)); update(bytes,0,bytes.size); generateSignature() })
    fun canonical(agent: String, key: String, method: String, target: String, time: Long, nonce: String, digest: String): ByteArray {
        require(Regex("[a-fA-F0-9-]{36}").matches(agent) && Regex("[a-f0-9]{64}").matches(key))
        require(Regex("[A-Z]+").matches(method) && target.startsWith("/") && !target.contains('\n') && !target.contains('\r'))
        require(time >= 0 && Regex("[A-Za-z0-9_-]{22,86}").matches(nonce) && Regex("[a-f0-9]{64}").matches(digest))
        return listOf("MONITORIA-AGENT-POP-V1",agent,key,method,target,time.toString(),nonce,digest,"").joinToString("\n").toByteArray(Charsets.UTF_8)
    }
    fun header(seed: ByteArray, agent: String, method: String, url: String, body: ByteArray, time: Long = System.currentTimeMillis(), nonce: String = nonce()): String {
        val uri = URI(url)
        require(uri.scheme == "https" && uri.userInfo == null)
        val target = uri.rawPath + (uri.rawQuery?.let { "?$it" } ?: "")
        val key = sha(publicDer(seed)); val hash = sha(body)
        val signature = sign(seed,canonical(agent,key,method,target,time,nonce,hash))
        return b64(JSONObject().put("version","pop-v1").put("agentId",agent).put("keyId",key).put("timestampMs",time).put("nonce",nonce).put("bodySha256",hash).put("signature",signature).toString().toByteArray())
    }
}

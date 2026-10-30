package cam.monitoria.agent

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.KeyInfo
import android.util.AtomicFile
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.security.KeyPairGenerator
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec

/** Ed25519 is software in this build. ONLY its encryption key may be hardware-backed. */
class Vault(context: Context) {
    companion object {private val LOCK=Any()}
    private val file = AtomicFile(File(context.noBackupFilesDir,"identity.v1"))
    private val key: SecretKey
    init {
        key = synchronized(LOCK) {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if(file.baseFile.exists() && !ks.containsAlias("monitoria.aes.v1"))throw SecurityException("device_key_unavailable")
        (ks.getKey("monitoria.aes.v1",null) as? SecretKey) ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder("monitoria.aes.v1", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).setRandomizedEncryptionRequired(true).build()); generateKey()
        }
        }
    }
    fun seal(bytes: ByteArray): ByteArray = Cipher.getInstance("AES/GCM/NoPadding").run { init(Cipher.ENCRYPT_MODE,key); iv + doFinal(bytes) }
    fun open(bytes: ByteArray): ByteArray { require(bytes.size >= 28); return Cipher.getInstance("AES/GCM/NoPadding").run { init(Cipher.DECRYPT_MODE,key,GCMParameterSpec(128,bytes.copyOfRange(0,12))); doFinal(bytes,12,bytes.size-12) } }
    fun read(): JSONObject = synchronized(LOCK) {if (!file.baseFile.exists()) JSONObject() else JSONObject(String(open(file.readFully()),Charsets.UTF_8))}
    fun write(value: JSONObject) { synchronized(LOCK) {
        val out=file.startWrite()
        try { out.write(seal(value.toString().toByteArray())); file.finishWrite(out) } catch (e:Exception) { file.failWrite(out); throw e }
    }
    }
    fun update(change:(JSONObject)->Unit):JSONObject = synchronized(LOCK) { val value=read();change(value);write(value);value }
    fun reservePdvWindow(mono:Long,boot:Int):Boolean=synchronized(LOCK){
        val current=read();val prior=current.optJSONObject("pdvCadence");val d=PdvCadence.decide(prior,boot,mono)
        if(prior?.toString()!=d.state.toString()){current.put("pdvCadence",d.state);write(current)}
        d.allowed
    }
    fun reservePdvUpload(mono:Long,boot:Int):Boolean=synchronized(LOCK){
        val current=read();val prior=current.optJSONObject("pdvTraffic");val d=PdvTraffic.decide(prior,boot,mono)
        if(prior?.toString()!=d.state.toString()){current.put("pdvTraffic",d.state);write(current)}
        d.allowed
    }
    fun securityDescription(): String {
        val info = SecretKeyFactory.getInstance(key.algorithm,"AndroidKeyStore").getKeySpec(key,KeyInfo::class.java) as KeyInfo
        return "Ed25519 em software; cofre AES Keystore nível ${info.securityLevel}"
    }
    /** Explicit capability probe only; production identity remains software Ed25519. */
    fun ed25519ProviderAvailable(): Boolean {
        val alias="monitoria.ed25519.capability."+java.util.UUID.randomUUID()
        return try {
            val generator=KeyPairGenerator.getInstance("Ed25519","AndroidKeyStore")
            generator.initialize(KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY).setDigests(KeyProperties.DIGEST_NONE).build())
            val pair=generator.generateKeyPair();val message="synthetic capability probe".toByteArray()
            val signer=java.security.Signature.getInstance("Ed25519");signer.initSign(pair.private);signer.update(message);val signature=signer.sign()
            val verifier=java.security.Signature.getInstance("Ed25519");verifier.initVerify(pair.public);verifier.update(message);verifier.verify(signature)
        }catch(_:Exception){false}finally{runCatching {KeyStore.getInstance("AndroidKeyStore").apply {load(null)}.deleteEntry(alias)}}
    }
}

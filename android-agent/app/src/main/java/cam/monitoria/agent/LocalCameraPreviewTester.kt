package cam.monitoria.agent

import android.app.Activity
import android.app.AlertDialog
import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import java.net.URI

/** Camera-only trial: no camera_id, backend requests, persistence, sales or evidence. */
internal data class LocalCameraTrial(val url: String, val label: String, val tcpOnly: Boolean)

internal object LocalCameraTestPlan {
    // Bounded, same-device alternatives; never guess credentials, other IPs or Internet hosts.
    private val knownPaths = listOf(
        "/cam/realmonitor?channel=1&subtype=1" to "Intelbras, imagem leve",
        "/cam/realmonitor?channel=1&subtype=0" to "Intelbras, imagem principal",
        "/Streaming/Channels/102" to "Perfil alternativo leve",
        "/Streaming/Channels/101" to "Perfil alternativo principal",
        "/ch01.264" to "Perfil de gravador",
        "/h264Preview_01_sub" to "Perfil alternativo H.264",
        "/onvif1" to "Perfil alternativo",
        "/live" to "Perfil ao vivo",
        "/stream1" to "Perfil de rede"
    )

    fun withCredentials(raw: String, user: String, key: String): String {
        require(LocalCameraAddress.valid(raw)) { "invalid_local_camera_url" }
        if (user.isEmpty() && key.isEmpty()) return raw
        require(user.isNotBlank() && key.isNotEmpty()) { "incomplete_camera_credentials" }
        val uri = URI(raw)
        fun encode(value: String) = java.net.URLEncoder.encode(value, "UTF-8").replace("+", "%20")
        val authority = encode(user.trim()) + ":" + encode(key) + "@" + uri.host +
            (if (uri.port >= 0) ":" + uri.port else "")
        val path = (uri.rawPath?.ifBlank { "/" } ?: "/") +
            (uri.rawQuery?.let { "?$it" } ?: "")
        return ("rtsp://" + authority + path).also {
            require(LocalCameraAddress.valid(it)) { "invalid_private_camera_target" }
        }
    }

    fun trials(raw: String, exhaustive: Boolean): List<LocalCameraTrial> {
        require(LocalCameraAddress.valid(raw)) { "invalid_local_camera_url" }
        val uri = URI(raw)
        // Preserve userinfo exactly, including percent-encoded special characters.
        val base = "rtsp://" + uri.rawAuthority
        val currentPath = (uri.rawPath?.ifBlank { "/" } ?: "/") +
            (uri.rawQuery?.let { "?$it" } ?: "")
        val result = mutableListOf(LocalCameraTrial(base + currentPath, "Endereço informado", true))
        if (exhaustive) {
            for ((path, label) in knownPaths) {
                val trial = LocalCameraTrial(base + path, label, true)
                if (result.none { it.url == trial.url && it.tcpOnly }) result.add(trial)
            }
            // Media3 first tries UDP, then falls back to TCP; test only two familiar
            // profiles, without scanning new addresses or exposing credentials.
            val initial = result.take(2).toList()
            for (trial in initial) result.add(trial.copy(label = trial.label + ", conexão alternativa", tcpOnly = false))
        }
        return result
    }
}

/**
 * Isolated local preview. A successful result means a real H.264 frame was decoded,
 * not merely that a port or RTSP DESCRIBE replied. Never links a fiscal camera.
 */
internal class LocalCameraPreviewTester(
    private val activity: Activity,
    private val onUse: (String, SetupCameraImage?) -> Unit
) {
    private val handler = Handler(Looper.getMainLooper())
    private var dialog: AlertDialog? = null
    private var camera: CameraStream? = null
    private var trials: List<LocalCameraTrial> = emptyList()
    private var index = 0
    private var generation = 0
    private var closed = false
    private var result: String? = null
    private var setupImage: SetupCameraImage? = null
    private var lastIssue = "A câmera não enviou um quadro de vídeo compatível."
    private lateinit var note: TextView
    private lateinit var preview: ImageView

    fun start(address: String, exhaustive: Boolean) {
        val playback = !BuildConfig.PDV_CHANNEL && RtmpPlaybackTarget.parse(address) != null
        startTrials(if(playback) listOf(LocalCameraTrial(address,"Reprodução RTMP",true))
            else LocalCameraTestPlan.trials(address, exhaustive))
    }

    /** Addresses returned by authenticated ONVIF on the same selected camera. */
    fun startUrls(urls: List<String>) {
        val planned=urls.distinct().take(4).onEach{require(LocalCameraAddress.valid(it))}
            .map {LocalCameraTrial(it,"Perfil informado pela câmera",true)}
        require(planned.isNotEmpty())
        val firstHost=java.net.URI(planned.first().url).host
        require(planned.all { java.net.URI(it.url).host==firstHost })
        startTrials(planned)
    }

    private fun startTrials(planned:List<LocalCameraTrial>) {
        check(Looper.myLooper() == Looper.getMainLooper())
        trials = planned
        index = 0
        closed = false
        result = null
        setupImage = null
        lastIssue = "A câmera não enviou um quadro de vídeo compatível."
        val root = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(28, 20, 28, 12)
        }
        note = TextView(activity).apply {
            text = "Tentando receber uma imagem real. Nenhuma câmera será salva ou ativada."
            textSize = 15f
        }
        preview = ImageView(activity).apply {
            adjustViewBounds = true
            minimumHeight = 180
            scaleType = ImageView.ScaleType.FIT_CENTER
        }
        root.addView(note)
        root.addView(preview, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 210))
        dialog = AlertDialog.Builder(activity)
            .setTitle("Teste privado de imagem")
            .setView(root)
            .setPositiveButton("Usar endereço") { _, _ -> result?.let { onUse(it,setupImage) } }
            .setNegativeButton("Fechar", null)
            .create()
        dialog!!.setOnDismissListener { close() }
        dialog!!.show()
        dialog!!.getButton(AlertDialog.BUTTON_POSITIVE).isEnabled = false
        beginNext()
    }

    private fun beginNext() {
        if (closed || dialog?.isShowing != true || result != null) return
        if (index >= trials.size) {
            note.text = "Nenhuma imagem foi confirmada. $lastIssue Confira também a chave, o caminho de vídeo e o formato H.264. Nenhuma configuração foi alterada."
            return
        }
        val trial = trials[index++]
        val attempt = ++generation
        note.text = "Testando ${index} de ${trials.size}: ${trial.label}. Aguardando imagem…"
        try {
            val onFrame: (Bitmap,Long)->Unit = { bitmap, _ ->
                    activity.runOnUiThread {
                        if (closed || attempt != generation || result != null) {
                            bitmap.recycle()
                        } else {
                            result = trial.url
                            if(!BuildConfig.PDV_CHANNEL)setupImage=runCatching {SetupCameraImage.from(bitmap)}.getOrNull()
                            // Hold the first decoded frame on screen for human verification.
                            preview.setImageBitmap(bitmap)
                            note.text = "Imagem recebida e decodificada neste Android. Confira se é a câmera certa antes de usar o endereço. Nada foi salvo."
                            dialog?.getButton(AlertDialog.BUTTON_POSITIVE)?.isEnabled = true
                            camera?.release()
                            camera = null
                            handler.removeCallbacksAndMessages(null)
                        }
                    }
            }
            val onFailure:()->Unit = { activity.runOnUiThread { fail(attempt) } }
            val playback=RtmpPlaybackTarget.parse(trial.url)
            camera = if(playback!=null)RtmpCamera(activity,null,onFrame,onFailure,playback=playback)
            else RtspCamera(activity,trial.url,onFrame,onFailure,
                sampleIntervalMs = 1000,
                forceTcp = trial.tcpOnly,
                onPlaybackError = { error ->
                    // Never display/log raw exception text, URI or secrets.
                    if (attempt == generation) lastIssue = when (error.errorCode) {
                        in 4000..4999 -> "O Android não conseguiu decodificar o formato do vídeo."
                        in 2000..2999 -> "Houve um erro de comunicação com o serviço de vídeo."
                        else -> "O serviço recusou ou interrompeu a reprodução."
                    }
                }
            )
        } catch (_: Exception) {
            fail(attempt)
            return
        }
        handler.postDelayed({ fail(attempt) }, 11_000)
    }

    private fun fail(attempt: Int) {
        if (closed || result != null || attempt != generation) return
        ++generation // Invalidate late frames, callbacks and timeout from this attempt.
        camera?.release()
        camera = null
        handler.removeCallbacksAndMessages(null)
        // FrameSurface releases its bounded hardware-decoder permit asynchronously.
        handler.postDelayed({ beginNext() }, 900)
    }

    fun close() {
        if (closed) return
        closed = true
        ++generation
        handler.removeCallbacksAndMessages(null)
        camera?.release()
        camera = null
        val shown = dialog
        dialog = null
        shown?.setOnDismissListener(null)
        if (shown?.isShowing == true) shown.dismiss()
    }
}

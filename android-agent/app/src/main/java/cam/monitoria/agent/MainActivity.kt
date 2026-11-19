package cam.monitoria.agent

import android.Manifest
import android.app.Activity
import android.app.ActivityManager
import android.content.Intent
import android.content.pm.PackageManager
import android.media.MediaCodecList
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.text.InputType
import android.widget.*
import org.json.JSONObject
import java.net.URI
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.Executors

class MainActivity:Activity(){
    private lateinit var vault:Vault;private lateinit var layout:LinearLayout;private lateinit var status:TextView
    private val ui=Handler(Looper.getMainLooper());private val io=Executors.newSingleThreadExecutor()
    private var alive=false
    private var localPreview:LocalCameraPreviewTester?=null
    override fun onCreate(savedInstanceState:Bundle?){super.onCreate(savedInstanceState);BootState.refresh(this)
        // FLAG_SECURE hides this Activity from screenshots and remote support
        // (including AnyDesk). This setup UI is intentionally viewable during
        // owner-authorized support. Never display plaintext credentials, tokens
        // or private keys; keep sensitive inputs masked and persisted in Vault.
        layout=LinearLayout(this).apply {orientation=LinearLayout.VERTICAL;setPadding(24,24,24,24)};setContentView(ScrollView(this).apply {addView(layout)})
        try {vault=Vault(this);vault.read()}catch(_:Exception){text("Não foi possível recuperar a identidade protegida. Piloto bloqueado. Solicite ao responsável reparo do vínculo; não remova evidências pendentes.");return}
        text("MonitorIA • Piloto privado SK210",22f);text("Uma câmera por padrão. A segunda exige autorização e validação física com o PDV. Sem acesso a pagamentos ou periféricos.")
        text("Suporte remoto: esta tela pode ser compartilhada. Códigos e endereços de câmera ficam ocultos nos campos. Encerre o acesso remoto ao concluir.")
        status=text("Pausado")
        if(!vault.read().has("agentId"))pairing() else configured()
    }
    private fun text(value:String,size:Float=16f)=TextView(this).apply {text=value;textSize=size;setPadding(0,12,0,12);this@MainActivity.layout.addView(this)}
    private fun input(hintText:String,secret:Boolean=false)=EditText(this).apply {hint=hintText;inputType=if(secret)InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD else InputType.TYPE_CLASS_TEXT;importantForAutofill=android.view.View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS;this@MainActivity.layout.addView(this)}
    private fun button(label:String,action:()->Unit)=Button(this).apply {text=label;setOnClickListener {action()};this@MainActivity.layout.addView(this)}
    private fun pairing(){
        val origin=Spinner(this).apply {adapter=ArrayAdapter(this@MainActivity,android.R.layout.simple_spinner_dropdown_item,Backend.ORIGINS.toList());this@MainActivity.layout.addView(this)}
        val code=input("Código temporário do painel",true)
        button("Vincular projeto autorizado") {
            val value=code.text.toString().trim();if(value.length !in 8..40){status.text="Informe um código válido.";return@button}
            val chosen=origin.selectedItem.toString();code.text.clear();status.text="Validando vínculo…"
            io.execute {try {
                // Persist pending seed + bearer before network: a lost pairing response is retried with exactly the same identity.
                val state=vault.update {value->
                    if(!value.has("seed"))value.put("seed",Base64.getEncoder().encodeToString(ByteArray(32).also {SecureRandom().nextBytes(it)}))
                    if(!value.has("token"))value.put("token","android_"+Proof.nonce()+Proof.nonce())
                    value.put("origin",chosen)
                }
                val seed=Base64.getDecoder().decode(state.getString("seed"));val time=System.currentTimeMillis();val nonce=Proof.nonce()
                val codeHash=Proof.sha(value.uppercase(java.util.Locale.ROOT).replace(Regex("[^A-Z0-9]"),"").toByteArray())
                val tokenHash=Proof.sha(state.getString("token").toByteArray())
                val message="MONITORIA-ANDROID-PAIR-V1\n$codeHash\n${Proof.sha(Proof.publicDer(seed))}\n$tokenHash\n$time\n$nonce\n"
                val body=JSONObject().put("code",value).put("agentToken",state.getString("token")).put("publicKeyPem",Proof.publicPem(seed))
                    .put("timestampMs",time).put("nonce",nonce).put("signature",Proof.sign(seed,message.toByteArray())).put("architecture",Build.SUPPORTED_ABIS.joinToString(","))
                val result=Backend.exchange(chosen,"/api/agent/android/pair",body.toString().toByteArray())
                require(result.optBoolean("ok"));vault.update {it.put("agentId",result.getString("agentId"))}
                runOnUiThread {recreate()}
            }catch(_:Exception){runOnUiThread {status.text="Vínculo não concluído. Confirme autorização do projeto, relógio e conexão. A identidade local foi preservada para tentar novamente."}}}
        }
    }
    private fun configured(){
        text("As credenciais ficam somente neste equipamento. O vídeo H.264 e o MP4 usam os codecs do próprio Android. Resolução e quadros são negociados conforme a capacidade real do SK-210; a aplicação protege os recursos necessários ao PDV.")
        val cameras=mutableListOf<Pair<String,String>>()
        val camera=Spinner(this).apply {this@MainActivity.layout.addView(this)}
        fun displayCameras(array:org.json.JSONArray){cameras.clear();for(i in 0 until array.length()){val row=array.getJSONObject(i);cameras.add(row.getString("id") to row.getString("name"))};camera.adapter=ArrayAdapter(this,android.R.layout.simple_spinner_dropdown_item,if(cameras.isEmpty())listOf("Nenhuma câmera autorizada") else cameras.map {it.second})}
        displayCameras(vault.read().optJSONArray("authorizedCameras")?:org.json.JSONArray())
        button("Atualizar câmeras autorizadas") {
            status.text="Consultando configuração autorizada…"
            io.execute {try {val config=Backend(vault.read()).request("/api/agent/android/config");val rows=config.getJSONArray("cameras");vault.update {it.put("authorizedCameras",rows)};runOnUiThread {displayCameras(rows);status.text="Selecione uma câmera autorizada."}}catch(_:Exception){runOnUiThread {status.text="Não foi possível confirmar as câmeras. Verifique autorização do projeto e conexão."}}}
        }
        // Local-first onboarding, as on Windows/Linux. Search runs only on
        // explicit operator action; found devices do not change the fiscal
        // camera_id or cause a capture until the user confirms.
        val address=input("Endereço privado da câmera (encontrado ou manual)",true)
        val cameraUser=input("Usuário da câmera (ex.: admin)",true)
        val cameraKey=input("Chave de acesso da câmera",true)
        var verifiedUrl:String?=null
        // Credentials stay in this Activity; only an explicitly saved, verified
        // URL reaches the existing encrypted Vault. Never send them to backend.
        fun preparedUrl():String {
            val raw=address.text.toString().trim()
            if(!LocalCameraAddress.valid(raw))return raw
            val user=cameraUser.text.toString().trim()
            val secret=cameraKey.text.toString()
            if(user.isEmpty()&&secret.isEmpty())return raw
            require(user.isNotEmpty()&&secret.isNotEmpty())
            val uri=URI(raw)
            fun encode(value:String)=java.net.URLEncoder.encode(value,"UTF-8").replace("+","%20")
            val authority=encode(user)+":"+encode(secret)+"@"+uri.host+
                (if(uri.port>=0)":"+uri.port else "")
            val suffix=(uri.rawPath?.ifBlank{"/"}?: "/")+
                (if(uri.rawQuery!=null)"?"+uri.rawQuery else "")
            return "rtsp://"+authority+suffix
        }
        val discoveryNote=text("Localizar câmeras na mesma rede do PDV, ou informar RTSP manualmente.")
        val found=mutableListOf<LocalDeviceCandidate>()
        val foundSpinner=Spinner(this).apply {
            adapter=ArrayAdapter(this@MainActivity,android.R.layout.simple_spinner_dropdown_item,
                listOf("Ainda não buscou câmeras na rede"))
            this@MainActivity.layout.addView(this)
        }
        var discovering=false
        button("Buscar câmeras automaticamente na rede") {
            if(discovering)return@button
            discovering=true
            discoveryNote.text="Buscando ONVIF e portas RTSP somente na rede local…"
            io.execute {
                val report=runCatching {LocalLanDiscovery(applicationContext).scan()}.getOrElse {
                    LocalDiscoveryReport(emptyList(),"Não foi possível buscar nesta rede. Use o endereço manual.")
                }
                runOnUiThread {
                    if(isFinishing||isDestroyed)return@runOnUiThread
                    discovering=false
                    found.clear();found.addAll(report.candidates)
                    foundSpinner.adapter=ArrayAdapter(this@MainActivity,
                        android.R.layout.simple_spinner_dropdown_item,
                        if(found.isEmpty())listOf("Nenhuma câmera encontrada")
                        else found.map{it.label()})
                    discoveryNote.text=report.notice
                }
            }
        }
        button("Selecionar câmera encontrada") {
            if(found.isEmpty()) {discoveryNote.text="Faça a busca primeiro ou informe o endereço manual.";return@button}
            val candidate=found.getOrNull(foundSpinner.selectedItemPosition)?:return@button
            val id=cameras.getOrNull(camera.selectedItemPosition)?.first?:return@button
            val previous=vault.read().optJSONObject("cameras")?.optString(id).orEmpty()
            val priorUri=runCatching {URI(previous)}.getOrNull()
            if(priorUri?.host==candidate.host) {
                // Same verified operator-configured destination: reuse local
                // credentials only for exactly the same IP, never across hosts.
                address.setText(previous)
                verifiedUrl=null
                discoveryNote.text="IP encontrado coincide com o salvo. Use Testar conexão e Iniciar para confirmar imagem."
            } else {
                val port=candidate.ports.firstOrNull()?:554
                val suffix=priorUri?.let { p ->
                    (p.rawPath?.ifBlank { "/" } ?: "/") +
                        (if(p.rawQuery!=null)"?"+p.rawQuery else "")
                } ?: "/"
                address.setText("rtsp://" + candidate.host + ":" + port + suffix)
                verifiedUrl=null
                discoveryNote.text="IP encontrado. Complete usuário, chave e caminho do vídeo no campo acima; nenhum dado foi enviado ao servidor."
            }
        }
        button("Verificar rede (sem usar a chave)") {
            val value=address.text.toString().trim()
            if(!LocalCameraAddress.valid(value)) {
                discoveryNote.text="Informe uma URL RTSP privada válida para testar."
                return@button
            }
            discoveryNote.text="Verificando acesso e resposta RTSP, sem transmitir credenciais…"
            io.execute {
                val message=runCatching {LocalLanDiscovery(applicationContext).diagnose(value)}
                    .getOrDefault("Falha ao verificar acesso local.")
                runOnUiThread {
                    if(!isFinishing&&!isDestroyed)discoveryNote.text=message
                }
            }
        }
        text("Teste primeiro a imagem real. Use a câmera das prateleiras sem vincular a câmera fiscal. O teste não inicia monitoramento nem envia evidências.")
        fun previewCamera(allProfiles:Boolean) {
            val url=runCatching { preparedUrl() }.getOrNull()
            if(url==null || !LocalCameraAddress.valid(url)){
                discoveryNote.text="Informe endereço local, usuário e chave completos antes do teste."
                return
            }
            verifiedUrl=null
            localPreview?.close()
            localPreview=LocalCameraPreviewTester(this) { goodUrl ->
                address.setText(goodUrl)
                cameraUser.text.clear()
                cameraKey.text.clear()
                verifiedUrl=goodUrl
                discoveryNote.text="Imagem real confirmada neste dispositivo. Confira se é a câmera correta e só então salve."
            }
            localPreview?.start(url,allProfiles)
        }
        button("Testar imagem real (sem salvar)") { previewCamera(false) }
        button("Tentar outros caminhos e transmissão (sem salvar)") { previewCamera(true) }
        button("Salvar câmera neste equipamento") {
            try {require(cameras.isNotEmpty());val id=cameras[camera.selectedItemPosition].first;require(id.matches(Regex("[a-fA-F0-9-]{36}")))
                val url=preparedUrl();require(LocalCameraAddress.valid(url))
                require(verifiedUrl==url) { "preview_required" }
                vault.update {state->val cams=state.optJSONObject("cameras")?:JSONObject();require(cams.has(id)||cams.length()<2);cams.put(id,url);state.put("cameras",cams)}
                address.text.clear();cameraUser.text.clear();cameraKey.text.clear();verifiedUrl=null
                status.text="Câmera validada e salva localmente. A autorização será conferida ao iniciar."
            }catch(_:Exception){status.text="Antes de salvar, teste e confirme a imagem real. Confira os dados e o limite de duas câmeras."}
        }
        button("Iniciar monitoramento") {
            if(checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED){requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS),210);status.text="Autorize a notificação e toque em iniciar novamente."}
            else runCatching {startForegroundService(Intent(this,CameraService::class.java))}.onFailure {status.text="O sistema bloqueou o início. Verifique as políticas do equipamento com o responsável."}
        }
        button("Ajustes de energia do equipamento") {runCatching {startActivity(Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))}.onFailure {status.text="As políticas do equipamento impedem abrir os ajustes. Solicite orientação ao responsável pelo MDM."}}
        button("Pausar • preservar fila") {stopService(Intent(this,CameraService::class.java));status.text="Pausado. Evidências pendentes preservadas."}
        button("Diagnóstico sem credenciais") {
            val ram=ActivityManager.MemoryInfo().also {getSystemService(ActivityManager::class.java).getMemoryInfo(it)}
            val codecs=MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.filter {it.supportedTypes.contains("video/avc")}.map {"${it.name}: "+(if(it.isEncoder)"ENCODER" else "DECODER")+" hardware=${it.isHardwareAccelerated}"}
            val power=getSystemService(PowerManager::class.java)
            android.app.AlertDialog.Builder(this).setTitle("Diagnóstico privado").setMessage("Versão ${BuildConfig.VERSION_NAME}\nAndroid ${Build.VERSION.RELEASE} • ABI ${Build.SUPPORTED_ABIS.joinToString()} • processo64=${android.os.Process.is64Bit()}\nRAM total ${ram.totalMem/1048576} MiB; disponível ${ram.availMem/1048576} MiB\nDisco livre ${filesDir.usableSpace/1048576} MiB\nTemperatura: estado ${power.currentThermalStatus}\nBateria sem restrição=${power.isIgnoringBatteryOptimizations(packageName)}\n${vault.securityDescription()}\nProvider Ed25519 Keystore disponível=${vault.ed25519ProviderAvailable()} (não usado por esta versão)\n${codecs.joinToString("\n")}\nReinício automático por boot depende de MDM. Este piloto solicita retomada explícita.").setPositiveButton("Fechar",null).show()
        }
        button("Licenças de componentes") {android.app.AlertDialog.Builder(this).setTitle("Licenças").setMessage(assets.open("THIRD-PARTY-NOTICES.txt").bufferedReader().use {it.readText()}).setPositiveButton("Fechar",null).show()}
        text("Piloto acompanhado: nenhuma garantia de operação ininterrupta ou compatibilidade com o PDV antes da validação física. Não remova o aplicativo enquanto houver evidências na fila.")
    }
    private val refresh=object:Runnable{override fun run(){if(!alive || !::status.isInitialized)return;val p=getSharedPreferences("ui",MODE_PRIVATE);val stamp=p.getLong("stateAt",0);status.text=if(p.getBoolean("requested",false)&&System.currentTimeMillis()-stamp>45_000)"Sem atualização recente. Monitoramento não confirmado." else p.getString("state","Pausado. Fila preservada.");ui.postDelayed(this,2000)}}
    override fun onResume(){super.onResume();alive=true;ui.post(refresh)}
    override fun onPause(){alive=false;ui.removeCallbacks(refresh);super.onPause()}
    override fun onDestroy(){localPreview?.close();io.shutdown();super.onDestroy()}
}

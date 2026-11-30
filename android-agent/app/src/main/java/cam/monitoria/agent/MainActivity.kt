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
    private var feedbackUntilMs=0L
    private var localPreview:LocalCameraPreviewTester?=null
    private var rtmpPreview:LocalRtmpPreview?=null
    override fun onCreate(savedInstanceState:Bundle?){super.onCreate(savedInstanceState);BootState.refresh(this)
        // FLAG_SECURE hides this Activity from screenshots and remote support
        // (including AnyDesk). This setup UI is intentionally viewable during
        // owner-authorized support. Never display plaintext credentials, tokens
        // or private keys; keep sensitive inputs masked and persisted in Vault.
        layout=LinearLayout(this).apply {orientation=LinearLayout.VERTICAL;setPadding(24,24,24,24)};setContentView(ScrollView(this).apply {addView(layout)})
        try {vault=Vault(this);vault.read()}catch(_:Exception){text("Não foi possível recuperar a identidade protegida. Piloto bloqueado. Solicite ao responsável reparo do vínculo; não remova evidências pendentes.");return}
        text("MonitorIA Agent Android",22f)
        if(BuildConfig.PDV_CHANNEL) text("Uma câmera por padrão. A segunda exige autorização e validação física com o PDV. Sem acesso a pagamentos ou periféricos.")
        else text("Selecione seu painel Standard ou VIP e informe o código temporário de um local preparado para esta instalação.")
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
        button("Vincular ao painel") {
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
                val pairingPath=if(BuildConfig.PDV_CHANNEL)"/api/agent/android/pair" else "/api/agent/android/conventional/pair"
                val result=Backend.exchange(chosen,pairingPath,body.toString().toByteArray())
                require(result.optBoolean("ok"));vault.update {it.put("agentId",result.getString("agentId"))}
                runOnUiThread {recreate()}
            }catch(_:Exception){runOnUiThread {status.text="Vínculo não concluído. Confirme autorização do projeto, relógio e conexão. A identidade local foi preservada para tentar novamente."}}}
        }
    }
    private fun configured(){
        text("As credenciais ficam somente neste equipamento. O vídeo usa os codecs do Android e a captura se ajusta aos recursos disponíveis.")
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
        var verifiedImage:SetupCameraImage?=null
        fun confirmImageInDashboard(cameraId:String,image:SetupCameraImage?) {
            if(BuildConfig.PDV_CHANNEL)return
            if(image==null){status.text="Faça um novo teste de imagem para confirmar a câmera no painel.";return}
            status.text="Confirmando a imagem no painel…"
            io.execute {
                val accepted=runCatching {Backend(vault.read()).sendSetupImage(cameraId,image)}.isSuccess
                runOnUiThread {
                    if(!isFinishing&&!isDestroyed)status.text=if(accepted)
                        "Imagem confirmada no painel. Conclua a ativação e inicie o monitoramento."
                    else "A fonte foi salva. Confira o vínculo e a conexão antes de repetir o teste de imagem."
                }
            }
        }
        // Credentials stay in this Activity; only an explicitly saved, verified
        // URL reaches the existing encrypted Vault. Never send them to backend.
        fun manualSourceValid(url:String)=LocalCameraAddress.valid(url) ||
            (!BuildConfig.PDV_CHANNEL && RtmpPlaybackTarget.parse(url)!=null)
        fun preparedUrl():String {
            val url=address.text.toString().trim()
            if(!BuildConfig.PDV_CHANNEL && RtmpPlaybackTarget.parse(url)!=null){
                require(cameraUser.text.isBlank() && cameraKey.text.isEmpty())
                return url
            }
            return LocalCameraTestPlan.withCredentials(url,cameraUser.text.toString().trim(),cameraKey.text.toString())
        }

        val discoveryNote=text("Localizar câmeras na mesma rede do equipamento ou informar o endereço manualmente.")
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
        if(BuildConfig.PDV_CHANNEL) text("Confirme a imagem da câmera fiscal antes de vinculá-la ao cadastro do caixa.")
        fun previewCamera(allProfiles:Boolean) {
            val url=runCatching { preparedUrl() }.getOrNull()
            if(url==null || !manualSourceValid(url)){
                discoveryNote.text="Informe um endereço de vídeo válido para testar."
                return
            }
            verifiedUrl=null
            verifiedImage=null
            localPreview?.close()
            localPreview=LocalCameraPreviewTester(this) { goodUrl,image ->
                address.setText(goodUrl)
                cameraUser.text.clear()
                cameraKey.text.clear()
                verifiedUrl=goodUrl
                verifiedImage=image
                discoveryNote.text="Imagem real confirmada neste dispositivo. Confira se é a câmera correta e só então salve."
            }
            localPreview?.start(url,allProfiles)
        }
        button("Testar imagem real (sem salvar)") { previewCamera(false) }
        button("Tentar outros caminhos e transmissão (sem salvar)") { previewCamera(true) }
        text("Teste a imagem da câmera antes de salvar a fonte. O vídeo publicado pela câmera pode ser recebido neste equipamento.")
        button("Consultar perfis e endereço da câmera automaticamente") {
            val prepared=runCatching { preparedUrl() }.getOrNull()
            val camHost=prepared?.let {runCatching { URI(it).host }.getOrNull()}
            if(camHost==null || !LanSubnet.privateIp(camHost)){
                discoveryNote.text="Informe o IP privado da câmera que deseja consultar."
                return@button
            }
            val userFromUrl=runCatching {URI(prepared).userInfo?.substringBefore(':')}.getOrNull()
            val secretFromUrl=runCatching {URI(prepared).userInfo?.substringAfter(':',"")}.getOrNull()
            val user=cameraUser.text.toString().ifBlank {userFromUrl.orEmpty()}
            val password=cameraKey.text.toString().ifBlank {secretFromUrl.orEmpty()}
            discoveryNote.text="Consultando os endereços que a própria câmera informa. Nada será salvo."
            io.execute {
                val probe=OnvifLocalProbe(applicationContext)
                val result=runCatching {probe.probe(camHost,user,password)}.getOrElse {
                    OnvifLocalProbe.Result(emptyList(),emptyList(),"A câmera não respondeu à consulta. Confira a rede e as credenciais locais.")
                }
                val snapshot=if(result.streams.isEmpty()&&result.snapshots.isNotEmpty())
                    runCatching{probe.fetchSnapshot(camHost,result.snapshots.first(),user,password)}.getOrNull()
                else null
                runOnUiThread {
                    if(isFinishing||isDestroyed){snapshot?.recycle();return@runOnUiThread}
                    discoveryNote.text=result.notice
                    when {
                        result.streams.isNotEmpty()->{
                            verifiedUrl=null
                            verifiedImage=null
                            localPreview?.close()
                            localPreview=LocalCameraPreviewTester(this) {goodUrl,image->
                                address.setText(goodUrl)
                                cameraUser.text.clear();cameraKey.text.clear()
                                verifiedUrl=goodUrl
                                verifiedImage=image
                                discoveryNote.text="Imagem confirmada pelo endereço informado pela própria câmera. Confira visualmente o local."
                            }
                            localPreview?.startUrls(result.streams)
                        }
                        snapshot!=null->{
                            val image=ImageView(this).apply{
                                setImageBitmap(snapshot)
                                adjustViewBounds=true
                                minimumHeight=180
                            }
                            android.app.AlertDialog.Builder(this).setTitle("Imagem avulsa encontrada")
                                .setMessage("Esta imagem comprova acesso à câmera, mas não confirma vídeo contínuo. Nenhuma câmera foi salva.")
                                .setView(image).setPositiveButton("Fechar"){_,_->snapshot.recycle()}.show()
                        }
                    }
                }
            }
        }
        text("Confirme uma imagem da câmera antes de salvar a fonte no cadastro autorizado.")
        button("Receber transmissão neste equipamento") {
            rtmpPreview?.close()
            rtmpPreview=LocalRtmpPreview(this) { receivedUrl, publisherIp, setupImage ->
                val selection=cameras.getOrNull(camera.selectedItemPosition)
                if(selection==null){
                    showNotice("Câmera não selecionada",
                        "Atualize a lista de câmeras autorizadas antes de associar esta imagem. Nenhuma fonte foi salva.")
                }else{
                    val id=selection.first
                    val name=selection.second
                    val binding=runCatching{RtmpLocalBinding.parse(receivedUrl,publisherIp)}.getOrNull()
                    if(binding==null){
                        showNotice("Fonte RTMP inválida",
                            "Não foi possível validar o endereço local e a origem da imagem. Nenhuma câmera foi alterada.")
                    }else{
                        fun askToConfirm(){
                            if(isFinishing||isDestroyed)return
                            val typed=EditText(this).apply{
                                hint="Digite exatamente: $name"
                                inputType=InputType.TYPE_CLASS_TEXT
                                setSingleLine(true)
                            }
                            android.app.AlertDialog.Builder(this)
                                .setTitle("Confirmar câmera autorizada")
                                .setMessage("A imagem recebida corresponde à câmera \"$name\"? Não associe Prateleiras ao cadastro CAIXA. Digite o nome exatamente como aparece. Isto só prepara a conexão, sem iniciar o monitoramento.")
                                .setView(typed)
                                .setNegativeButton("Cancelar",null)
                                .setPositiveButton("Preparar conexão local"){_,_->
                                    val current=cameras.getOrNull(camera.selectedItemPosition)
                                    val active=getSharedPreferences("ui",MODE_PRIVATE).getBoolean("requested",false)
                                    when{
                                        active->showNotice("Agent ainda em execução",
                                            "Toque em Pausar • preservar fila e confirme novamente a imagem. Nenhum vínculo foi alterado.")
                                        typed.text.toString().trim()!=name || current?.first!=id->
                                            showNotice("Confirmação não corresponde",
                                                "O nome informado não corresponde à câmera autorizada. Nada foi salvo.")
                                        else->try{
                                            vault.update {state->
                                                val stored=state.optJSONObject("cameras")?:JSONObject()
                                                val peers=state.optJSONObject("rtmpPeers")?:JSONObject()
                                                require(stored.has(id)||stored.length()<2)
                                                stored.put(id,binding.url)
                                                peers.put(id,binding.publisherIp)
                                                state.put("cameras",stored).put("rtmpPeers",peers)
                                            }
                                            address.text.clear()
                                            cameraUser.text.clear()
                                            cameraKey.text.clear()
                                            verifiedUrl=null
                                            verifiedImage=null
                                            discoveryNote.text="Fonte local preparada para $name. Inicie o monitoramento para confirmar a operação."
                                            showNotice("Conexão local preparada",
                                                "A fonte RTMP da câmera $name foi salva neste equipamento. O monitoramento ainda não foi confirmado; verifique o estado do Agent ao iniciar.")
                                            confirmImageInDashboard(id,setupImage)
                                        }catch(_:Exception){
                                            showNotice("Não foi possível salvar",
                                                "Falha ao proteger o vínculo da câmera. Nenhuma alteração foi confirmada. Preserve a fila e repita o teste de imagem.")
                                        }
                                    }
                                }.show()
                        }
                        if(getSharedPreferences("ui",MODE_PRIVATE).getBoolean("requested",false)){
                            android.app.AlertDialog.Builder(this)
                                .setTitle("O Agent precisa ser pausado")
                                .setMessage("A imagem foi recebida, mas o monitoramento está marcado como iniciado. Podemos pausar preservando a fila e continuar a confirmação sem repetir o vídeo?")
                                .setNegativeButton("Cancelar",null)
                                .setPositiveButton("Pausar e continuar"){_,_->
                                    pauseForBinding {askToConfirm()}
                                }.show()
                        }else askToConfirm()
                    }
                }
            }
            rtmpPreview?.show()
        }
        button("Salvar fonte de vídeo (após imagem confirmada)") {
            try {
                val choice=cameras.getOrNull(camera.selectedItemPosition) ?: error("camera_not_authorized")
                val id=choice.first
                require(id.matches(Regex("[a-fA-F0-9-]{36}")))
                val url=preparedUrl()
                require(manualSourceValid(url) && verifiedUrl==url) { "preview_required" }
                android.app.AlertDialog.Builder(this)
                    .setTitle("Confirmar câmera correta")
                    .setMessage("A imagem conferida corresponde mesmo a \""+choice.second+"\"? Se você testou outra câmera (como prateleiras), NÃO associe esse endereço ao cadastro do caixa. O teste pode ser encerrado sem salvar.")
                    .setNegativeButton("Não salvar",null)
                    .setPositiveButton("Confirmar e salvar") { _, _ ->
                        if (cameras.getOrNull(camera.selectedItemPosition)?.first!=id || verifiedUrl!=url) {
                            status.text="Seleção alterada. Teste novamente a imagem antes de salvar."
                        } else try {
                            vault.update {state->
                                val cams=state.optJSONObject("cameras")?:JSONObject()
                                require(cams.has(id)||cams.length()<2)
                                cams.put(id,url);state.put("cameras",cams)
                                state.optJSONObject("rtmpPeers")?.remove(id)
                            }
                            address.text.clear();cameraUser.text.clear();cameraKey.text.clear();verifiedUrl=null
                            status.text="Câmera confirmada e salva localmente. A autorização será conferida ao iniciar."
                            confirmImageInDashboard(id,verifiedImage)
                            verifiedImage=null
                        }catch(_:Exception){
                            status.text="Não foi possível salvar a câmera. Confira a autorização e o limite permitido."
                        }
                    }.show()
            }catch(_:Exception){
                showNotice("Salvar RTSP indisponível",
                    "Esse botão é somente para RTSP após confirmar imagem real. Para Intelbras RTMP, use Receber transmissão diretamente e depois Usar esta fonte para a câmera autorizada.")
            }
        }
        val autoPreferences=getSharedPreferences("ui",MODE_PRIVATE)
        val autoRestart=CheckBox(this).apply {
            text="Retomar automaticamente após falta de energia ou reinício do Android (quando permitido)"
            isChecked=autoPreferences.getBoolean("autoResumeEnabled",false)
            setOnCheckedChangeListener {_,checked->
                autoPreferences.edit().putBoolean("autoResumeEnabled",checked)
                    .putBoolean("autoResumeArmed",checked &&
                        autoPreferences.getBoolean("requested",false)).apply()
                feedback(if(checked)
                    "Retomada ativada. Será aplicada após iniciar o Agent e depende das permissões do equipamento."
                    else "Retomada automática desativada.")
            }
        }
        layout.addView(autoRestart)
        layout.addView(CheckBox(this).apply {
            text=if(BuildConfig.PDV_CHANNEL) "Recuperar automaticamente o Agent enquanto autorizado (tentativas com intervalo progressivo)" else "Recuperar o serviço se o Android encerrar o Agent inesperadamente (até 3 tentativas em 15 minutos)"
            isChecked=autoPreferences.getBoolean("processRecoveryEnabled",false) &&
                PdvUpgradeConsent.matches(autoPreferences.getString("processRecoveryApprovedVersion","").orEmpty(),BuildConfig.VERSION_NAME)
            setOnCheckedChangeListener {_,checked->
                if(BuildConfig.PDV_CHANNEL && !checked)RecoverySupervisorState.disarm(this@MainActivity)
                autoPreferences.edit().putBoolean("processRecoveryEnabled",checked)
                    .putString("processRecoveryApprovedVersion",if(checked)BuildConfig.VERSION_NAME else "")
                    .putBoolean("processRecoveryArmed",false).commit()
                feedback(if(checked)
                    "Recuperação autorizada nesta versão. Toque em Iniciar monitoramento para aplicar; o Android pode impedir a retomada."
                    else "Recuperação de processo desativada.")
            }
        })
        if(BuildConfig.PDV_CHANNEL) layout.addView(CheckBox(this).apply {
            text="Piloto SK210: operar com carga reduzida no estado térmico 3 (severo). Proteção crítica 4+ permanece ativa."
            isChecked=autoPreferences.getBoolean("thermalSupervisedPilot",false)
            setOnCheckedChangeListener {_,checked->
                autoPreferences.edit().putBoolean("thermalSupervisedPilot",checked).apply()
                feedback(if(checked)
                    "Modo térmico supervisionado ativado neste PDV. CPU acima do limite reduzido e estados 4+ continuam pausando a captura. Observe se o caixa fica lento."
                    else "Modo térmico supervisionado desativado. Captura voltará a pausar no estado 3.")
            }
        })
        if(BuildConfig.PDV_CHANNEL) layout.addView(CheckBox(this).apply {
            text="Autorizar comandos restritos de recuperação pelo Admin MonitorIA (sem acesso ao caixa)"
            isChecked=autoPreferences.getBoolean("remoteRecoveryEnabled",false) &&
                PdvUpgradeConsent.matches(autoPreferences.getString("remoteRecoveryApprovedVersion","").orEmpty(),BuildConfig.VERSION_NAME)
            setOnCheckedChangeListener {_,checked->
                autoPreferences.edit().putBoolean("remoteRecoveryEnabled",checked)
                    .putString("remoteRecoveryApprovedVersion",if(checked)BuildConfig.VERSION_NAME else "").commit()
                feedback(if(checked)"Recuperação remota autorizada nesta versão." else "Recuperação remota desativada.")
            }
        })
        val safeVideo=CheckBox(this).apply {
            text=if(BuildConfig.PDV_CHANNEL) "Ativar vídeos e conferência fiscal" else "Ativar vídeos do plano contratado"
            isChecked=autoPreferences.getBoolean("videoPipelineEnabled",false) &&
                PdvUpgradeConsent.matches(autoPreferences.getString("videoPipelineApprovedVersion","").orEmpty(),BuildConfig.VERSION_NAME)
            setOnCheckedChangeListener {_,checked->
                autoPreferences.edit()
                    .putBoolean("videoPipelineEnabled",checked)
                    .putString("videoPipelineApprovedVersion",
                        if(checked)BuildConfig.VERSION_NAME else "").apply()
                feedback(if(checked)
                    "Vídeos autorizados nesta versão. Confira se o equipamento permanece responsivo."
                    else "Processamento de vídeos pausado. As imagens e a fila foram preservadas.")
            }
        }
        layout.addView(safeVideo)
        text("O processamento de vídeos exige nova autorização a cada atualização. Ative depois de confirmar a estabilidade do equipamento.")
        text("Mantenha o equipamento na mesma rede da câmera. Para vídeo publicado pela câmera, reserve o IP do receptor no roteador.")
        button("Iniciar monitoramento") {
            val selected=cameras.getOrNull(camera.selectedItemPosition)
            val saved=selected?.let{vault.read().optJSONObject("cameras")?.optString(it.first)}.orEmpty()
            val peer=selected?.let{vault.read().optJSONObject("rtmpPeers")?.optString(it.first)}.orEmpty()
            when{
                selected==null->showNotice("Nenhuma câmera autorizada",
                    "Atualize as câmeras autorizadas e selecione o cadastro correto.")
                saved.isBlank()->showNotice("Conexão não preparada",
                    "A imagem de teste não salva a câmera automaticamente. Use esta fonte e confirme o nome da câmera antes de iniciar.")
                saved.startsWith("rtmp://")&&(BuildConfig.PDV_CHANNEL || peer.isNotBlank())&&runCatching{RtmpLocalBinding.parse(saved,peer)}.isFailure->
                    showNotice("Fonte RTMP incompleta",
                        "A fonte não contém um IP local e chave de publicação válidos. Preserve a fila e confirme uma nova imagem.")
                peer.isBlank()&&!manualSourceValid(saved)->
                    showNotice("Fonte inválida","Faça o teste de imagem e salve a câmera correta.")
                checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED->{
                    requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS),210)
                    feedback("Autorize as notificações e toque em Iniciar novamente.")
                }
                else->runCatching{
                    check(autoPreferences.edit()
                        .putBoolean("autoResumeArmed",autoPreferences.getBoolean("autoResumeEnabled",false))
                        .putString("autoResumeApprovedVersion",BuildConfig.VERSION_NAME).commit())
                    startForegroundService(Intent(this,CameraService::class.java)
                        .setAction(CameraService.MANUAL_START_ACTION))
                    feedback("Início solicitado. A câmera só estará online após receber quadros e autorização do servidor.")
                }.onFailure{
                    showNotice("Monitoramento não iniciado",
                        "O Android bloqueou o serviço. Confira notificações e política de energia do equipamento.")
                }
            }
        }
        button("Ajustes de energia do equipamento") {runCatching {startActivity(Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))}.onFailure {status.text="As políticas do equipamento impedem abrir os ajustes. Solicite orientação ao responsável pelo MDM."}}
        button("Pausar • preservar fila") {pauseForBinding {showNotice("Agent pausado", "O monitoramento foi pausado. A fila e as evidências pendentes foram preservadas.")}}
        button("Diagnóstico sem credenciais") {
            val ram=ActivityManager.MemoryInfo().also {getSystemService(ActivityManager::class.java).getMemoryInfo(it)}
            val codecs=MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.filter {it.supportedTypes.contains("video/avc")}.map {"${it.name}: "+(if(it.isEncoder)"ENCODER" else "DECODER")+" hardware=${it.isHardwareAccelerated}"}
            val power=getSystemService(PowerManager::class.java)
            android.app.AlertDialog.Builder(this).setTitle("Diagnóstico privado").setMessage("Versão ${BuildConfig.VERSION_NAME}\nAndroid ${Build.VERSION.RELEASE} • ABI ${Build.SUPPORTED_ABIS.joinToString()} • processo64=${android.os.Process.is64Bit()}\nRAM total ${ram.totalMem/1048576} MiB; disponível ${ram.availMem/1048576} MiB\nDisco livre ${filesDir.usableSpace/1048576} MiB\nTemperatura: estado ${power.currentThermalStatus}\nBateria sem restrição=${power.isIgnoringBatteryOptimizations(packageName)}\nModo térmico supervisionado=${getSharedPreferences("ui",MODE_PRIVATE).getBoolean("thermalSupervisedPilot",false)}\nVídeos fiscais nesta versão=${getSharedPreferences("ui",MODE_PRIVATE).getBoolean("videoPipelineEnabled",false)&&PdvUpgradeConsent.matches(getSharedPreferences("ui",MODE_PRIVATE).getString("videoPipelineApprovedVersion","").orEmpty(),BuildConfig.VERSION_NAME)}\n${vault.securityDescription()}\nProvider Ed25519 Keystore disponível=${vault.ed25519ProviderAvailable()} (não usado por esta versão)\n${codecs.joinToString("\n")}\nReinício automático por boot depende de MDM. Este piloto solicita retomada explícita.").setPositiveButton("Fechar",null).show()
        }
        button("Licenças de componentes") {android.app.AlertDialog.Builder(this).setTitle("Licenças").setMessage(assets.open("THIRD-PARTY-NOTICES.txt").bufferedReader().use {it.readText()}).setPositiveButton("Fechar",null).show()}
        text("Aguarde o envio das evidências pendentes antes de remover o aplicativo.")
    }
    private fun showNotice(title:String,message:String){
        if(isFinishing||isDestroyed)return
        feedback(message)
        android.app.AlertDialog.Builder(this).setTitle(title).setMessage(message)
            .setPositiveButton("Entendi",null).show()
    }
    private fun feedback(message:String){
        feedbackUntilMs=android.os.SystemClock.elapsedRealtime()+12_000L
        if(::status.isInitialized)status.text=message
    }
    /** Pause must not rely solely on the stale "requested" preference.
     * stopService(false) means no Service is running and stale UI state may
     * be reset safely. For a running Service, await its onDestroy checkpoint.
     */
    private fun pauseForBinding(whenStopped:()->Unit){
        // Explicit operator pause must prevent an unintended restart on power-up.
        if(BuildConfig.PDV_CHANNEL)RecoverySupervisorState.disarm(this)
        getSharedPreferences("ui",MODE_PRIVATE).edit().putBoolean("autoResumeArmed",false)
            .putBoolean("processRecoveryArmed",false).commit()
        val wasRunning=stopService(Intent(this,CameraService::class.java))
        val preferences=getSharedPreferences("ui",MODE_PRIVATE)
        if(!wasRunning){
            preferences.edit().putBoolean("requested",false)
                .putString("state","Pausado. Fila preservada.")
                .putLong("stateAt",System.currentTimeMillis()).apply()
            feedback("Agent pausado. Configuração da câmera liberada.")
            whenStopped()
            return
        }
        feedback("Pausando o Agent e preservando a fila…")
        fun check(attempt:Int){
            if(isFinishing||isDestroyed)return
            if(!preferences.getBoolean("requested",false)){
                feedback("Agent pausado. Configuração da câmera liberada.")
                whenStopped()
            }else if(attempt>=30){
                showNotice("Pausa ainda não confirmada",
                    "O serviço ainda está encerrando. Não salve a fonte nem inicie outro monitoramento. Confira a notificação do Agent.")
            }else ui.postDelayed({check(attempt+1)},200)
        }
        ui.postDelayed({check(0)},200)
    }
    private val refresh=object:Runnable{
        override fun run(){
            if(!alive || !::status.isInitialized)return
            val p=getSharedPreferences("ui",MODE_PRIVATE)
            val stamp=p.getLong("stateAt",0)
            val last=p.getString("state","Pausado. Fila preservada.").orEmpty()
            if(android.os.SystemClock.elapsedRealtime()>=feedbackUntilMs){
                status.text=if(p.getBoolean("requested",false)&&System.currentTimeMillis()-stamp>45_000)
                    "Sem atualização recente. Último diagnóstico: "+last.take(180)
                    else last
            }
            ui.postDelayed(this,2000)
        }
    }
    override fun onResume(){super.onResume();alive=true;ui.post(refresh)}
    override fun onPause(){alive=false;ui.removeCallbacks(refresh);super.onPause()}
    override fun onDestroy(){localPreview?.close();rtmpPreview?.close();io.shutdown();super.onDestroy()}
}

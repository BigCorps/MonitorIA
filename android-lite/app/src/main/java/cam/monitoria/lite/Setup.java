package cam.monitoria.lite;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.os.*;
import android.text.InputType;
import android.view.*;
import android.widget.*;
import org.json.JSONObject;

/** Private installer. Hidden fields are never repopulated from storage, including on rotation. */
public final class Setup extends Activity {
    private LinearLayout box;
    private TextView state;
    private EditText ip,port,user,password,key;
    private CheckBox consent;
    private Button connect;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }
    private TextView text(String value,int size,int color) {
        TextView t = new TextView(this);
        t.setText(value); t.setTextColor(color); t.setTextSize(size);
        t.setPadding(0,dp(8),0,dp(6)); box.addView(t); return t;
    }
    private EditText field(String label,int type) {
        text(label,14,0xff37556a);
        EditText e = new EditText(this);
        e.setSingleLine(true); e.setInputType(type); e.setSaveEnabled(false);
        e.setMinHeight(dp(46)); e.setTextSize(17); e.setTextColor(0xff122d40);
        if (Build.VERSION.SDK_INT >= 26) e.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        box.addView(e); return e;
    }
    private Button button(String label, int color, Runnable run) {
        Button b = new Button(this);
        b.setText(label); b.setAllCaps(false); b.setTextColor(Color.WHITE); b.setBackgroundColor(color);
        b.setOnClickListener(v -> run.run());
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1,dp(50));
        params.topMargin = dp(12); box.addView(b,params); return b;
    }
    private void show(String msg) { Toast.makeText(this,msg,Toast.LENGTH_LONG).show(); }
    private final Runnable refresh = new Runnable() {
        @Override public void run() {
            boolean enabled = Vault.enabled(Setup.this);
            String msg = Relay.summary;
            state.setText(enabled ? (msg.isEmpty() ? "Aguardando o serviço" : msg) : Vault.reason(Setup.this));
            connect.setEnabled(!enabled);
            connect.setAlpha(enabled ? .5f : 1);
            handler.postDelayed(this,2000);
        }
    };

    @Override public void onCreate(Bundle b) {
        super.onCreate(b);
        ScrollView scroll = new ScrollView(this);
        box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(24),dp(28),dp(24),dp(32));
        box.setBackgroundColor(Color.WHITE);
        scroll.addView(box);
        setContentView(scroll);
        text("MonitorIA   /   LITE",14,0xff006c64);
        text("Câmeras da loja",28,0xff10293f);
        state = text("",18,0xff006c64);
        button("Pausar o envio",0xff405c72, this::pause);
        text("Configuração local",21,0xff10293f);
        text("A senha do gravador fica neste aparelho. Para retomar, mantenha os campos em branco. Para atualizar, preencha apenas os que mudaram.",15,0xff42586c);
        int secret = InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD;
        key = field("Código de instalação da MonitorIA",secret);
        ip = field("Endereço local do gravador",InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        port = field("Porta do gravador",InputType.TYPE_CLASS_NUMBER);
        port.setHint("554");
        user = field("Usuário do gravador",secret);
        password = field("Senha do gravador",secret);
        // AnyDesk can show setup and status. The customer enters the DVR password locally.
        password.setOnFocusChangeListener((v,focused) -> {
            if (focused) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        });
        password.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_DONE);
        password.setOnEditorActionListener((v,action,event) -> {
            if(action==android.view.inputmethod.EditorInfo.IME_ACTION_DONE) v.clearFocus();
            return false;
        });
        consent = new CheckBox(this);
        consent.setText("Autorizar o envio dos canais sem áudio pela rede da loja (Wi-Fi ou cabo sem tarifa por uso), inclusive após reiniciar.");
        consent.setSaveEnabled(false);
        box.addView(consent);
        connect = button("Salvar e conectar",0xff006c64, this::apply);
        button("Remover dados deste aparelho",0xff803740, () ->
            new android.app.AlertDialog.Builder(this).setTitle("Apagar a configuração local?")
                .setMessage("Para conectar de novo, será preciso informar o código e o acesso ao gravador.")
                .setPositiveButton("Apagar", (d,which) -> {
                    pause();
                    try { Vault.forget(this); clearFields(); } catch (Exception e) { show("Não foi possível apagar."); }
                }).setNegativeButton("Voltar",null).show());
    }
    @Override protected void onResume() { super.onResume(); refresh.run(); }
    @Override protected void onPause() { handler.removeCallbacks(refresh); super.onPause(); }
    private void pause() {
        Vault.block(this,"Pausado no aparelho");
        stopService(new Intent(this,Relay.class));
    }
    private void clearFields() {
        for (EditText e : new EditText[]{key,ip,user,password,port}) e.setText("");
        consent.setChecked(false);
    }
    private void apply() {
        if (!consent.isChecked()) { show("Confirme a autorização de envio."); return; }
        if (Vault.enabled(this)) return;
        if (password.length()==0 && (Vault.needsPassword(this) || key.length()>0 || user.length()>0 || ip.length()>0 || port.length()>0)) {
            show("Para corrigir ou alterar o vínculo, informe a senha do gravador novamente.");
            return;
        }
        try {
            JSONObject data = Vault.saved(this) ? Vault.load(this) : new JSONObject().put("port",554);
            if (key.length()>0) data.put("key",key.getText().toString().trim());
            if (user.length()>0) data.put("user",user.getText().toString());
            if (password.length()>0) data.put("password",password.getText().toString());
            if (ip.length()>0) data.put("ip",ip.getText().toString().trim());
            if (port.length()>0) data.put("port",Integer.parseInt(port.getText().toString()));
            if (!Uplink.validKey(data.optString("key"))) { show("Confira o código de instalação."); return; }
            // Validate without opening a socket. No attempts against the recorder during setup.
            new RtspSource(data.getString("ip"),data.getInt("port"),1,2,data.getString("user"),data.getString("password")).close();
            Vault.save(this,data);
            clearFields();
            Boot.start(this);
            if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != 0)
                requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS},1);
        } catch (Exception e) {
            Vault.block(this,"Confira os dados locais e a permissão de execução.");
            show("Falha ao preparar a conexão. Confira a configuração.");
        }
    }
}

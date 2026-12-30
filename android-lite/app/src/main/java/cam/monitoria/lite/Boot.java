package cam.monitoria.lite;

import android.content.*;
import android.os.Build;

public final class Boot extends BroadcastReceiver {
    static void start(Context context) {
        Intent intent = new Intent(context, Relay.class);
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent);
        else context.startService(intent);
    }

    @Override public void onReceive(Context context, Intent intent) {
        if (Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction()) && Vault.enabled(context)) {
            try { start(context); }
            catch (RuntimeException denied) { Vault.block(context, "Abra o aplicativo para retomar após reiniciar."); }
        }
    }
}

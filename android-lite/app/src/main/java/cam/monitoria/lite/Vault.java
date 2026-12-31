package cam.monitoria.lite;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

/** Local configuration only. Never include it in crash reports, backups or saved views. */
final class Vault {
    private static final String ALIAS = "monitoria.local.dvr.v1";
    private static SharedPreferences prefs(Context c) { return c.getSharedPreferences("local", Context.MODE_PRIVATE); }
    static boolean needsPassword(Context c) { return prefs(c).getBoolean("refused",false); }
    static void refuse(Context c) {
        prefs(c).edit().putBoolean("refused",true).putBoolean("enabled",false).commit();
    }
    static boolean enabled(Context c) { return prefs(c).getBoolean("enabled", false); }
    static boolean saved(Context c) { return prefs(c).contains("data"); }
    static boolean block(Context c, String reason) {
        return prefs(c).edit().putBoolean("enabled", false).putString("reason", reason).commit();
    }
    static String reason(Context c) { return prefs(c).getString("reason", "Aguardando configuração"); }
    private static SecretKey key(boolean create) throws Exception {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        if (keys.containsAlias(ALIAS)) return (SecretKey) keys.getKey(ALIAS, null);
        if (!create) throw new IOException();
        KeyGenerator generator = KeyGenerator.getInstance("AES", "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }
    static void save(Context c, JSONObject data) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key(true));
        byte[] blob = cipher.doFinal(data.toString().getBytes(StandardCharsets.UTF_8));
        if (!prefs(c).edit().putString("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
                .putString("data", Base64.encodeToString(blob, Base64.NO_WRAP))
                .putBoolean("enabled", true).remove("refused").remove("reason").commit()) throw new IOException();
    }
    static JSONObject load(Context c) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128,
            Base64.decode(prefs(c).getString("iv",""), Base64.NO_WRAP)));
        return new JSONObject(new String(cipher.doFinal(Base64.decode(
            prefs(c).getString("data",""), Base64.NO_WRAP)), StandardCharsets.UTF_8));
    }
    static void forget(Context c) throws Exception {
        if (!prefs(c).edit().clear().commit()) throw new IOException();
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        keys.deleteEntry(ALIAS);
    }
}

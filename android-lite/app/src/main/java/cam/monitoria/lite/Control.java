package cam.monitoria.lite;

import java.io.*;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.*;
import javax.net.ssl.HttpsURLConnection;
import org.json.*;

/** Only channel choices and health counters cross this boundary. No network credentials or video. */
final class Control {
    static final class Plan {
        final String host;
        final int port;
        final Map<Integer,Integer> channels = new LinkedHashMap<>();
        Plan(JSONObject obj) throws Exception {
            host = obj.getString("host");
            port = obj.getInt("port");
            JSONArray array = obj.getJSONArray("channels");
            if (!obj.getBoolean("enabled") || array.length() > 4 || array.length() == 0 ||
                !host.matches("[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\\.monitoria\\.cam") || port < 21000 || port > 21999)
                throw new IOException();
            for (int i=0; i<array.length(); i++) {
                JSONObject row = array.getJSONObject(i);
                int channel = row.getInt("channel"), stream = row.getInt("stream");
                if (channel < 1 || channel > 8 || stream < 1 || stream > 2 ||
                    channels.put(channel,stream) != null) throw new IOException();
            }
        }
    }
    static Plan poll(android.net.Network network, String key, JSONArray status, boolean cooling) throws Exception {
        if (!Uplink.validKey(key)) throw new Uplink.Denied();
        HttpsURLConnection req = (HttpsURLConnection) network.openConnection(new URL("https://monitoria.cam/api/agent/lite"));
        try {
            req.setInstanceFollowRedirects(false);
            req.setUseCaches(false);
            req.setDoOutput(true);
            req.setRequestMethod("POST");
            req.setConnectTimeout(8000);
            req.setReadTimeout(10000);
            req.setRequestProperty("Authorization", "Bearer " + key);
            req.setRequestProperty("Content-Type", "application/json");
            byte[] data = new JSONObject().put("kind", "phone").put("version",1)
                .put("cooling",cooling).put("pssKb", android.os.Debug.getPss()).put("status", status).toString().getBytes(StandardCharsets.UTF_8);
            req.setFixedLengthStreamingMode(data.length);
            try (OutputStream out = req.getOutputStream()) { out.write(data); }
            int code = req.getResponseCode();
            if (code == 401 || code == 403) throw new Uplink.Denied();
            if (code != 200) throw new IOException();
            try (InputStream in = req.getInputStream()) {
                byte[] buffer = new byte[4097];
                int n = 0, count;
                while (n < buffer.length && (count = in.read(buffer, n, buffer.length-n)) > 0) n += count;
                if (n == buffer.length) throw new IOException();
                JSONObject plan = new JSONObject(new String(buffer,0,n,StandardCharsets.UTF_8));
                if (!plan.optBoolean("enabled")) throw new Uplink.Denied();
                return new Plan(plan);
            }
        } finally { req.disconnect(); }
    }
}

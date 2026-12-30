package cam.monitoria.lite;

import java.io.BufferedInputStream;
import java.io.Closeable;
import java.io.EOFException;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.net.SocketFactory;

/** One DVR channel, one TCP connection. No decoding, recording or frame queue on the PDV. */
public final class RtspSource implements Closeable {
    public interface Sink {
        void start(String sdp) throws IOException;
        /** Synchronous. The buffer belongs to the source and is reused on return. */
        void packet(int index, byte[] bytes, int offset, int length) throws IOException;
    }

    /** Stop reconnecting until an operator updates access. */
    public static final class AuthException extends IOException {
        private static final long serialVersionUID = 1L;
        AuthException() { super("dvr_auth"); }
    }

    private static final int IO_MS = 10000;
    private static final int MAX_HEAD = 16384, MAX_SDP = 32768;
    private final String host, uri, username, password;
    private final InetSocketAddress target;
    private final SocketFactory factory;
    private volatile boolean closed;
    private Socket socket;
    private BufferedInputStream in;
    private OutputStream out;
    private int sequence;
    private String session;
    private Digest digest;

    public RtspSource(String ipv4, int port, int channel, int stream, String username, String password) {
        this(ipv4, port, channel, stream, username, password, SocketFactory.getDefault());
    }

    /** Android callers can bind to a particular local Network via its SocketFactory. */
    public RtspSource(String ipv4, int port, int channel, int stream, String username, String password,
                      SocketFactory factory) {
        if (ipv4 == null || ipv4.length() > 15 || port < 1 || port > 65535 ||
                channel < 1 || channel > 256 || (stream != 1 && stream != 2) ||
                !validCredential(username) || username.indexOf(':') >= 0 ||
                !validCredential(password) || factory == null) {
            throw new IllegalArgumentException("dvr_config");
        }
        try {
            String[] parts = ipv4.split("\\.", -1);
            if (parts.length != 4) throw invalid();
            byte[] address = new byte[4];
            for (int i = 0; i < 4; i++) address[i] = (byte) number(parts[i], 255);
            InetAddress ip = InetAddress.getByAddress(address); // No DNS or redirects.
            if (!ip.isSiteLocalAddress() || !ipv4.equals(ip.getHostAddress())) throw invalid();
            target = new InetSocketAddress(ip, port);
        } catch (IOException e) {
            throw new IllegalArgumentException("dvr_address");
        }
        this.factory = factory;
        this.host = ipv4;
        this.username = username;
        this.password = password;
        uri = "rtsp://" + ipv4 + ":" + port + "/Streaming/Channels/" + (channel * 100 + stream);
    }

    private static boolean validCredential(String s) {
        return s != null && !s.isEmpty() && s.length() <= 256 && !s.matches("(?s).*\\p{Cntrl}.*");
    }

    public void run(Sink sink) throws IOException {
        Socket local;
        synchronized (this) {
            if (closed || socket != null) throw new IOException("dvr_closed");
            local = socket = factory.createSocket();
        }
        try {
            local.connect(target, 5000);
            local.setSoTimeout(IO_MS);
            in = new BufferedInputStream(local.getInputStream(), 16384);
            out = local.getOutputStream();
            Response description = request("DESCRIBE", uri, "Accept: application/sdp\r\n");
            String base = description.headers.get("content-base");
            if (base == null) base = description.headers.get("content-location");
            Video video = selectVideo(description.body, base == null ? uri : control(uri, base));
            Response setup = request("SETUP", video.track,
                    "Transport: RTP/AVP/TCP;unicast;interleaved=0-1\r\n");
            String transport = setup.require("transport").replace(" ", "").toLowerCase(Locale.US);
            if (!transport.startsWith("rtp/avp/tcp;") ||
                    !(transport + ";").contains(";interleaved=0-1;")) throw invalid();
            String[] params = setup.require("session").split(";");
            if (params.length == 0 || !params[0].matches("[A-Za-z0-9_.+~-]{1,256}")) throw invalid();
            session = params[0];
            int seconds = 60;
            for (String part : params) {
                String p = part.trim().toLowerCase(Locale.US);
                if (p.startsWith("timeout=")) seconds = number(p.substring(8).trim(), 86400);
            }
            if (seconds < 2) throw invalid();
            request("PLAY", video.aggregate, "");
            sink.start(video.sdp);
            stream(video, sink, Math.min(25, seconds / 2) * 1000L);
        } finally {
            close();
        }
    }

    @Override public synchronized void close() {
        closed = true;
        if (socket != null) {
            try { socket.close(); } catch (IOException ignored) { }
        }
    }

    private static long now() { return System.nanoTime() / 1000000L; }
    private static IOException invalid() { return new IOException("dvr_protocol"); }

    private static int number(String s, int max) throws IOException {
        if (s.isEmpty() || s.length() > 9) throw invalid();
        int n = 0;
        for (int i = 0; i < s.length(); i++) {
            int digit = s.charAt(i) - '0';
            if (digit < 0 || digit > 9) throw invalid();
            n = n * 10 + digit;
        }
        if (n > max) throw invalid();
        return n;
    }

    private void send(String method, String url, String extra) throws IOException {
        StringBuilder b = new StringBuilder(method).append(' ').append(url)
                .append(" RTSP/1.0\r\nCSeq: ").append(++sequence).append("\r\n");
        if (session != null) b.append("Session: ").append(session).append("\r\n");
        if (digest != null) b.append("Authorization: ").append(digest.auth(method, url)).append("\r\n");
        b.append(extra).append("\r\n");
        out.write(b.toString().getBytes(StandardCharsets.UTF_8));
        out.flush();
    }

    /** Never retry a rejected credential, even if the DVR returns a new challenge. */
    private Response request(String method, String url, String extra) throws IOException {
        send(method, url, extra);
        Response r = response(readByte());
        if (r.status == 401 && digest == null) {
            digest = new Digest(r.headers.get("www-authenticate"));
            // An incomplete first authenticated exchange is ambiguous. Do not send
            // the same login from every worker while the recorder is counting failures.
            try {
                send(method, url, extra);
                r = response(readByte());
            } catch (IOException uncertain) {
                if (closed) throw uncertain;
                throw new AuthException();
            }
        }
        r.check();
        return r;
    }

    private static final class Response {
        final Map<String, String> headers = new HashMap<>();
        int status;
        String body;
        String require(String key) throws IOException {
            String value = headers.get(key);
            if (value == null || value.isEmpty()) throw invalid();
            return value;
        }
        void check() throws IOException {
            if (status == 401 || status == 403) throw new AuthException();
            if (status != 200) throw invalid();
        }
    }

    private int readByte() throws IOException {
        int b = in.read();
        if (b < 0) throw new EOFException("dvr_eof");
        return b;
    }

    private void readFully(byte[] bytes, int length, long deadline) throws IOException {
        for (int offset = 0; offset < length;) {
            if (now() > deadline) throw new SocketTimeoutException("dvr_timeout");
            int n = in.read(bytes, offset, length - offset);
            if (n < 0) throw new EOFException("dvr_eof");
            offset += n;
        }
    }

    private Response response(int first) throws IOException {
        long deadline = now() + IO_MS;
        StringBuilder text = new StringBuilder();
        int suffix = 0;
        for (int b = first; ; b = readByte()) {
            if (b > 126 || (b < 32 && b != 9 && b != 10 && b != 13) ||
                    text.length() >= MAX_HEAD || now() > deadline) throw invalid();
            text.append((char)b);
            // Reject a refusal immediately, before parsing CSeq or the response body.
            if (text.length() == 12 &&
                (text.toString().equals("RTSP/1.0 403") ||
                 (digest != null && text.toString().equals("RTSP/1.0 401"))))
                throw new AuthException();
            suffix = (suffix << 8) | b;
            if (suffix == 0x0d0a0d0a) break;
        }
        String[] lines = text.toString().split("\r\n");
        if (lines.length < 2 || lines.length > 100 || !lines[0].startsWith("RTSP/1.0 ") ||
                lines[0].length() < 12) throw invalid();
        Response r = new Response();
        r.status = number(lines[0].substring(9, 12), 999);
        for (int i = 1; i < lines.length; i++) {
            int colon = lines[i].indexOf(':');
            if (colon <= 0) throw invalid();
            String k = lines[i].substring(0, colon).trim().toLowerCase(Locale.US);
            String v = lines[i].substring(colon + 1).trim();
            if (k.equals("www-authenticate") && !v.regionMatches(true, 0, "Digest ", 0, 7)) continue;
            if (r.headers.put(k, v) != null && (k.equals("cseq") || k.equals("content-length"))) throw invalid();
        }
        if (number(r.require("cseq"), Integer.MAX_VALUE) != sequence) throw invalid();
        String length = r.headers.get("content-length");
        byte[] body = new byte[length == null ? 0 : number(length, MAX_SDP)];
        readFully(body, body.length, deadline);
        r.body = new String(body, StandardCharsets.UTF_8);
        return r;
    }

    /** Read keepalive replies in-band so RTP is never queued waiting for an OPTIONS response. */
    private void stream(Video video, Sink sink, long interval) throws IOException {
        byte[] buffer = new byte[65535];
        long lastVideo = now(), lastRequest = lastVideo;
        boolean waiting = false;
        while (!closed) {
            long t = now();
            if (t - lastVideo > IO_MS || (waiting && t - lastRequest > IO_MS))
                throw new SocketTimeoutException("dvr_stalled");
            if (!waiting && t - lastRequest >= interval) {
                send("OPTIONS", video.aggregate, "");
                lastRequest = t;
                waiting = true;
            }
            int first = readByte();
            if (first != '$') {
                if (!waiting) throw invalid();
                response(first).check();
                waiting = false;
                continue;
            }
            int index = readByte();
            int size = (readByte() << 8) | readByte();
            readFully(buffer, size, t + IO_MS);
            if (size < 2 || (buffer[0] & 0xc0) != 0x80) continue;
            if (index == 0 && size > 12 && (buffer[1] & 0x7f) == video.payload) {
                lastVideo = now();
                sink.packet(0, buffer, 0, size);
            } else if (index == 1 && size >= 28 && (buffer[1] & 255) == 200) {
                // Only the sender report is needed for clock sync. Drop SDES with local names.
                int n = 4 * (1 + ((buffer[2] & 255) << 8) + (buffer[3] & 255));
                if (n <= size && n == 28 + 24 * (buffer[0] & 31)) sink.packet(1, buffer, 0, n);
            }
        }
    }

    private String control(String base, String ref) throws IOException {
        if (ref.isEmpty() || ref.length() > 1024 || ref.startsWith("//")) throw invalid();
        try {
            URI parent = new URI(base);
            if (!parent.getPath().endsWith("/")) {
                parent = new URI("rtsp", null, host, target.getPort(), parent.getPath() + "/", null, null);
            }
            URI resolved = parent.resolve(new URI(ref));
            int port = resolved.getPort() == -1 ? 554 : resolved.getPort();
            if (!"rtsp".equalsIgnoreCase(resolved.getScheme()) || resolved.getUserInfo() != null ||
                    !host.equals(resolved.getHost()) || port != target.getPort() ||
                    resolved.getFragment() != null || resolved.getPath() == null) throw invalid();
            return resolved.toASCIIString();
        } catch (URISyntaxException e) {
            throw invalid();
        }
    }

    private static final class Video {
        String aggregate, track, sdp;
        int payload;
    }

    /** Rebuild rather than relay the DVR's SDP: no host, serial, absolute controls or audio. */
    private Video selectVideo(String body, String base) throws IOException {
        String[] lines = body.split("\\r?\\n");
        if (lines.length > 512) throw invalid();
        String aggregate = uri;
        int i = 0;
        while (i < lines.length && !lines[i].startsWith("m=")) {
            String line = lines[i++].trim();
            if (line.startsWith("a=control:") && !line.equals("a=control:*"))
                aggregate = control(base, line.substring(10));
        }
        while (i < lines.length) {
            String media = lines[i++].trim();
            int start = i;
            while (i < lines.length && !lines[i].startsWith("m=")) i++;
            if (!media.startsWith("m=video ")) continue;
            String[] fields = media.split("\\s+");
            if (fields.length < 4 || fields.length > 36 || !fields[2].equals("RTP/AVP")) continue;
            for (int f = 3; f < fields.length; f++) {
                Video video = new Video();
                video.payload = number(fields[f], 127);
                if (video.payload < 96) continue;
                String map = "a=rtpmap:" + video.payload + " ";
                String params = "a=fmtp:" + video.payload + " ";
                String codec = null, fmtp = "", track = null;
                for (int j = start; j < i; j++) {
                    String line = lines[j].trim();
                    if (line.startsWith(map)) codec = line.substring(map.length()).trim().toUpperCase(Locale.US);
                    if (line.startsWith(params)) fmtp = line.substring(params.length());
                    if (line.startsWith("a=control:")) track = line.substring(10).trim();
                }
                if (!"H264/90000".equals(codec) && !"H265/90000".equals(codec)) continue;
                if (track == null || track.equals("*")) throw invalid();
                video.track = control(base, track);
                video.aggregate = aggregate;
                String filtered = filterParams(fmtp);
                video.sdp = "v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=MonitorIA\r\nc=IN IP4 0.0.0.0\r\n"
                        + "t=0 0\r\na=control:*\r\nm=video 0 RTP/AVP " + video.payload + "\r\n"
                        + map + codec + "\r\n" + (filtered.isEmpty() ? "" : params + filtered + "\r\n")
                        + "a=control:trackID=0\r\n";
                return video;
            }
        }
        throw new IOException("dvr_video");
    }

    private static String filterParams(String fmtp) throws IOException {
        if (fmtp.length() > 4096) throw invalid();
        StringBuilder result = new StringBuilder();
        for (String raw : fmtp.split(";")) {
            String pair = raw.trim();
            if (!pair.matches("(?:packetization-mode|profile-level-id|profile-id|tier-flag|level-id|"
                    + "interop-constraints|sprop-parameter-sets|sprop-vps|sprop-sps|sprop-pps)=[a-zA-Z0-9+/=,]+"))
                continue;
            if (result.length() > 0) result.append(';');
            result.append(pair);
        }
        return result.toString();
    }

    private static final Pattern FIELD = Pattern.compile(
            "([A-Za-z0-9_-]+)\\s*=\\s*(?:\"([^\"\\r\\n]*)\"|([^,\\s\"]+))\\s*(?:,\\s*|$)");

    private final class Digest {
        final String algorithm, realm, nonce, opaque, cnonce;
        final boolean qop;
        int counter;

        Digest(String header) throws IOException {
            if (header == null || header.length() > 2048) throw new AuthException();
            Map<String,String> fields = new HashMap<>();
            String fieldsText = header.substring(7).trim();
            Matcher m = FIELD.matcher(fieldsText);
            int pos = 0;
            while (pos < fieldsText.length()) {
                if (!m.region(pos, fieldsText.length()).lookingAt()) throw new AuthException();
                fields.put(m.group(1).toLowerCase(Locale.US), m.group(2) == null ? m.group(3) : m.group(2));
                pos = m.end();
            }
            realm = fields.get("realm");
            nonce = fields.get("nonce");
            opaque = fields.get("opaque");
            algorithm = fields.containsKey("algorithm") ? fields.get("algorithm").toUpperCase(Locale.US) : "MD5";
            if (realm == null || nonce == null || nonce.isEmpty() ||
                    !(algorithm.equals("MD5") || algorithm.equals("SHA-256"))) throw new AuthException();
            qop = fields.containsKey("qop");
            if (qop && !("," + fields.get("qop").replace(" ", "") + ",").contains(",auth,"))
                throw new AuthException();
            byte[] bytes = new byte[16];
            new SecureRandom().nextBytes(bytes);
            cnonce = hex(bytes);
        }

        String auth(String method, String url) throws IOException {
            String nc = String.format(Locale.US, "%08x", ++counter);
            String first = hash(username + ":" + realm + ":" + password);
            String last = hash(method + ":" + url);
            String response = hash(first + ":" + nonce + ":" + (qop ? nc + ":" + cnonce + ":auth:" : "") + last);
            return "Digest username=" + quote(username) + ", realm=" + quote(realm) + ", nonce=" + quote(nonce)
                    + ", uri=" + quote(url) + ", response=" + quote(response) + ", algorithm=" + algorithm
                    + (qop ? ", qop=auth, nc=" + nc + ", cnonce=" + quote(cnonce) : "")
                    + (opaque == null ? "" : ", opaque=" + quote(opaque));
        }

        private String hash(String s) throws IOException {
            try {
                return hex(MessageDigest.getInstance(algorithm).digest(s.getBytes(StandardCharsets.UTF_8)));
            } catch (NoSuchAlgorithmException e) {
                throw new AuthException();
            }
        }
    }

    private static String quote(String s) {
        return "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
    }

    private static String hex(byte[] b) {
        String digits = "0123456789abcdef";
        StringBuilder s = new StringBuilder(b.length * 2);
        for (byte x : b) s.append(digits.charAt((x & 255) >>> 4)).append(digits.charAt(x & 15));
        return s.toString();
    }
}

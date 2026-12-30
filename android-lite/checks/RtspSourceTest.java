package cam.monitoria.lite;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketAddress;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.net.SocketFactory;

/** Standalone JVM contract test. All connections terminate on this process's loopback listener. */
public final class RtspSourceTest {
    private static final String IP = "192.168.88.19";
    private static final String URI = "rtsp://" + IP + ":554/Streaming/Channels/502";
    private static final String SDP = "v=0\r\ns=local-name\r\na=control:*\r\n"
            + "m=audio 0 RTP/AVP 8\r\na=control:trackID=1\r\n"
            + "m=video 0 RTP/AVP 98\r\na=rtpmap:98 H264/90000\r\n"
            + "a=fmtp:98 packetization-mode=1;sprop-parameter-sets=Z0LACg==,aMA=;local=private\r\n"
            + "a=control:trackID=2\r\n";
    private static final String CHALLENGE =
            "WWW-Authenticate: Digest realm=\"dvr\", nonce=\"example\", algorithm=MD5";
    private static final String SETUP =
            "Transport: RTP/AVP/TCP;unicast;interleaved=0-1\r\nSession: abc123;timeout=2\r\n";

    private static void check(boolean ok) {
        if (!ok) throw new AssertionError("RTSP contract");
    }

    private static final class Loopback extends SocketFactory {
        final ServerSocket listener;
        Loopback(ServerSocket s) { listener = s; }

        public Socket createSocket() {
            return new Socket() {
                @Override public void connect(SocketAddress addr, int timeout) throws IOException {
                    check(((InetSocketAddress) addr).getAddress().getHostAddress().equals(IP));
                    check(((InetSocketAddress) addr).getPort() == 554);
                    super.connect(listener.getLocalSocketAddress(), timeout);
                }
            };
        }
        public Socket createSocket(String h, int p) { throw new AssertionError(); }
        public Socket createSocket(InetAddress h, int p) { throw new AssertionError(); }
        public Socket createSocket(String h, int p, InetAddress a, int lp) { throw new AssertionError(); }
        public Socket createSocket(InetAddress h, int p, InetAddress a, int lp) { throw new AssertionError(); }
    }

    private static final class Dvr implements AutoCloseable, RtspSource.Sink {
        final ServerSocket listener = new ServerSocket(0, 1, InetAddress.getLoopbackAddress());
        final RtspSource source = new RtspSource(IP, 554, 5, 2, "view", "fake-pass", new Loopback(listener));
        final AtomicReference<Throwable> outcome = new AtomicReference<>();
        final Thread worker;
        final Socket peer;
        final BufferedReader reader;
        final OutputStream out;
        int seq;
        volatile String sdp;
        volatile int rtp, rtcp;

        final RtspSource.Sink downstream;

        Dvr() throws IOException { this(null); }

        Dvr(RtspSource.Sink downstream) throws IOException {
            this.downstream = downstream;
            worker = new Thread(() -> {
                try { source.run(this); } catch (Throwable t) { outcome.set(t); }
            });
            worker.setDaemon(true);
            worker.start();
            listener.setSoTimeout(3000);
            peer = listener.accept();
            peer.setSoTimeout(4000);
            reader = new BufferedReader(new InputStreamReader(peer.getInputStream(), StandardCharsets.US_ASCII));
            out = peer.getOutputStream();
        }

        public void start(String value) throws IOException {
            check(sdp == null);
            check(!value.contains("local") && !value.contains("private") && !value.contains("rtsp://"));
            check(!value.contains("fake-pass") && !value.contains(IP) && !value.contains("audio"));
            check(value.endsWith("a=control:trackID=0\r\n"));
            if (downstream != null) downstream.start(value);
            sdp = value;
        }

        public void packet(int idx, byte[] buf, int offset, int length) throws IOException {
            check(sdp != null && offset == 0);
            if (downstream != null) downstream.packet(idx, buf, offset, length);
            if (idx == 0) {
                check(length == 13 && buf[12] == 101);
                rtp++;
            } else {
                check(idx == 1 && length == 28);
                rtcp++;
            }
        }

        String request(String expected) throws IOException {
            check((expected + " RTSP/1.0").equals(reader.readLine()));
            StringBuilder headers = new StringBuilder();
            String s;
            while ((s = reader.readLine()) != null && !s.isEmpty()) headers.append(s).append('\n');
            check(headers.toString().contains("CSeq: " + (++seq) + "\n"));
            check(!headers.toString().contains("fake-pass"));
            return headers.toString();
        }

        void reply(int code, String extra, String body) throws IOException {
            write("RTSP/1.0 " + code + " status\r\nCSeq: " + seq + "\r\n" + extra +
                    "Content-Length: " + body.length() + "\r\n\r\n" + body);
        }
        void write(String s) throws IOException {
            out.write(s.getBytes(StandardCharsets.US_ASCII));
        }

        void packet(int idx, int pt) throws IOException {
            byte[] b = new byte[idx == 1 ? 40 : 13];
            b[0] = (byte)128;
            b[1] = (byte)pt;
            b[3] = 6;
            b[12] = 101;
            out.write(new byte[]{36, (byte)idx, 0, (byte)b.length});
            out.write(b);
        }

        void finish(boolean auth) throws Exception {
            worker.join(1500);
            check(!worker.isAlive());
            Throwable t = outcome.get();
            if (t instanceof Error) throw (Error)t;
            check(t instanceof IOException && auth == (t instanceof RtspSource.AuthException));
            check(!t.toString().contains("fake-pass"));
            check(reader.readLine() == null); // No retries or text fallback.
        }

        public void close() throws IOException { source.close(); peer.close(); listener.close(); }
    }

    private static String md5(String text) throws Exception {
        byte[] bytes = MessageDigest.getInstance("MD5").digest(text.getBytes(StandardCharsets.UTF_8));
        StringBuilder result = new StringBuilder();
        for (byte b : bytes) result.append(String.format("%02x", b));
        return result.toString();
    }

    static void success(boolean modern, RtspSource.Sink downstream) throws Exception {
        try (Dvr dvr = new Dvr(downstream)) {
            check(!dvr.request("DESCRIBE " + URI).contains("Authorization"));
            dvr.reply(401, CHALLENGE + (modern ? ", qop=\"auth,auth-int\"" : "") + "\r\n", "");
            String auth = dvr.request("DESCRIBE " + URI);
            check(auth.contains("Authorization: Digest "));
            String qop = "";
            if (modern) {
                Matcher m = Pattern.compile("cnonce=\"([a-f0-9]{32})\"").matcher(auth);
                check(m.find());
                qop = "00000001:" + m.group(1) + ":auth:";
            }
            String expected = md5(md5("view:dvr:fake-pass") + ":example:" + qop + md5("DESCRIBE:" + URI));
            check(auth.contains("response=\"" + expected + "\""));
            String sdp = modern ? SDP : SDP.replace("H264", "H265")
                    .replace("trackID=2", URI + "/trackID=2")
                    .replace("packetization-mode=1;sprop-parameter-sets=Z0LACg==,aMA=", "sprop-vps=QDg=");
            dvr.reply(200, "Content-Base: " + URI + "/\r\n", sdp);
            String setup = dvr.request("SETUP " + URI + "/trackID=2");
            check(setup.contains("interleaved=0-1") && setup.contains("Authorization: Digest"));
            if (modern) check(setup.contains("nc=00000002"));
            dvr.reply(200, SETUP, "");
            check(dvr.request("PLAY " + URI).contains("Session: abc123"));
            dvr.reply(200, "", "");
            dvr.packet(2, 8); // Ignored extra channel.
            dvr.packet(0, 8); // Ignored unexpected payload.
            dvr.packet(0, 98 | 128);
            dvr.packet(1, 200);
            if (modern) {
                Thread.sleep(1100);
                dvr.packet(0, 98);
                check(dvr.request("OPTIONS " + URI).contains("Session: abc123"));
                dvr.packet(0, 98); // Media can interleave with the keepalive response.
                dvr.reply(200, "", "");
            }
            int count = modern ? 3 : 1;
            for (int i = 0; i < 100 && (dvr.rtp < count || dvr.rtcp < 1); i++) Thread.sleep(10);
            check(dvr.rtp == count && dvr.rtcp == 1);
            check(dvr.sdp.contains(modern ? "H264" : "H265"));
            check(dvr.sdp.contains(modern ? "sprop-parameter-sets=Z0LACg==,aMA=" : "sprop-vps=QDg="));
            dvr.source.close();
            dvr.worker.join(1000);
            check(!dvr.worker.isAlive());
            Throwable t = dvr.outcome.get();
            check(t == null || t instanceof IOException);
        }
    }

    public static void main(String[] args) throws Exception {
        for (String host : new String[]{"example.invalid", "1.1.1.1", "127.0.0.1", "192.168.00.1", "::1"}) {
            try {
                new RtspSource(host, 554, 1, 2, "view", "fake-pass");
                throw new AssertionError();
            } catch (IllegalArgumentException expected) { }
        }
        success(true, null);
        success(false, null);
        try (Dvr d = new Dvr()) {
            d.request("DESCRIBE " + URI);
            d.reply(401, CHALLENGE + "\r\n", "");
            d.request("DESCRIBE " + URI);
            d.reply(401, CHALLENGE + "\r\n", "");
            d.finish(true);
        }
        for (String reply : new String[]{"RTSP/1.0 401 Refused\r\nCSeq: 2\r\nContent-Length: 100\r\n\r\n",
                "RTSP/1.0 403 Refused\r\nCSeq: 99\r\n\r\n", "RTSP/1.0 401", ""}) {
            try (Dvr d = new Dvr()) {
                d.request("DESCRIBE " + URI);
                d.reply(401, CHALLENGE + "\r\n", "");
                check(d.request("DESCRIBE " + URI).contains("Authorization: Digest"));
                d.write(reply);
                d.peer.shutdownOutput();
                d.finish(true);
            }
        }
        try (Dvr d = new Dvr()) {
            d.request("DESCRIBE " + URI);
            d.reply(401, "WWW-Authenticate: Basic realm=\"local\"\r\n", "");
            d.finish(true);
        }
        try (Dvr d = new Dvr()) {
            d.request("DESCRIBE " + URI);
            d.reply(200, "Content-Base: rtsp://192.168.88.20/\r\n", SDP);
            d.finish(false);
        }
        try (Dvr d = new Dvr()) {
            d.request("DESCRIBE " + URI);
            d.reply(200, "", SDP.replace("H264", "JPEG"));
            d.finish(false);
        }
        try (Dvr d = new Dvr()) {
            d.request("DESCRIBE " + URI);
            d.reply(200, "", SDP);
            d.request("SETUP " + URI + "/trackID=2");
            d.reply(200, SETUP, "");
            d.request("PLAY " + URI);
            d.reply(200, "", "");
            d.out.write(new byte[]{36, 0, -1, -1, -128, 98});
            d.peer.shutdownOutput();
            d.finish(false);
            check(d.rtp == 0); // Never emit a partial packet after TCP disconnect.
        }
        for (String track : new String[]{"rtsp://192.168.88.20/video", "rtsp://" + IP + ":123/video",
                "rtsp://user:pwd@" + IP + "/video", "//host/video", "http://" + IP + ":554/video"}) {
            try (Dvr d = new Dvr()) {
                d.request("DESCRIBE " + URI);
                d.reply(200, "", SDP.replace("trackID=2", track));
                d.finish(false);
            }
        }
        for (String reply : new String[]{"RTSP/1.0 302 Redirect\r\nCSeq: 1\r\nLocation: rtsp://else/\r\n\r\n",
                "RTSP/1.0 200 OK\r\nCSeq: 1\r\nContent-Length: 99999999\r\n\r\n",
                "RTSP/1.0 200 OK\r\nCSeq: 1\r\nX: " + new String(new char[16384]).replace('\0', 'a'),
                "RTSP/1.0 200 OK\r\nCSeq: 2\r\n\r\n"}) {
            try (Dvr d = new Dvr()) {
                d.request("DESCRIBE " + URI);
                d.write(reply);
                d.finish(false);
            }
        }
        System.out.println("RTSP OK: AVC, HEVC, Digest, redaction, interleaving, keepalive, close, bounds, pinning");
    }
}

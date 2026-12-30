package cam.monitoria.lite;

import java.io.DataInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.SocketException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.security.KeyStore;
import java.util.UUID;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLException;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManagerFactory;

/**
 * JVM 17+ integration test. Launches a private child JVM with loopback-only name
 * resolution. Uses the normal JSSE trust/hostname checks with disposable test keys.
 */
public final class UplinkTest {
    private static final String HOST = "local-ml1.monitoria.cam";
    private static final String MISMATCH = "wrong-ml1.monitoria.cam";
    private static final String KEY = UUID.randomUUID() + "." + new String(new char[43]).replace('\0', 'A');
    private static final String STORE_PASSWORD = "disposable";
    private enum Case { VIDEO, DENY, UNKNOWN_REPLY, EOF, MISMATCH, UNTRUSTED }

    private static void check(boolean condition, String reason) {
        if (!condition) throw new AssertionError(reason);
    }

    private static String tool(String name) {
        return Paths.get(System.getProperty("java.home"), "bin", name).toString();
    }

    private static void run(String... args) throws Exception {
        Process process = new ProcessBuilder(args).inheritIO().start();
        try {
            check(process.waitFor(40, TimeUnit.SECONDS) && process.exitValue() == 0, "test subprocess");
        } finally {
            if (process.isAlive()) process.destroyForcibly();
        }
    }

    private static void isolated() throws Exception {
        Path dir = Files.createTempDirectory("ml1-");
        Path store = dir.resolve("test.p12");
        Path hosts = dir.resolve("hosts");
        try {
            Files.write(hosts, ("127.0.0.1 localhost " + HOST + " " + MISMATCH + "\n")
                    .getBytes(StandardCharsets.US_ASCII));
            run(tool("keytool"), "-genkeypair", "-alias", "gateway", "-keyalg", "RSA", "-keysize", "2048",
                    "-dname", "CN=" + HOST, "-ext", "SAN=dns:" + HOST, "-validity", "1", "-storetype", "PKCS12",
                    "-keystore", store.toString(), "-storepass", STORE_PASSWORD, "-noprompt");
            run(tool("java"), "-Djdk.net.hosts.file=" + hosts, "-cp", System.getProperty("java.class.path"),
                    UplinkTest.class.getName(), store.toString());
        } finally {
            Files.deleteIfExists(store);
            Files.deleteIfExists(hosts);
            Files.deleteIfExists(dir);
        }
    }

    private static SSLContext gateway(Path store) throws Exception {
        KeyStore keys = KeyStore.getInstance("PKCS12");
        char[] password = STORE_PASSWORD.toCharArray();
        try (InputStream in = Files.newInputStream(store)) { keys.load(in, password); }
        KeyManagerFactory km = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        km.init(keys, password);
        SSLContext server = SSLContext.getInstance("TLS");
        server.init(km.getKeyManagers(), null, null);
        KeyStore trust = KeyStore.getInstance("PKCS12");
        trust.load(null, null);
        trust.setCertificateEntry("gateway", keys.getCertificate("gateway"));
        TrustManagerFactory tm = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        tm.init(trust);
        SSLContext client = SSLContext.getInstance("TLS");
        client.init(null, tm.getTrustManagers(), null);
        SSLContext.setDefault(client);
        return server;
    }

    private static void verifyVideo(DataInputStream in) throws Exception {
        int length = in.readInt();
        check(length > 0 && length <= 8192, "ML1 SDP length");
        byte[] value = new byte[length];
        in.readFully(value);
        String sdp = new String(value, StandardCharsets.US_ASCII);
        check(sdp.contains("m=video 0 RTP/AVP 98\r\n") && sdp.contains("a=rtpmap:98 H264/90000\r\n")
                && sdp.endsWith("a=control:trackID=0\r\n"), "ML1 SDP codec/track");
        check(!sdp.contains("192.168.") && !sdp.contains("fake-pass") && !sdp.contains("audio")
                && !sdp.contains("local") && !sdp.contains("rtsp://"), "ML1 redaction");
        // The slow synthetic camera flushes two RTP packets and one sender report.
        for (int index : new int[]{0, 1, 0}) {
            check(in.readUnsignedByte() == '$' && in.readUnsignedByte() == index, "ML1 framing");
            int n = in.readUnsignedShort();
            check(n == (index == 0 ? 13 : 28), "ML1 packet length");
            byte[] packet = new byte[n];
            in.readFully(packet);
            check((packet[0] & 0xff) == 128, "RTP version");
            if (index == 0) {
                check((packet[1] & 127) == 98 && packet[12] == 101, "RTP byte integrity");
            } else check((packet[1] & 255) == 200, "RTCP SR only");
        }
    }

    private static void serve(SSLServerSocket listener, Case mode) throws Exception {
        try (SSLSocket s = (SSLSocket) listener.accept()) {
            s.setSoTimeout(6000);
            if (mode == Case.MISMATCH || mode == Case.UNTRUSTED) {
                try {
                    s.startHandshake();
                    throw new AssertionError("client accepted an invalid gateway identity");
                } catch (SSLException | SocketException expected) { return; }
            }
            s.startHandshake();
            check("TLSv1.2".equals(s.getSession().getProtocol()), "TLS negotiation");
            DataInputStream in = new DataInputStream(s.getInputStream());
            String expected = "ML1 " + KEY.replace('.', ' ') + " 5\n";
            for (int i = 0; i < expected.length(); i++) {
                check(in.readUnsignedByte() == expected.charAt(i), "ML1 login");
            }
            if (mode == Case.EOF) return;
            String reply = mode == Case.VIDEO ? "OK\n" : mode == Case.DENY ? "DENY\n" : "NO\n";
            s.getOutputStream().write(reply.getBytes(StandardCharsets.US_ASCII));
            s.getOutputStream().flush();
            if (mode == Case.VIDEO) verifyVideo(in);
            else {
                try { check(in.read() < 0, "video before authorization"); }
                catch (SSLException | SocketException expectedClose) { /* raw socket close */ }
            }
        }
    }

    private static void verify(SSLContext server, Case mode) throws Exception {
        String host = mode == Case.MISMATCH ? MISMATCH : HOST;
        InetAddress target = InetAddress.getByName(host);
        check(target.isLoopbackAddress(), "test must stay on loopback");
        try (SSLServerSocket listener = (SSLServerSocket) server.getServerSocketFactory()
                .createServerSocket(0, 1, target)) {
            listener.setSoTimeout(6000);
            FutureTask<Void> peer = new FutureTask<>(() -> { serve(listener, mode); return null; });
            Thread thread = new Thread(peer, "fake-ml1");
            thread.setDaemon(true);
            thread.start();
            try (Uplink client = new Uplink(new java.net.Socket(), InetAddress::getByName)) {
                try {
                    client.connect(host, listener.getLocalPort(), KEY, 5);
                    check(mode == Case.VIDEO, "unauthorized session");
                } catch (Uplink.Denied denied) {
                    check(mode == Case.DENY, "unexpected denial");
                } catch (SSLException tls) {
                    check(mode == Case.MISMATCH || mode == Case.UNTRUSTED, "unexpected TLS failure");
                } catch (IOException rejected) {
                    check(mode == Case.EOF || mode == Case.UNKNOWN_REPLY, "unexpected login error");
                }
                if (mode == Case.VIDEO) {
                    RtspSourceTest.success(true, client);
                    check(client.bytes == 3 * 13, "RTP only in traffic counters");
                } else check(client.bytes == 0, "rejected session leaked media");
            }
            peer.get(7, TimeUnit.SECONDS);
        }
    }

    public static void main(String[] args) throws Exception {
        String version = System.getProperty("java.specification.version", "0");
        check(version.matches("[0-9]+") && Integer.parseInt(version) >= 17, "requires JDK 17+");
        if (args.length == 0) { isolated(); return; }
        check(System.getProperty("jdk.net.hosts.file") != null, "expected a private hosts file");
        check(Uplink.validKey(KEY) && !Uplink.validKey(KEY + "\n") && !Uplink.validKey("x"), "key format");
        SSLContext original = SSLContext.getDefault();
        SSLContext server = gateway(Paths.get(args[0]));
        try {
            for (Case test : new Case[]{Case.VIDEO, Case.DENY, Case.UNKNOWN_REPLY, Case.EOF, Case.MISMATCH})
                verify(server, test);
        } finally {
            SSLContext.setDefault(original);
        }
        verify(server, Case.UNTRUSTED);
        System.out.println("ML1 OK: simulated DVR to TLS, SDP, RTP, RTCP, DENY, bad reply, EOF, wrong host, untrusted");
    }
}

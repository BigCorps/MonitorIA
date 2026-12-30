package cam.monitoria.lite;

import java.io.DataInputStream;
import java.io.FileInputStream;
import java.net.InetAddress;
import java.security.KeyStore;
import java.security.cert.CertificateFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManagerFactory;

/** Desktop-only interoperability check. Never bundled in the Android APK. */
public final class UplinkProbe {
    public static void main(String[] args) throws Exception {
        String host = "probe.monitoria.cam";
        if (!InetAddress.getByName(host).isLoopbackAddress()) throw new AssertionError();
        KeyStore store = KeyStore.getInstance(KeyStore.getDefaultType());
        store.load(null, null);
        try (FileInputStream cert = new FileInputStream(args[0])) {
            store.setCertificateEntry("loopback", CertificateFactory.getInstance("X.509").generateCertificate(cert));
        }
        TrustManagerFactory trust = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        trust.init(store);
        SSLContext context = SSLContext.getInstance("TLS");
        context.init(null, trust.getTrustManagers(), null);
        SSLContext.setDefault(context);

        try (DataInputStream data = new DataInputStream(System.in); Uplink up = new Uplink(new java.net.Socket(), InetAddress::getByName)) {
            up.connect(host, Integer.parseInt(args[1]), data.readUTF(), 1);
            up.start(data.readUTF());
            byte[] packet = new byte[13];
            for (int i = 0; i < 3; i++) {
                data.readFully(packet);
                Thread.sleep(100);
                up.packet(0, packet, 0, packet.length);
            }
            if (data.read() != -1) throw new AssertionError();
        }
    }
}

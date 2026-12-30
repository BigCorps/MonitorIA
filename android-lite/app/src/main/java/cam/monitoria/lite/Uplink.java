package cam.monitoria.lite;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.*;

/** ML1. TLS authenticated before the first byte. The peer cannot ask for a LAN connection. */
final class Uplink implements Closeable, RtspSource.Sink {
    private final Socket socket;
    interface Resolver { InetAddress resolve(String host) throws IOException; }
    private final Resolver resolver;
    Uplink(Socket socket, Resolver resolver) {
        this.socket = socket;
        this.resolver = resolver;
    }
    private DataOutputStream out;
    private long lastFlush;
    volatile long bytes;
    volatile long progress = System.nanoTime();

    static final class Denied extends IOException {}
    static boolean validKey(String key) {
        return key != null && key.matches("[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\\.[A-Za-z0-9_-]{43}");
    }

    void connect(String host, int port, String key, int channel) throws IOException {
        if (!validKey(key) || channel < 1 || channel > 8 || port < 1024 || port > 65535 ||
            !host.matches("[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\\.monitoria\\.cam")) throw new IOException();
        socket.connect(new InetSocketAddress(resolver.resolve(host), port), 8000);
        socket.setSoTimeout(12000);
        SSLSocket tls = (SSLSocket) ((SSLSocketFactory) SSLSocketFactory.getDefault())
            .createSocket(socket, host, port, true);
        SSLParameters p = tls.getSSLParameters();
        p.setEndpointIdentificationAlgorithm("HTTPS");
        tls.setSSLParameters(p);
        tls.setEnabledProtocols(new String[] {"TLSv1.2"});
        tls.startHandshake();
        progress = System.nanoTime();
        out = new DataOutputStream(new BufferedOutputStream(tls.getOutputStream(), 16384));
        out.writeBytes("ML1 " + key.replace('.', ' ') + " " + channel + "\n");
        out.flush();
        InputStream in = tls.getInputStream();
        StringBuilder line = new StringBuilder();
        int c;
        while ((c = in.read()) != '\n') {
            if (c < 0 || line.length() >= 4) throw new IOException();
            line.append((char)c);
        }
        if ("DENY".contentEquals(line)) throw new Denied();
        if (!"OK".contentEquals(line)) throw new IOException();
        progress = System.nanoTime();
    }

    @Override public void start(String sdp) throws IOException {
        byte[] value = sdp.getBytes(StandardCharsets.US_ASCII);
        if (value.length < 1 || value.length > 8192) throw new IOException();
        out.writeInt(value.length);
        out.write(value);
        out.flush();
        progress = lastFlush = System.nanoTime();
    }
    @Override public void packet(int index, byte[] bytes, int offset, int length) throws IOException {
        if ((index != 0 && index != 1) || length < 1 || length > 65535) throw new IOException();
        out.writeByte('$');
        out.writeByte(index);
        out.writeShort(length);
        out.write(bytes, offset, length);
        long now = System.nanoTime();
        if (now - lastFlush >= 80000000L) {
            out.flush();
            lastFlush = now;
        }
        if (index == 0) {
            this.bytes += length;
            progress = now;
        }
    }
    // Closing the raw socket also interrupts a stuck TLS writer without flushing a queue.
    @Override public void close() { try { socket.close(); } catch (IOException ignored) {} }
}

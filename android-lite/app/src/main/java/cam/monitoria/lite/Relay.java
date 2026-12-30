package cam.monitoria.lite;

import android.app.*;
import android.content.*;
import android.net.*;
import android.os.*;
import java.io.*;
import java.net.InetAddress;
import java.util.*;
import java.util.concurrent.*;
import org.json.*;

/** Foreground LAN device connection. Each encoder feeds one bounded TCP writer synchronously. */
public final class Relay extends Service {
    private static final String CHANNEL = "cameras";
    private static final String STOP = "cam.monitoria.lite.STOP";
    private final ScheduledExecutorService scheduler = Executors.newScheduledThreadPool(2);
    private final Map<Integer,Worker> active = new LinkedHashMap<>();
    private final Semaphore login = new Semaphore(1, true);
    static volatile String summary = "";
    private volatile boolean running;
    private volatile long validUntil;
    private JSONObject config;
    private volatile long coolingUntil;

    private synchronized boolean protectCheckout() {
        ActivityManager.MemoryInfo info = new ActivityManager.MemoryInfo();
        getSystemService(ActivityManager.class).getMemoryInfo(info);
        long now = SystemClock.elapsedRealtime();
        if (info.lowMemory) coolingUntil = now + 60000;
        if (coolingUntil <= now) return false;
        clear();
        summary = "Vídeo pausado para preservar a memória do caixa";
        return true;
    }

    private Notification notice() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26) manager.createNotificationChannel(
            new NotificationChannel(CHANNEL, "Conexão com o gravador", NotificationManager.IMPORTANCE_LOW));
        PendingIntent stop = PendingIntent.getService(this, 2, new Intent(this,Relay.class).setAction(STOP),
            PendingIntent.FLAG_IMMUTABLE);
        PendingIntent open = PendingIntent.getActivity(this, 1, new Intent(this,Setup.class), PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ?
            new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        return b.setContentTitle("MonitorIA • Conexão com o gravador")
            .setContentText("Toque para conferir os canais").setContentIntent(open)
            .setSmallIcon(android.R.drawable.ic_menu_camera).setOngoing(true)
            .addAction(new Notification.Action.Builder(null,"Parar",stop).build()).build();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
    @Override public synchronized int onStartCommand(Intent intent, int flags, int id) {
        startForeground(4,notice());
        if (intent != null && STOP.equals(intent.getAction())) Vault.block(this,"Pausado no aparelho");
        if (!Vault.enabled(this)) { stopSelf(); return START_NOT_STICKY; }
        if (!running) {
            running = true;
            summary = "Conferindo autorização…";
            scheduler.scheduleWithFixedDelay(this::observe,2,2,TimeUnit.SECONDS);
            scheduler.execute(() -> {
                try { config = Vault.load(this); }
                catch (Exception e) { block("Confira a configuração local."); return; }
                poll();
            });
        }
        return START_STICKY;
    }

    private synchronized void block(String text) {
        if (!running) return;
        running = false;
        Vault.block(this,text);
        clear();
        stopSelf();
    }
    private synchronized void clear() {
        validUntil = 0;
        for (Worker worker : active.values()) worker.cancel();
        active.clear();
    }
    @Override public synchronized void onDestroy() {
        running = false;
        clear();
        scheduler.shutdownNow();
        summary = "";
        super.onDestroy();
    }

    private synchronized void observe() {
        if (!running) return;
        if (!Vault.enabled(this)) { clear(); stopSelf(); return; }
        if (protectCheckout()) return;
        if (SystemClock.elapsedRealtime() >= validUntil) {
            if (validUntil != 0) summary = "Aguardando a renovação da autorização";
            clear();
            return;
        }
        if (!active.isEmpty()) {
            Network network = active.values().iterator().next().network;
            if (!eligible(getSystemService(ConnectivityManager.class).getNetworkCapabilities(network))) {
                clear();
                summary = "Envio pausado até o retorno da rede da loja";
                return;
            }
        }
        StringBuilder text = new StringBuilder();
        for (Worker w : active.values()) {
            Uplink out = w.current;
            if (out != null && System.nanoTime()-out.progress > 35000000000L) w.disconnect();
            boolean sent = w.sending();
            text.append("Canal ").append(w.channel).append("   •   ")
                .append(sent ? "Enviando vídeo" : w.stage).append('\n');
        }
        summary = text.toString().trim();
    }

    private synchronized JSONArray health() throws JSONException {
        JSONArray state = new JSONArray();
        for (Worker w : active.values()) {
            Uplink out = w.current;
            state.put(new JSONObject().put("channel",w.channel).put("live",w.sending())
                .put("bytes",out == null ? 0 : out.bytes).put("retries",w.retries));
        }
        return state;
    }

    private void poll() {
        if (!running) return;
        int delay = 60;
        try {
            Network network = localNetwork(config.getString("ip"));
            Control.Plan plan = Control.poll(network, config.getString("key"),health(),coolingUntil > SystemClock.elapsedRealtime());
            synchronized (this) {
                if (!running || !Vault.enabled(this)) return;
                if (protectCheckout()) {
                    scheduler.schedule(this::poll,30,TimeUnit.SECONDS);
                    return;
                }
                validUntil = SystemClock.elapsedRealtime() + 120000;
                Iterator<Worker> it = active.values().iterator();
                while (it.hasNext()) {
                    Worker w = it.next();
                    if (!network.equals(w.network) || !w.isAlive() || !Integer.valueOf(w.stream).equals(plan.channels.get(w.channel)) ||
                        plan.port != w.plan.port || !plan.host.equals(w.plan.host)) {
                        w.cancel(); it.remove();
                    }
                }
                for (Map.Entry<Integer,Integer> e : plan.channels.entrySet()) {
                    if (!active.containsKey(e.getKey())) {
                        Worker worker = new Worker(plan,network,e.getKey(),e.getValue());
                        active.put(e.getKey(),worker);
                        worker.start();
                    }
                }
            }
        } catch (NoEligibleNetwork unavailable) {
            synchronized (this) {
                clear();
                summary = "Aguardando Wi-Fi ou cabo da loja com internet e sem tarifa por uso";
            }
            delay = 20;
        } catch (Uplink.Denied denied) {
            synchronized (this) {
                clear();
                validUntil = 0;
                summary = "Acesso pausado. Confira a autorização no painel.";
            }
            delay = 60;
        } catch (Exception transientFailure) {
            if (activeEmpty()) summary = "Sem conexão com a MonitorIA. Tentando novamente…";
            delay = 20;
        }
        synchronized (this) {
            if (running) scheduler.schedule(this::poll,delay,TimeUnit.SECONDS);
        }
    }
    private synchronized boolean activeEmpty() { return active.isEmpty(); }

    private static final class NoEligibleNetwork extends IOException {}
    private static boolean eligible(NetworkCapabilities cap) {
        return cap != null && !cap.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
            && !cap.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
            && (cap.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
             || cap.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))
            && cap.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            && cap.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED);
    }

    /** Only an on-link address on Ethernet or Wi-Fi. Never use a mobile network or an arbitrary route. */
    private Network localNetwork(String ip) throws IOException {
        ConnectivityManager cm = getSystemService(ConnectivityManager.class);
        InetAddress addr = InetAddress.getByName(ip);
        Network match = null;
        for (Network network : cm.getAllNetworks()) {
            NetworkCapabilities cap = cm.getNetworkCapabilities(network);
            LinkProperties link = cm.getLinkProperties(network);
            if (link == null || !eligible(cap)) continue;
            for (RouteInfo route : link.getRoutes()) {
                if (!route.isDefaultRoute() && (route.getGateway() == null || route.getGateway().isAnyLocalAddress()) && route.matches(addr)) {
                    if (match != null && !network.equals(match)) throw new NoEligibleNetwork();
                    match = network;
                }
            }
        }
        if (match == null) throw new NoEligibleNetwork();
        return match;
    }

    private final class Worker extends Thread {
        final Control.Plan plan;
        final Network network;
        final int channel, stream;
        volatile boolean cancelled;
        volatile RtspSource source;
        volatile Uplink current;
        volatile int retries;
        volatile String stage = "Conectando";
        Worker(Control.Plan plan, Network network, int channel, int stream) {
            super("camera-" + channel);
            this.plan = plan; this.network = network; this.channel = channel; this.stream = stream;
        }
        boolean sending() {
            Uplink out = current;
            return out != null && out.bytes > 0 && System.nanoTime() - out.progress < 10000000000L;
        }
        void disconnect() {
            Uplink out = current;
            RtspSource in = source;
            if (out != null) out.close();
            if (in != null) in.close();
        }
        void cancel() { cancelled = true; interrupt(); disconnect(); }
        boolean allowed() { return running && !cancelled && SystemClock.elapsedRealtime() < validUntil; }

        @Override public void run() {
            int backoff = 2;
            while (allowed()) {
                long begin = SystemClock.elapsedRealtime();
                try {
                    login.acquire();
                    if (!allowed()) { login.release(); return; }
                    send();
                } catch (InterruptedException interrupted) { return; }
                catch (RtspSource.AuthException badPassword) {
                    return; // The inner handler already persisted the refusal before releasing the login lock.
                } catch (Uplink.Denied denied) {
                    stage = "Canal sem autorização";
                    backoff = 60;
                } catch (Exception unavailable) {
                    if (SystemClock.elapsedRealtime() - begin > 60000) backoff = 2;
                } finally {
                    disconnect(); current = null; source = null;
                }
                if (!allowed()) return;
                retries++;
                try { sleep(backoff * 1000L); }
                catch (InterruptedException exit) { return; }
                backoff = Math.min(backoff * 2,60);
            }
        }

        private void send() throws Exception {
            final boolean[] held = {true};
            try {
                stage = "Verifique a rede local do gravador";
                String ip = config.getString("ip");
                Network lan = localNetwork(ip);
                if (!lan.equals(network)) throw new NoEligibleNetwork();
                final Uplink up = new Uplink(lan.getSocketFactory().createSocket(), host -> {
                    for (InetAddress addr : lan.getAllByName(host))
                        if (addr instanceof java.net.Inet4Address) return addr;
                    throw new java.net.UnknownHostException();
                });
                current = up;
                if (!allowed()) return;
                stage = "Conectando à MonitorIA";
                up.connect(plan.host,plan.port,config.getString("key"),channel);
                stage = "Aguardando vídeo do gravador";
                source = new RtspSource(ip, config.getInt("port"), channel, stream,
                    config.getString("user"), config.getString("password"),lan.getSocketFactory());
                if (!allowed()) return;
                source.run(new RtspSource.Sink() {
                    @Override public void start(String sdp) throws IOException {
                        up.start(sdp);
                        held[0] = false;
                        login.release();
                    }
                    @Override public void packet(int i, byte[] data, int pos, int length) throws IOException {
                        if (!allowed()) throw new IOException();
                        up.packet(i,data,pos,length);
                    }
                });
            } catch (RtspSource.AuthException bad) {
                // Latch before another channel gets the semaphore. Never retry a rejected password.
                synchronized (Relay.this) {
                    if (allowed()) {
                        Vault.refuse(Relay.this);
                        block("Acesso recusado ou sem confirmação. Confira a rede e as credenciais antes de retomar.");
                    }
                }
                throw bad;
            } finally { if (held[0]) login.release(); }
        }
    }
}

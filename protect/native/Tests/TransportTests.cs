using System.Net;
using System.Text;
using MonitorIA.Protect.Core;

internal static class TransportTests
{
    public static async Task<int> RunAsync()
    {
        var count = 0;
        void Check(bool ok, string name) { count++; if (!ok) throw new InvalidOperationException("Failed: " + name); }
        const string endpoint = "https://monitoria.cam/api/protect/installation";
        var network = new AuthorizedNetwork(7, "192.168.1.33", 24, "192.168.1.1", "00-12-34-56-78-90");
        Check(network.Contains("192.168.1.8") && !network.Contains("192.168.2.8") &&
            !network.Contains("192.168.1.33") && !network.Contains("192.168.1.255"), "scope");
        var adapter = new FakeLan();
        var probe = new DirectedPresence(adapter);
        var reading = await probe.ObserveAsync(network, ["192.168.1.8"], default);
        Check(reading.Healthy && reading.Observed.Count == 1, "directed reading");
        adapter.Probed = false;
        adapter.DropAfterProbe = true;
        reading = await probe.ObserveAsync(network, ["192.168.1.8"], default);
        Check(!reading.Healthy && reading.Observed.Count == 0, "router loss discards evidence");
        adapter.DropAfterProbe = false; adapter.Probed = false;
        adapter.Ambiguous = true;
        reading = await probe.ObserveAsync(network, ["192.168.1.8", "192.168.1.9"], default);
        Check(reading.Healthy && reading.Observed.Count == 0, "ambiguous MAC");
        var rejected = false;
        try { await probe.ObserveAsync(network, ["192.168.2.8"], default); }
        catch (InvalidDataException) { rejected = true; }
        Check(rejected, "outside scope rejected");
        Check(CommercialClient.IsOfficialEndpoint(endpoint) &&
            !CommercialClient.IsOfficialEndpoint(endpoint + "/") &&
            !CommercialClient.IsOfficialEndpoint("https://monitoria.cam.evil.example/api/protect/installation"), "official endpoint allowlist");

        var id = Guid.NewGuid();
        var token = "mtp_" + new string('a', 43);
        var code = "MTP-" + new string('b', 22);
        var handler = new FakeHttp(id, token);
        using var client = new CommercialClient(endpoint, handler);
        var pair = await client.PairAsync(code, null, default);
        Check(pair.InstallationId == id && pair.Token == token && !pair.ToString().Contains(token), "pair reply and redaction");
        using var config = await client.ConfigAsync(token, default);
        Check(handler.Auth == "Bearer " + token && handler.Route == "/api/protect/installation/config", "config authorization");
        handler.Redirect = true;
        rejected = false;
        try { using var ignored = await client.ConfigAsync(token, default); }
        catch (CommercialHttpException ex) { rejected = ex.Status == HttpStatusCode.Redirect && !ex.Message.Contains(token); }
        Check(rejected, "redirect rejected");
        return count;
    }
    private sealed class FakeLan : ILanAdapter
    {
        public bool DropAfterProbe, Probed, Ambiguous;
        public bool Matches(AuthorizedNetwork network) => true;
        public Task<IReadOnlyList<LanObservation>> ResolveAsync(AuthorizedNetwork network, string[] addresses, CancellationToken cancellation)
        {
            IReadOnlyList<LanObservation> result;
            if (addresses.SequenceEqual(new[] { network.Gateway }))
                result = DropAfterProbe && Probed ? [] : [new(network.Gateway, network.GatewayMac)];
            else
            {
                Probed = true;
                result = addresses.Select(ip => new LanObservation(ip, "00-01-02-03-04-05")).ToArray();
                if (!Ambiguous) result = result.Take(1).ToArray();
            }
            return Task.FromResult(result);
        }
    }
    private sealed class FakeHttp(Guid id, string token) : HttpMessageHandler
    {
        public bool Redirect;
        public string? Auth, Route;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Auth = request.Headers.Authorization?.ToString();
            var route = request.RequestUri!.AbsolutePath;
            Route = route;
            var response = new HttpResponseMessage(Redirect ? HttpStatusCode.Redirect : HttpStatusCode.OK);
            response.Content = new StringContent(route.EndsWith("/pair")
                ? System.Text.Json.JsonSerializer.Serialize(new { installation_id = id, token }) : "{}", Encoding.UTF8, "application/json");
            return Task.FromResult(response);
        }
    }
}

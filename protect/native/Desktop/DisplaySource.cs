using System.Diagnostics;
using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using MonitorIA.Protect.Core;

namespace MonitorIA.Protect.Desktop;
internal sealed record DisplayDevice(Guid Id, string Name, string Operator, string State, long? LastDetection, string? Photo);
internal sealed record DisplayEvent(long At, Guid? Device, string Kind);
internal sealed record DisplayData(string Summary, IReadOnlyList<DisplayDevice> Devices, IReadOnlyList<DisplayEvent> Events, string Network = "unknown", long? LastSuccessfulSync = null, bool Revoked = false);

internal sealed class DisplaySource(bool preview)
{
    private readonly string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MonitorIAProtect");
    public DisplayData Read()
    {
        if (preview) return Sample();
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        // Show an adopted inventory only, never open/decrypt a credential in UI.
        // Binding identity is checked against the adoption marker before showing live state.
        var marker = JsonSerializer.Deserialize<MigrationMarker>(File.ReadAllText(Path.Combine(root, "native-adoption.json")))
            ?? throw new InvalidDataException("invalid_adoption");
        if (marker.Version != 1 || !CommercialClient.IsOfficialEndpoint(marker.Api)) throw new InvalidDataException("invalid_adoption");
        using var binding = JsonDocument.Parse(File.ReadAllText(Path.Combine(root, "commercial-pairing.json")));
        using var pin = JsonDocument.Parse(File.ReadAllText(Path.Combine(root, "commercial-site.json")));
        var node = binding.RootElement;
        var encrypted = node.GetProperty("encrypted").GetString() ?? throw new InvalidDataException("invalid_binding");
        var digest = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(encrypted)));
        if (node.GetProperty("installationId").GetGuid() != marker.Installation ||
            node.GetProperty("api").GetString() != marker.Api || pin.RootElement.GetGuid() != marker.Site ||
            digest != marker.Fingerprint) throw new InvalidDataException("binding_changed");
        WorkerViewSnapshot? snapshot = null;
        try { snapshot = WorkerViewPolicy.Parse(File.ReadAllText(Path.Combine(root, "native-status.json"))); }
        catch (IOException) { }
        catch (JsonException) { }
        catch (Exception ex) when (ex is InvalidDataException) { }
        var verified = snapshot is not null && ProcessMatches(snapshot);
        var active = WorkerViewPolicy.Monitoring(snapshot, marker.Installation, marker.Site, now, verified);
        var fresh = WorkerViewPolicy.Fresh(snapshot, marker.Installation, marker.Site, now, verified);
        var positions = active ? snapshot!.Devices.ToDictionary(x => x.Device) : new Dictionary<Guid, SyncObservation>();
        var inventory = new InventoryStore(root).Read().Copy()["devices"]!.AsArray();
        var devices = inventory.Select(n =>
        {
            var d = (JsonObject)n!;
            var id = InventoryDocument.DeviceId(d);
            positions.TryGetValue(id, out var reading);
            var paused = (d["pausedUntil"]?.GetValue<long>() ?? 0) > now;
            return new DisplayDevice(id, InventoryDocument.StringField(d, "name"),
                d["operator"]?.GetValue<string>() ?? "", paused ? "paused" : reading?.Status ?? "unknown",
                reading?.LastDetection, SafePhoto(id, d["photo"]?.GetValue<string>()));
        }).ToArray();
        var revoked = snapshot is { Access: "pairing_required" } && snapshot.Installation == marker.Installation && snapshot.Site == marker.Site;
        var text = revoked ? "Vínculo revogado. Abra a Central Protect para recuperar a configuração." : active ? snapshot!.Network switch {
            "confirmed" => "Proteção ativa · Rede confirmada",
            "interrupted" => "Proteção ativa · Rede interrompida",
            _ => "Proteção ativa · Verificando rede"
        } : fresh && snapshot!.Access == "setup" ? "Aguardando ativação da assinatura"
            : fresh && snapshot!.Access == "pairing_required" ? "Vincule este computador à sua conta"
            : fresh ? "O computador perdeu comunicação com a Central Protect"
            : MonitorOwnership.Probe(root, MonitorOwnership.SupervisorLock) == MonitorOwnership.LockState.Held
                ? "A proteção está sendo iniciada ou está tentando reconectar"
                : "Proteção parada";
        var native = new NativeHistory(root, marker.Installation, marker.Site).Read()
            .Select(e => new DisplayEvent(e.At, e.Device, e.Kind));
        return new(text, devices, ReadHistory().Concat(native).OrderByDescending(e=>e.At).Take(500).ToArray(),
            fresh ? snapshot!.Network : "unknown", snapshot?.Installation == marker.Installation && snapshot.Site == marker.Site &&
                snapshot.LastSuccessfulSync is long last && last > 0 && last <= now ? last : null, revoked);
    }

    private bool ProcessMatches(WorkerViewSnapshot s)
    {
        try
        {
            using var process = Process.GetProcessById(s.ProcessId);
            using var own = Process.GetCurrentProcess();
            var expected = MonitorIA.Protect.Windows.WorkerLocation.FromDesktop(AppContext.BaseDirectory);
            var actual = process.MainModule?.FileName;
            return !process.HasExited && process.SessionId == own.SessionId &&
                actual is not null && string.Equals(Path.GetFullPath(actual), expected, StringComparison.OrdinalIgnoreCase) &&
                process.StartTime.ToUniversalTime().Ticks == s.ProcessStartedTicks;
        }
        catch (Exception) { return false; }
    }
    private string? SafePhoto(Guid id, string? stored)
    {
        if (string.IsNullOrWhiteSpace(stored)) return null;
        var expected = Path.Combine(root, "photo-" + id.ToString("D") + ".png");
        return string.Equals(Path.GetFullPath(stored), expected, StringComparison.OrdinalIgnoreCase) &&
            File.Exists(expected) && (File.GetAttributes(expected) & FileAttributes.ReparsePoint) == 0 &&
            new FileInfo(expected).Length <= 4 * 1024 * 1024 ? expected : null;
    }
    private IReadOnlyList<DisplayEvent> ReadHistory()
    {
        var result = new List<DisplayEvent>();
        foreach (var name in new[] { "events.jsonl", "actions.jsonl", "tests.jsonl" })
        {
            var path = Path.Combine(root, name);
            try
            {
                using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                var offset = Math.Max(0, stream.Length - 256 * 1024);
                stream.Position = offset;
                using var reader = new StreamReader(stream);
                if (offset > 0) reader.ReadLine();
                while (reader.ReadLine() is string line)
                {
                    try
                    {
                        using var j = JsonDocument.Parse(line);
                        var e = j.RootElement;
                        var at = e.GetProperty("at").GetInt64();
                        var kind = e.GetProperty("kind").GetString();
                        Guid? device = e.TryGetProperty("device", out var d) && d.ValueKind == JsonValueKind.String && d.TryGetGuid(out var id) ? id : null;
                        if (at > 0 && at <= SyncProtocol.MaxEpoch && kind is not null && Labels.Events.ContainsKey(kind))
                            result.Add(new(at, device, kind));
                    }
                    catch (Exception ex) when (ex is JsonException or InvalidOperationException or KeyNotFoundException or FormatException) { }
                }
            }
            catch (IOException) { }
        }
        return result.OrderByDescending(x => x.At).Take(500).ToArray();
    }
    private static DisplayData Sample()
    {
        var a = Guid.Parse("11111111-1111-4111-8111-111111111111");
        var b = Guid.Parse("22222222-2222-4222-8222-222222222222");
        var c = Guid.Parse("33333333-3333-4333-8333-333333333333");
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        return new("Prévia visual · Dados fictícios", [
            new(a, "Infinite Pay", "InfinitePay", "connected", now-3, null),
            new(b, "Mercado Pago", "Mercado Pago", "checking", now-35, null),
            new(c, "Impressora do balcão", "", "paused", null, null)
        ], [new(now-60, a, "returned"),new(now-180,b,"absent"),new(now-300,null,"resumed")]);
    }
}
internal static class Labels
{
    public static readonly Dictionary<string,string> States = new() {
        ["unknown"]="Monitoramento indisponível", ["paused"]="Pausado", ["connected"]="Conectado",
        ["checking"]="Verificando ausência", ["absent"]="Ausente"
    };
    public static readonly Dictionary<string,string> Events = new() {
        ["checking"]="Verificando ausência", ["absent"]="Ausência confirmada", ["returned"]="Conexão restabelecida",
        ["presence_reconfirmed"]="Presença confirmada", ["interrupted"]="Rede interrompida", ["resumed"]="Rede restabelecida",
        ["monitor_gap"]="Intervalo sem atualização", ["monitor_started"]="Monitoramento iniciado",
        ["paused"]="Proteção pausada", ["reactivated"]="Proteção reativada", ["removed"]="Aparelho removido",
        ["test"]="Teste de aviso solicitado", ["push_accepted"]="Aviso aceito pelo serviço", ["push_failed"]="Falha no envio do aviso",
        ["push_backend_accepted"]="Aviso aceito pelo serviço", ["address_updated"]="Conexão encontrada após mudança de endereço",
        ["pairing_failed"]="Falha na conexão dos avisos", ["internal_error"]="Falha interna de verificação"
    };
    public static string Stamp(long? epoch)
    {
        if (epoch is null or <=0 || epoch > SyncProtocol.MaxEpoch) return "—";
        var zone = TimeZoneInfo.FindSystemTimeZoneById("E. South America Standard Time");
        return TimeZoneInfo.ConvertTime(DateTimeOffset.FromUnixTimeSeconds(epoch.Value), zone).ToString("dd/MM/yyyy HH:mm:ss", CultureInfo.GetCultureInfo("pt-BR"));
    }
}

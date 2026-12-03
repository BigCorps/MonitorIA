using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace MonitorIA.Protect.Core;

/// <summary>Legacy on-disk binding. Contains encrypted data only. Never log
/// the encrypted field or plaintext credential.</summary>
public sealed class LocalBinding
{
    public Guid InstallationId { get; }
    public Guid SiteId { get; }
    public string Api { get; }
    public string Encrypted { get; }
    public string Fingerprint { get; }
    private LocalBinding(Guid id, Guid site, string api, string encrypted)
    {
        InstallationId = id; SiteId = site; Api = api; Encrypted = encrypted;
        Fingerprint = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(encrypted)));
    }
    public static LocalBinding Read(MonitorOwnership owner, string? expectedApi = null)
    {
        owner.EnsureHeld();
        return ReadRoot(owner.Root, expectedApi);
    }
    // Caller holds the inventory mutation gate and must verify the adoption marker.
    public static LocalBinding ReadRoot(string root, string? expectedApi = null)
    {
        if (expectedApi is not null && !CommercialClient.IsOfficialEndpoint(expectedApi)) throw new InvalidDataException("invalid_api");
        using var binding = JsonDocument.Parse(File.ReadAllText(Path.Combine(root, "commercial-pairing.json")));
        using var pin = JsonDocument.Parse(File.ReadAllText(Path.Combine(root, "commercial-site.json")));
        var node = binding.RootElement;
        if (node.ValueKind != JsonValueKind.Object ||
            !node.TryGetProperty("api", out var api) || api.ValueKind != JsonValueKind.String ||
            api.GetString() is not string configuredApi || !CommercialClient.IsOfficialEndpoint(configuredApi) ||
            (expectedApi is not null && configuredApi != expectedApi) ||
            !node.TryGetProperty("installationId", out var id) || id.ValueKind != JsonValueKind.String ||
            !Guid.TryParseExact(id.GetString(), "D", out var installation) || installation == Guid.Empty ||
            pin.RootElement.ValueKind != JsonValueKind.String ||
            !Guid.TryParseExact(pin.RootElement.GetString(), "D", out var site) || site == Guid.Empty ||
            !node.TryGetProperty("encrypted", out var secret) || secret.ValueKind != JsonValueKind.String ||
            secret.GetString() is not string encrypted || encrypted.Length is < 2 or > 131072 ||
            encrypted.Length % 2 != 0 || encrypted.Any(c => !Uri.IsHexDigit(c)))
            throw new InvalidDataException("invalid_local_binding");
        return new(installation, site, configuredApi, encrypted);
    }
    public bool SameAs(LocalBinding other) => InstallationId == other.InstallationId &&
        SiteId == other.SiteId && Api == other.Api && Fingerprint == other.Fingerprint;
    public override string ToString() => "LocalBinding (credential redacted)";
}

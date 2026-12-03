using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using System.Text.RegularExpressions;

[assembly: System.Runtime.CompilerServices.InternalsVisibleTo("MonitorIA.Protect.Core.Tests")]
namespace MonitorIA.Protect.Core;

public sealed class PairResult(Guid installationId, string token)
{
    public Guid InstallationId { get; } = installationId;
    public string Token { get; } = token;
    public override string ToString() => "PairResult (credential redacted)";
}
public sealed class CommercialHttpException(HttpStatusCode status) : IOException("protect_http_" + (int)status)
{
    public HttpStatusCode Status { get; } = status;
}

/// <summary>Bound to the official API; no redirects, no raw server body in errors,
/// no cookies, no implicit retry of one-time pairing. Caller owns durable binding,
/// request-start clock, reply reconciliation and revocation handling.</summary>
public sealed class CommercialClient : IDisposable
{
    private readonly HttpClient client;
    private readonly string endpoint;
    public string Endpoint => endpoint;
    public CommercialClient(string endpoint) : this(endpoint, new HttpClientHandler
    {
        AllowAutoRedirect = false, UseCookies = false, AutomaticDecompression = DecompressionMethods.None
    }) { }
    internal CommercialClient(string endpoint, HttpMessageHandler handler)
    {
        if (!IsOfficialEndpoint(endpoint)) throw new InvalidDataException("invalid_commercial_endpoint");
        this.endpoint = endpoint;
        client = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(10) };
    }
    public static bool IsOfficialEndpoint(string value) =>
        value is "https://monitoria.cam/api/protect/installation" or "https://vip.monitoria.cam/api/protect/installation";
    public static void ValidateToken(string token)
    {
        if (!Regex.IsMatch(token, @"\Amtp_[A-Za-z0-9_-]{43}\z")) throw new InvalidDataException("invalid_installation_credential");
    }
    public async Task<PairResult> PairAsync(string code, Guid? expectedSite, CancellationToken cancellation)
    {
        if (!Regex.IsMatch(code, @"\AMTP-[A-Za-z0-9_-]{22}\z") || expectedSite == Guid.Empty)
            throw new InvalidDataException("invalid_pairing_code");
        var payload = new Dictionary<string, string> { ["code"] = code };
        if (expectedSite is Guid site) payload["expected_site"] = site.ToString("D");
        using var result = await SendAsync("pair", HttpMethod.Post, null, JsonSerializer.SerializeToUtf8Bytes(payload), 128, cancellation).ConfigureAwait(false);
        var id = result.RootElement.GetProperty("installation_id").GetGuid();
        var token = result.RootElement.GetProperty("token").GetString() ?? throw new InvalidDataException("invalid_pairing_reply");
        ValidateToken(token);
        if (id == Guid.Empty) throw new InvalidDataException("invalid_pairing_reply");
        return new(id, token);
    }
    public Task<JsonDocument> ConfigAsync(string token, CancellationToken cancellation) =>
        SendAsync("config", HttpMethod.Get, token, null, 0, cancellation);
    public Task<JsonDocument> SyncAsync(string token, SyncBody body, CancellationToken cancellation) =>
        SendAsync("sync", HttpMethod.Post, token, SyncProtocol.Encode(body), SyncProtocol.MaxBodyBytes, cancellation);

    public Task<JsonDocument> StartDemoAsync(string token, Guid device, Guid requestId, CancellationToken cancellation)
    {
        if (device == Guid.Empty || requestId == Guid.Empty) throw new InvalidDataException("invalid_demo_request");
        return SendAsync("demo", HttpMethod.Post, token,
            JsonSerializer.SerializeToUtf8Bytes(new { action = "start", device, request_id = requestId }), 256, cancellation);
    }
    public Task<JsonDocument> FinishDemoAsync(string token, Guid sessionId, bool completed, CancellationToken cancellation)
    {
        if (sessionId == Guid.Empty) throw new InvalidDataException("invalid_demo_session");
        return SendAsync("demo", HttpMethod.Post, token,
            JsonSerializer.SerializeToUtf8Bytes(new { action = "finish", session_id = sessionId, completed }), 256, cancellation);
    }

    private async Task<JsonDocument> SendAsync(string route, HttpMethod method, string? token, byte[]? body, int maxRequest, CancellationToken cancellation)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(TimeSpan.FromSeconds(10));
        using var request = new HttpRequestMessage(method, endpoint + "/" + route);
        if (token is not null)
        {
            ValidateToken(token);
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        }
        if (body is not null)
        {
            if (body.Length == 0 || body.Length > maxRequest) throw new InvalidDataException("invalid_request_size");
            request.Content = new ByteArrayContent(body);
            request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
            request.Content.Headers.ContentLength = body.Length;
        }
        using var reply = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, deadline.Token).ConfigureAwait(false);
        if (reply.StatusCode != HttpStatusCode.OK) throw new CommercialHttpException(reply.StatusCode);
        const int maxResponse = 1024 * 1024;
        if (reply.Content.Headers.ContentLength > maxResponse) throw new InvalidDataException("response_too_large");
        using var stream = await reply.Content.ReadAsStreamAsync(deadline.Token).ConfigureAwait(false);
        using var buffer = new MemoryStream();
        var chunk = new byte[8192];
        while (true)
        {
            var length = await stream.ReadAsync(chunk.AsMemory(), deadline.Token).ConfigureAwait(false);
            if (length == 0) break;
            if (buffer.Length + length > maxResponse) throw new InvalidDataException("response_too_large");
            buffer.Write(chunk, 0, length);
        }
        var json = JsonDocument.Parse(buffer.ToArray());
        if (json.RootElement.ValueKind == JsonValueKind.Object) return json;
        json.Dispose();
        throw new InvalidDataException("invalid_commercial_reply");
    }

    public void Dispose() => client.Dispose();
}

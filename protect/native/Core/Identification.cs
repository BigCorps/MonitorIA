using System.Globalization;

namespace MonitorIA.Protect.Core;

public sealed record Candidate(string Id, string Address);

/// <summary>Pure identification rules; observations must be obtained from the
/// previously authorized network. Does not perform any scan or persist devices.</summary>
public static class Identification
{
    private static Dictionary<string, string> Map(IReadOnlyDictionary<string, string> input)
    {
        var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var item in input)
        {
            if (!ValidMac(item.Key) || !result.TryAdd(item.Key, item.Value))
                throw new ArgumentException("Invalid or ambiguous observation identifier.");
        }
        return result;
    }

    private static bool ValidMac(string mac) =>
        mac.Length == 17 && mac.Split('-') is { Length: 6 } parts &&
        parts.All(p => p.Length == 2 && byte.TryParse(p, NumberStyles.AllowHexSpecifier,
            CultureInfo.InvariantCulture, out _));

    private static int AddressBits(string mac) =>
        byte.Parse(mac.AsSpan(0, 2), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture) & 3;

    public static string? FindMatch(IReadOnlyDictionary<string, string> before,
        IReadOnlyDictionary<string, string> disconnected, IReadOnlyDictionary<string, string> after,
        IReadOnlyDictionary<string, string> restarted, bool allowStablePrivate = false)
    {
        var baseline = Map(before);
        var missing = Map(disconnected);
        var returned = Map(after);
        var confirmed = Map(restarted);
        var candidates = baseline.Keys.Where(id => !missing.ContainsKey(id)).ToArray();
        if (candidates.Length != 1) return null;
        var id = candidates[0];
        var bits = AddressBits(id);
        return returned.ContainsKey(id) && confirmed.ContainsKey(id) &&
            (bits == 0 || (allowStablePrivate && bits == 2)) ? id : null;
    }

    public static IReadOnlyList<Candidate> FindBatchCandidates(IReadOnlyDictionary<string, string> before,
        IReadOnlyDictionary<string, string> disconnected, IReadOnlyDictionary<string, string> returned,
        IReadOnlyDictionary<string, string> confirmed, IEnumerable<string> registered)
    {
        var baseline = Map(before);
        var missing = Map(disconnected);
        var after = Map(returned);
        var checkedAgain = Map(confirmed);
        var known = new HashSet<string>(registered, StringComparer.OrdinalIgnoreCase);
        return baseline.Keys.OrderBy(id => id, StringComparer.OrdinalIgnoreCase)
            .Where(id => !known.Contains(id) && !missing.ContainsKey(id) &&
                after.ContainsKey(id) && checkedAgain.ContainsKey(id) && AddressBits(id) == 0)
            .Select(id => new Candidate(id, checkedAgain[id])).ToArray();
    }
}

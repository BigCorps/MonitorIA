using System.Text.Json;
using MonitorIA.Protect.Core;

if (args.Length != 1) throw new ArgumentException("Provide the presence fixture path.");
var json = new JsonSerializerOptions { PropertyNameCaseInsensitive = true, PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
var cases = JsonSerializer.Deserialize<Scenario[]>(File.ReadAllText(args[0]), json)
    ?? throw new InvalidDataException("Missing fixture cases.");
var snapshots = new List<object>();
foreach (var scenario in cases)
{
    var state = new PresenceState(scenario.Alerted);
    for (var i = 0; i < scenario.Steps.Length; i++)
    {
        var step = scenario.Steps[i];
        var actual = state.Observe(step.Healthy, step.Seen, step.Now, step.AbsentAfter, step.AllowAbsent);
        Check(actual == step.Expected, scenario.Name + ":" + i + " transition");
        snapshots.Add(new { scenario = scenario.Name, index = i, transition = actual,
            state.Status, state.MissingSince, state.Hits, state.Misses, state.Alerted, state.Reason });
    }
}

// Direct ports of the identification assertions in Test-State and Test-Inventory.
var a = "00-01-02-03-04-05";
var b = "00-01-02-03-04-06";
var c = "00-01-02-03-04-07";
var privateMac = "02-01-02-03-04-09";
var empty = new Dictionary<string, string>();
var one = new Dictionary<string, string> { [a] = "before" };
var two = new Dictionary<string, string> { [a] = "after", [b] = "unrelated" };
Check(Identification.FindMatch(one, empty, two, two) == a, "unique return");
Check(Identification.FindMatch(two, empty, two, two) is null, "ambiguous return");
Check(Identification.FindMatch(two, empty, one, one) is null, "multiple disappearances");
Check(Identification.FindMatch(one, one, one, one) is null, "never disappeared");
Check(Identification.FindMatch(one, empty, one, empty) is null, "identifier changed");
var priv = new Dictionary<string, string> { [privateMac] = "before" };
Check(Identification.FindMatch(priv, empty, priv, priv) is null, "private address denied by default");
Check(Identification.FindMatch(priv, empty, priv, priv, true) == privateMac, "stable private address");
Check(Identification.FindMatch(priv, empty, priv, empty, true) is null, "private address not confirmed");
var batch = new Dictionary<string, string> { [a] = "1", [b] = "2", [c] = "3", [privateMac] = "4" };
var returned = new Dictionary<string, string>(batch) { [b] = "new-ip" };
var found = Identification.FindBatchCandidates(batch, empty, returned, returned, new[] { a });
Check(found.Count == 2 && found[0] == new Candidate(b, "new-ip") && found[1].Id == c, "batch excludes registered/private and updates IP");
var incomplete = new Dictionary<string, string>(returned);
incomplete.Remove(c);
Check(Identification.FindBatchCandidates(batch, empty, returned, incomplete, new[] { a }).Count == 1, "second fresh reply required");
Check(Identification.FindBatchCandidates(batch, batch, returned, returned, Array.Empty<string>()).Count == 0, "never disappeared batch");
var left = new PresenceState();
var right = new PresenceState();
left.Observe(true, false, 0); left.Observe(true, false, 15);
right.Observe(true, true, 0); right.Observe(true, true, 5);
Check(left.Observe(true, false, 60) == "absent" && right.Status == "connected", "independent device states");

var inventoryChecks = InventoryLeaseTests.Run();
Console.Error.WriteLine($"PASS: {inventoryChecks} inventory and lease assertions.");
Console.Error.WriteLine($"PASS: {SyncTests.Run()} sync and journal assertions.");
Console.Error.WriteLine($"PASS: {await TransportTests.RunAsync()} LAN and transport assertions.");
Console.Error.WriteLine($"PASS: {await SessionTests.RunAsync()} commercial session assertions.");
Console.Error.WriteLine($"PASS: {await RediscoveryTests.RunAsync()} rediscovery assertions.");
Console.Error.WriteLine($"PASS: {CheckpointTests.Run()} checkpoint assertions.");
Console.Error.WriteLine($"PASS: {await EngineTests.RunAsync()} integrated monitor assertions.");
Console.Error.WriteLine($"PASS: {MigrationTests.Run()} ownership and migration assertions.");
Console.Error.WriteLine($"PASS: {ViewTests.Run()} display freshness assertions.");
Console.Error.WriteLine($"PASS: {await FirstPairingTests.RunAsync()} first-pair assertions.");
Console.Error.WriteLine($"PASS: {EnrollmentManagementTests.Run()} enrollment and management assertions.");
Console.Error.WriteLine($"PASS: {await NativeHistoryTests.RunAsync()} history and mutation gate assertions.");
Console.Error.WriteLine($"PASS: {DiagnosticTests.Run()} diagnostic privacy assertions.");
Console.Error.WriteLine($"PASS: {await DemoTests.RunAsync()} demo protocol and evidence assertions.");
Console.Error.WriteLine($"PASS: {await ResetTests.RunAsync()} revoked configuration reset assertions.");
Console.Error.WriteLine($"PASS: {await DemoLifecycleTests.RunAsync()} demo lifecycle assertions.");
Console.Error.WriteLine($"PASS: {RecoveryTests.Run()} recovery and maintenance assertions.");
Console.Error.WriteLine($"PASS: {WatchdogTests.Run()} watchdog assertions.");
Console.Error.WriteLine($"PASS: {StartupTests.Run()} startup consent assertions.");
Console.Error.WriteLine($"PASS: {await ExistingAdoptionTests.RunAsync()} existing binding adoption assertions.");
Console.WriteLine(JsonSerializer.Serialize(snapshots, json));
static void Check(bool value, string name)
{
    if (!value) throw new InvalidOperationException("Failed: " + name);
}

sealed record Scenario(string Name, bool Alerted, Step[] Steps);
sealed record Step(long Now, bool Healthy, bool Seen, string? Expected, bool AllowAbsent, int AbsentAfter);

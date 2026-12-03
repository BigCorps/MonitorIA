using MonitorIA.Protect.Windows;

if (args.Length != 2) throw new ArgumentException("Provide synthetic fixture paths only.");
// Never use a real installation token. The fixture is fixed and synthetic.
var expected = "mtp_" + new string('x', 43);
var legacy = File.ReadAllText(args[0]).Trim();
if (WindowsCredentialCodec.Unprotect(legacy) != expected)
    throw new InvalidDataException("legacy_dpapi_fixture_mismatch");
var encrypted = WindowsCredentialCodec.Protect(expected);
if (encrypted == expected || WindowsCredentialCodec.Unprotect(encrypted) != expected)
    throw new InvalidDataException("native_dpapi_roundtrip_failed");
File.WriteAllText(args[1], encrypted);
Console.WriteLine("PASS: synthetic DPAPI legacy read and native roundtrip.");

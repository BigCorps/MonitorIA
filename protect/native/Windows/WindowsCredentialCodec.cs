#nullable enable
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using MonitorIA.Protect.Core;

namespace MonitorIA.Protect.Windows;

/// <summary>DPAPI CurrentUser format used by Windows PowerShell ConvertFrom-SecureString:
/// UTF-16LE plaintext, protected bytes represented as hex. No machine-wide scope,
/// no plaintext persistence. Compatibility must be proven with actual legacy fixtures.</summary>
public static class WindowsCredentialCodec
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Blob { public int Size; public IntPtr Data; }
    [DllImport("crypt32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CryptProtectData(ref Blob input, IntPtr description, IntPtr entropy,
        IntPtr reserved, IntPtr prompt, uint flags, out Blob output);
    [DllImport("crypt32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CryptUnprotectData(ref Blob input, IntPtr description, IntPtr entropy,
        IntPtr reserved, IntPtr prompt, uint flags, out Blob output);
    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr data);

    private static byte[] Transform(byte[] bytes, bool protect)
    {
        if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException();
        var pin = GCHandle.Alloc(bytes, GCHandleType.Pinned);
        var output = new Blob();
        try
        {
            var input = new Blob { Size = bytes.Length, Data = pin.AddrOfPinnedObject() };
            // CRYPTPROTECT_UI_FORBIDDEN; never use CRYPTPROTECT_LOCAL_MACHINE.
            var ok = protect
                ? CryptProtectData(ref input, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 1, out output)
                : CryptUnprotectData(ref input, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 1, out output);
            if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error(), "credential_protection_failed");
            if (output.Size <= 0 || output.Size > 65536 || output.Data == IntPtr.Zero)
                throw new InvalidDataException("invalid_protected_credential");
            var result = new byte[output.Size];
            Marshal.Copy(output.Data, result, 0, result.Length);
            return result;
        }
        finally
        {
            if (output.Data != IntPtr.Zero)
            {
                if (!protect && output.Size > 0 && output.Size <= 65536)
                    Marshal.Copy(new byte[output.Size], 0, output.Data, output.Size);
                _ = LocalFree(output.Data);
            }
            pin.Free();
        }
    }
    public static string Protect(string token)
    {
        CommercialClient.ValidateToken(token);
        var clear = Encoding.Unicode.GetBytes(token);
        try { return Convert.ToHexString(Transform(clear, true)).ToLowerInvariant(); }
        finally { CryptographicOperations.ZeroMemory(clear); }
    }
    public static string Unprotect(string encrypted)
    {
        if (encrypted.Length is < 2 or > 131072 || encrypted.Length % 2 != 0)
            throw new InvalidDataException("invalid_protected_credential");
        var clear = Transform(Convert.FromHexString(encrypted), false);
        try
        {
            var token = Encoding.Unicode.GetString(clear);
            CommercialClient.ValidateToken(token);
            return token;
        }
        finally { CryptographicOperations.ZeroMemory(clear); }
    }
}

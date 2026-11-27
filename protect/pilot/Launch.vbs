Option Explicit
Dim shell, fs, root, exe, target, args, mode, flags
Set shell = CreateObject("WScript.Shell")
Set fs = CreateObject("Scripting.FileSystemObject")
root = fs.GetParentFolderName(WScript.ScriptFullName)
exe = shell.ExpandEnvironmentStrings("%SystemRoot%") & "\System32\WindowsPowerShell\v1.0\powershell.exe"
If WScript.Arguments.Count = 0 Then WScript.Quit 2
mode = WScript.Arguments(0)
flags = " -NoProfile -STA -ExecutionPolicy RemoteSigned"
args = ""
Select Case mode
    Case "Open"
        target = "Open-Pilot.ps1"
    Case "Monitor"
        target = "Protect.ps1"
        flags = flags & " -NonInteractive"
        args = " -Mode Monitor"
    Case "Remove"
        target = "Install-Task.ps1"
        args = " -Remove"
    Case "PrepareUpgrade", "ResumeUpgrade"
        target = "Upgrade-Task.ps1"
        args = " -Marker " & Quote(root & "\resume-protect")
        If mode = "PrepareUpgrade" And WScript.Arguments.Count = 2 Then
            args = args & " -TaskName " & Quote(WScript.Arguments(1))
        End If
        If mode = "ResumeUpgrade" Then
            If WScript.Arguments.Count <> 2 Then WScript.Quit 2
            args = args & " -Resume -InstallPath " & Quote(WScript.Arguments(1))
        End If
    Case Else
        WScript.Quit 2
End Select
WScript.Quit shell.Run(Quote(exe) & flags & " -File " & Quote(root & "\" & target) & args, 0, True)

Function Quote(value)
    Quote = Chr(34) & value & Chr(34)
End Function

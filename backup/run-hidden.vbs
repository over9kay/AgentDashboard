Option Explicit
Dim host, files, home, launcher, worker, failure, success, result, kind, warn
Set files = CreateObject("Scripting.FileSystemObject")
home = files.GetParentFolderName(WScript.ScriptFullName)
failure = files.BuildPath(home, "automatic-failure.json")
success = files.BuildPath(home, "automatic-success.json")
launcher = "C:\Program Files\nodejs\node.exe"
worker = files.BuildPath(home, "nexus-backup.mjs")

' A missing runtime or an early error may leave the normal status.json untouched.
' Only the scheduled launcher updates these markers. Manual jobs run separately.
On Error Resume Next
Set host = CreateObject("WScript.Shell")
kind = "launch"
result = 1
If files.FileExists(launcher) And files.FileExists(worker) Then
  Err.Clear
  result = host.Run(Quote(launcher) & " " & Quote(worker) & " run", 0, True)
  If Err.Number = 0 Then
    kind = "run"
  Else
    result = 1
    Err.Clear
  End If
End If
If result = 0 Then
  WriteMarker success, "{}"
  If files.FileExists(failure) Then files.DeleteFile failure
Else
  ' The scheduler retries after five minutes. Do not repeat a warning on each retry.
  warn = True
  If files.FileExists(failure) Then
    warn = DateDiff("s", files.GetFile(failure).DateLastModified, Now) >= 900
  End If
  WriteMarker failure, "{""kind"":""" & kind & """,""code"":" & CStr(result) & "}"
  If warn Then ShowWarning
End If
' Preserve the backup result so Windows can retry even if notifications are disabled.
WScript.Quit result

Function Quote(value)
  Quote = Chr(34) & value & Chr(34)
End Function

Sub WriteMarker(file, value)
  Dim stream
  Set stream = files.CreateTextFile(file, True, False)
  stream.Write value
  stream.Close
End Sub

Sub ShowWarning()
  Dim powershell, message
  powershell = host.ExpandEnvironmentStrings("%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe")
  ' Keep the icon alive briefly in its own hidden process. No backup data enters the command.
  message = "Add-Type -AssemblyName System.Windows.Forms,System.Drawing; " & _
    "$icon=New-Object System.Windows.Forms.NotifyIcon; try { " & _
    "$icon.Icon=[System.Drawing.SystemIcons]::Warning; $icon.Text='Nexus'; $icon.Visible=$true; " & _
    "$icon.ShowBalloonTip(10000,'Nexus automatic backup failed','Open Nexus and check Settings > Backups for the last successful copy.',[System.Windows.Forms.ToolTipIcon]::Warning); " & _
    "Start-Sleep -Seconds 12 } finally { $icon.Dispose() }"
  host.Run Quote(powershell) & " -NoProfile -NonInteractive -WindowStyle Hidden -Command " & Quote(message), 0, False
End Sub

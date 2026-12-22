Option Explicit
Dim host, command
Set host = CreateObject("WScript.Shell")
command = """C:\Program Files\nodejs\node.exe"" """ & CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName) & "\nexus-backup.mjs"" run"
WScript.Quit host.Run(command, 0, True)

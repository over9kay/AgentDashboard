Option Explicit
' Fixed action for Windows sign-in and the orbit-desktop protocol. Never
' interpret a URL or command-line argument as a path or a shell command.
Dim fs, shell, folder, node, quote
Set fs = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
folder = fs.GetParentFolderName(WScript.ScriptFullName)
node = shell.ExpandEnvironmentStrings("%ProgramFiles%") & "\nodejs\node.exe"
quote = Chr(34)
shell.CurrentDirectory = folder
If Not fs.FileExists(node) Or Not fs.FileExists(folder & "\supervisor.mjs") Then WScript.Quit 2
shell.Run quote & node & quote & " " & quote & folder & "\supervisor.mjs" & quote, 0, False

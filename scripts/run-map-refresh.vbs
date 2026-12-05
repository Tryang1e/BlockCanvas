' BlockCanvas map refresh launcher for Windows Task Scheduler ("BlockCanvas Map Refresh").
' Runs one pass of scripts\map-refresh.mjs without a console window (a window popping up every few
' minutes would steal focus, e.g. from a full-screen game), waits for it and returns its exit code.
' Arguments are passed on (for example --all). Log: backups\map-refresh.log
' Task action: wscript.exe //B //Nologo "<repo>\scripts\run-map-refresh.vbs"  (//B: never show a dialog)
Option Explicit
Dim shell, fso, root, node, command, i
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
node = root & "\tools\node-v24.22.1\node.exe"
If Not fso.FileExists(node) Then node = "node.exe"
command = """" & node & """ """ & root & "\scripts\map-refresh.mjs"" --log """ & root & "\backups\map-refresh.log"""
For i = 0 To WScript.Arguments.Count - 1
  command = command & " """ & WScript.Arguments(i) & """"
Next
shell.CurrentDirectory = root
WScript.Quit shell.Run(command, 0, True)

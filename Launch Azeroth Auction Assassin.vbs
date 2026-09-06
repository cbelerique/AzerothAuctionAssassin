Option Explicit

Dim shell, fso, projectDir, electronExe, launchCommand

Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

projectDir = fso.GetParentFolderName(WScript.ScriptFullName)
electronExe = projectDir & "\node_modules\electron\dist\electron.exe"

If Not fso.FileExists(electronExe) Then
    MsgBox "The app files are not installed yet. Please contact the app maintainer.", vbCritical, "Azeroth Auction Assassin"
    WScript.Quit 1
End If

launchCommand = Chr(34) & electronExe & Chr(34) & " " & Chr(34) & projectDir & Chr(34)
shell.Run launchCommand, 0, False

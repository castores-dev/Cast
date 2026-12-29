' Starts the coordinator (npm start's supervisor) without a console window.
' Output goes to logs\coordinator.log; the previous log is kept as coordinator.1.log once it passes 10 MB.
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName)))
logDir = root & "\logs"
logFile = logDir & "\coordinator.log"
If Not fso.FolderExists(logDir) Then fso.CreateFolder(logDir)
If fso.FileExists(logFile) Then
  If fso.GetFile(logFile).Size > 10485760 Then
    If fso.FileExists(logDir & "\coordinator.1.log") Then fso.DeleteFile(logDir & "\coordinator.1.log")
    fso.MoveFile logFile, logDir & "\coordinator.1.log"
  End If
End If
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = root
sh.Run "cmd /c node src\supervisor.ts >> logs\coordinator.log 2>&1", 0, False

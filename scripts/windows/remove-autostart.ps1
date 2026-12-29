# Removes the logon task created by install-autostart.ps1 (a running coordinator keeps running).
Unregister-ScheduledTask -TaskName 'Castores' -Confirm:$false -ErrorAction SilentlyContinue
Write-Output "Removed scheduled task 'Castores'."

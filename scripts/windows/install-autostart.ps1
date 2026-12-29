# Registers a Windows scheduled task that starts the coordinator in the background whenever
# this user logs on (no window; output in logs\coordinator.log). Run again to update it.
#   powershell -ExecutionPolicy Bypass -File scripts\windows\install-autostart.ps1
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$vbs = Join-Path $PSScriptRoot 'coordinator-hidden.vbs'
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$vbs`"" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'Castores' -Action $action -Trigger $trigger -Settings $settings `
  -Description 'Starts Castores in the background at logon.' -Force | Out-Null
Write-Output "Registered scheduled task 'Castores' (runs at logon of $env:USERNAME)."

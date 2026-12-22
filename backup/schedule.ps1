# Run as the owner after a verified local and cloud backup.
$ErrorActionPreference='Stop'
$install=Join-Path $env:LOCALAPPDATA 'NexusBackup'
$name='Nexus database backup'
$owner=[Security.Principal.WindowsIdentity]::GetCurrent().Name
$script=Join-Path $install 'run-hidden.vbs'
$state=Get-Content -Raw -LiteralPath (Join-Path $install 'status.json') | ConvertFrom-Json
if (!$state.ok -or !$state.cloud.name -or !$state.local.name -or !(Test-Path -LiteralPath $script)){throw 'Verify both backups before enabling the task'}
if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue){throw 'Backup task already exists'}
$signIn=New-ScheduledTaskTrigger -AtLogOn -User $owner
$timer=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(30) -RepetitionInterval (New-TimeSpan -Minutes 30)
$settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 14) -RestartCount 2 -RestartInterval (New-TimeSpan -Minutes 5)
$user=New-ScheduledTaskPrincipal -UserId $owner -LogonType Interactive -RunLevel Limited
$action=New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\wscript.exe') -Argument ('//B //NoLogo "'+$script+'"') -WorkingDirectory $install
Register-ScheduledTask -TaskName $name -Description 'Verify an encrypted Nexus database snapshot on the second disk and in private Cloudflare storage.' -Action $action -Trigger @($signIn,$timer) -Principal $user -Settings $settings | Select-Object TaskName,State

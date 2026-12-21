[CmdletBinding()]
param([switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$protocol = 'HKCU:\Software\Classes\orbit-desktop'
$handler = "$protocol\shell\open\command"
$launcher = Join-Path $PSScriptRoot 'Start Engine.vbs'
$scriptHost = Join-Path $env:SystemRoot 'System32\wscript.exe'
$command = '"{0}" //B //NoLogo "{1}"' -f $scriptHost, $launcher
$existing = if (Test-Path -LiteralPath $run) { (Get-Item -LiteralPath $run).GetValue('ORBIT') }
$link = if (Test-Path -LiteralPath $handler) { (Get-Item -LiteralPath $handler).GetValue('') }
if ($Uninstall) {
    if ($existing -eq $command) { Remove-ItemProperty -LiteralPath $run -Name 'ORBIT' }
    if ($link -eq $command) {
        Remove-Item -LiteralPath 'HKCU:\Software\Classes\orbit-desktop' -Recurse
    }
    Write-Output 'Removed matching Nexus startup and browser launch registrations. Running sessions continue until sign-out.'
    return
}
if (($existing -and $existing -ne $command) -or ((Test-Path -LiteralPath $protocol) -and $link -ne $command)) {
    throw 'Another Nexus installation owns the startup or protocol registration. Uninstall that registration first.'
}
foreach ($file in @($scriptHost, $launcher, "$env:ProgramFiles\nodejs\node.exe", "$PSScriptRoot\supervisor.mjs", "$PSScriptRoot\dist\index.html", "$PSScriptRoot\node_modules\ws\package.json")) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing $file" }
}
if (!(Test-Path -LiteralPath $protocol)) {
    New-Item -Path $protocol | Out-Null
    Set-Item -LiteralPath $protocol -Value 'URL:Nexus Desktop'
    New-ItemProperty -LiteralPath $protocol -Name 'URL Protocol' -Value '' -PropertyType String | Out-Null
    New-Item -Path $handler -Force | Out-Null
    Set-Item -LiteralPath $handler -Value $command
}
if (!(Test-Path -LiteralPath $run)) { New-Item -Path $run -Force | Out-Null }
New-ItemProperty -LiteralPath $run -Name 'ORBIT' -Value $command -PropertyType String -Force | Out-Null
if ((Get-Item -LiteralPath $handler).GetValue('') -ne $command -or (Get-ItemPropertyValue -LiteralPath $run -Name 'ORBIT') -ne $command) {
    throw 'Nexus registration verification failed.'
}
Write-Output 'Nexus sign-in startup and browser launcher registered for the current Windows user.'

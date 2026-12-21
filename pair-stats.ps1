$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$directory = Join-Path $env:LOCALAPPDATA 'ORBIT'
$path = Join-Path $directory 'stats-device.dpapi'
if (Test-Path -LiteralPath $path) { throw 'Device already paired. Revoke the current pairing before creating a replacement.' }
[void][IO.Directory]::CreateDirectory($directory)
$secret = [byte[]]::new(32)
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($secret)
$rng.Dispose()
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
$protected = [Security.Cryptography.ProtectedData]::Protect($secret,$null,$scope)
$stream = [IO.File]::Open($path,[IO.FileMode]::CreateNew)
try { $stream.Write($protected,0,$protected.Length) } finally { $stream.Dispose() }
$bytes = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($path),$null,$scope)
$sha = [Security.Cryptography.SHA256]::Create()
$digest = $sha.ComputeHash([Text.Encoding]::ASCII.GetBytes([Convert]::ToBase64String($bytes)))
$sha.Dispose()
Write-Output ([BitConverter]::ToString($digest).Replace('-','').ToLowerInvariant())

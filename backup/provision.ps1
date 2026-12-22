# Finish provisioning in the restricted directories created by install.ps1.
param(
 [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{32}$')][string]$AccountId,
 [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{32}$')][string]$NamespaceId,
 [Parameter(Mandatory)][string]$LocalDir,
 [Parameter(Mandatory)][string]$RecoveryDir
)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$root=Split-Path -Parent $PSScriptRoot
$install=Join-Path $env:LOCALAPPDATA 'NexusBackup'
$cf=Join-Path $install 'node_modules\cf\bin\cf'
$node='C:\Program Files\nodejs\node.exe'
$env:CI='true'
$env:CLOUDFLARE_ACCOUNT_ID=$AccountId
$identity=[System.Security.Principal.WindowsIdentity]::GetCurrent()
foreach($dir in @($LocalDir,$RecoveryDir,$install)){
 $acl=Get-Acl -LiteralPath $dir
 if(!$acl.AreAccessRulesProtected -or ((Get-Item -LiteralPath $dir).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Restricted folder required'}
 foreach($rule in $acl.Access){
  if($rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -notin @($identity.User.Value,'S-1-5-18')){throw 'Unexpected folder permissions'}
 }
}
$dpapi=Join-Path $install 'backup.dpapi'
$portable=Join-Path $RecoveryDir 'Nexus-Recovery-Key.txt'
if((Test-Path -LiteralPath $dpapi) -or (Test-Path -LiteralPath $portable)){throw 'Preserve the existing key'}
Push-Location -LiteralPath $install
try {
 $list=& $node $cf kv keys list --namespace-id $NamespaceId --prefix 'nx1-' --limit 10 | ConvertFrom-Json
 if($LASTEXITCODE -or $list){throw 'Provide an accessible empty dedicated namespace'}
} finally {Pop-Location}
$key=New-Object byte[] 32
$rng=[Security.Cryptography.RandomNumberGenerator]::Create()
try{
 $rng.GetBytes($key)
 $fingerprint=([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($key))).Replace('-','').ToLowerInvariant()
 $protected=[Security.Cryptography.ProtectedData]::Protect($key,$null,'CurrentUser')
 [IO.File]::WriteAllBytes($dpapi,$protected)
 [IO.File]::WriteAllText($portable,[Convert]::ToBase64String($key))
}finally{$rng.Dispose();[Array]::Clear($key,0,$key.Length)}
$info=@{account=$AccountId;namespace=$NamespaceId;keyId=$fingerprint}
[IO.File]::WriteAllText((Join-Path $RecoveryDir 'cloud.json'),($info|ConvertTo-Json))
$info+=@{local=$LocalDir;source=$root;cli=$cf;recovery=$RecoveryDir}
[IO.File]::WriteAllText((Join-Path $install 'host.json'),($info|ConvertTo-Json))
foreach($dest in @($install,$RecoveryDir)){Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'nexus-backup.mjs') -Destination $dest}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'run-hidden.vbs') -Destination $install
if(Test-Path -LiteralPath (Join-Path $PSScriptRoot 'README.md')){Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'README.md') -Destination $RecoveryDir}
Write-Output 'Nexus backup configured. Save the recovery key off this PC. Verify one run before enabling the task.'

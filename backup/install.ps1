# Run once as the Windows user who runs Nexus. Never replace an existing recovery key.
param(
 [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{32}$')][string]$AccountId,
 [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{32}$')][string]$NamespaceId,
 [string]$LocalDir='D:\Nexus Backups',
 [string]$RecoveryDir=(Join-Path $env:USERPROFILE 'Documents\Nexus Recovery')
)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$install=Join-Path $env:LOCALAPPDATA 'NexusBackup'
$node='C:\Program Files\nodejs\node.exe'
$cf=Join-Path $install 'node_modules\cf\bin\cf'
$source=Join-Path $root '.state-orbit.sqlite'
if (!(Test-Path -LiteralPath $source -PathType Leaf) -or !(Test-Path -LiteralPath $node -PathType Leaf)) { throw 'Check Nexus and Node installation' }
$identity=[System.Security.Principal.WindowsIdentity]::GetCurrent()
function New-NexusPrivateFolder([string]$dir) {
 if(!(Test-Path -LiteralPath $dir)){ New-Item -Path $dir -ItemType Directory -ErrorAction Stop | Out-Null }
 $folder=Get-Item -LiteralPath $dir
 if(!$folder.PSIsContainer -or ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Invalid backup directory'}
 $acl=New-Object System.Security.AccessControl.DirectorySecurity
 $acl.SetAccessRuleProtection($true,$false)
 foreach($sid in @($identity.User,[System.Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){
  $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
 }
 Set-Acl -LiteralPath $dir -AclObject $acl
}
foreach($dir in @($LocalDir,$RecoveryDir,$install)){
 if(Test-Path -LiteralPath $dir){throw "Already exists. Inspect the existing installation first: $dir"}
}
foreach($dir in @($LocalDir,$RecoveryDir,$install)){New-NexusPrivateFolder $dir}

# Keep the CLI outside the project so npm ci and branch changes cannot interrupt backups.
Push-Location -LiteralPath $install
try {
 [IO.File]::WriteAllText((Join-Path $install 'package.json'),'{"name":"nexus-backup-client","private":true}')
 npm.cmd install --offline --ignore-scripts --no-audit --no-fund --save-exact cf@1.1.0
 if($LASTEXITCODE){throw 'Install the pinned Cloudflare CLI in the new backup directory before continuing'}
} finally {Pop-Location}
if(!(Test-Path -LiteralPath $cf -PathType Leaf)){throw 'Missing Cloudflare client'}
& (Join-Path $PSScriptRoot 'provision.ps1') -AccountId $AccountId -NamespaceId $NamespaceId -LocalDir $LocalDir -RecoveryDir $RecoveryDir

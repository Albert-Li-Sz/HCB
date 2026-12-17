[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Check','Install','Rollback')][string]$Mode,
    [Parameter(Mandatory)][string]$Package,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$Sha256,
    [string]$Contest,
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\HCB CC')
)
$ErrorActionPreference = 'Stop'
if ($Contest -and $Contest -notmatch '^https?://(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(:[0-9]+)?(/d/[^/?#\s]+)?/contest/[a-f0-9]{24}/?$') { throw 'Invalid contest URL' }
if ($Contest -match '^http://') { Write-Warning 'HTTP sends credentials and code in plaintext. Only use it on trusted networks.' }
if ($InstallDir -notmatch '^[A-Za-z]:\\[^"\r\n]+$') { throw 'Invalid installation path' }
$File = Get-Item -LiteralPath $Package
if ($File.Name -notmatch '^HCB-CC-.+-windows-(?:x86_64|aarch64)-Setup\.exe$' -or
    (Get-FileHash -LiteralPath $File.FullName -Algorithm SHA256).Hash -ne $Sha256) { throw 'Wrong package or checksum' }
if ($Mode -ne 'Check') {
    $Arguments = '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /DIR="' + $InstallDir + '"'
    $Result = Start-Process -FilePath $File.FullName -ArgumentList $Arguments -Wait -PassThru
    if ($Result.ExitCode -ne 0) { throw "Setup failed $($Result.ExitCode)" }
    if ($Contest) {
        $Folder = Join-Path $env:LOCALAPPDATA 'HCB CC'
        New-Item -Path $Folder -ItemType Directory -Force | Out-Null
        Set-Content -LiteralPath (Join-Path $Folder 'contest.txt') -Encoding UTF8 -Value $Contest
    }
}
Write-Output "HCB CC $Mode OK"

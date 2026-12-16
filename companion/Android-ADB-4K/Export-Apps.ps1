<# Export installed package IDs, APK paths, enabled states and launcher activities. #>
[CmdletBinding()]
param(
    [string]$Serial,
    [string]$AdbPath = 'adb',
    [ValidateRange(-1, 2147483647)][int]$UserId = -1,
    [string]$OutDir,
    [switch]$Detailed
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Common.ps1')
$context = Get-PanelContext -AdbPath $AdbPath -Serial $Serial
if ($UserId -eq -1) { $UserId = Get-PanelUserId -Context $context }
$destination = New-PanelOutputDirectory -Path $OutDir -Prefix 'apps'

function Get-PackageSet {
    param([string[]]$Flags, [string]$Name)
    $result = Invoke-PanelShell -Context $context -Arguments (@('pm', 'list', 'packages', '--user', [string]$UserId) + $Flags)
    Write-PanelUtf8 -Path (Join-Path $destination ($Name + '.txt')) -Text $result.Text
    $set = @{}
    foreach ($line in ($result.StdOut -split '\r?\n')) {
        if ($line -match '^package:(\S+)\s*$') { $set[$Matches[1]] = $true }
    }
    return $set
}

$all = Get-PackageSet -Flags @() -Name 'packages-all'
$system = Get-PackageSet -Flags @('-s') -Name 'packages-system'
$thirdParty = Get-PackageSet -Flags @('-3') -Name 'packages-third-party'
$enabled = Get-PackageSet -Flags @('-e') -Name 'packages-enabled'
$disabled = Get-PackageSet -Flags @('-d') -Name 'packages-disabled'
$paths = Invoke-PanelShell -Context $context -Arguments @('pm', 'list', 'packages', '-f', '--user', [string]$UserId)
Write-PanelUtf8 -Path (Join-Path $destination 'packages-paths.txt') -Text $paths.Text
$pathMap = @{}
foreach ($line in ($paths.StdOut -split '\r?\n')) {
    if ($line -match '^package:(.*)=([A-Za-z0-9_\.]+)\s*$') { $pathMap[$Matches[2]] = $Matches[1] }
}

$launchers = @{}
$tvLaunchers = @{}
foreach ($kind in @('LAUNCHER', 'LEANBACK_LAUNCHER')) {
    $result = Invoke-PanelShell -Context $context -Arguments @('cmd', 'package', 'query-activities', '--components', '--user', [string]$UserId, '-a', 'android.intent.action.MAIN', '-c', ('android.intent.category.' + $kind)) -AllowFailure
    Write-PanelUtf8 -Path (Join-Path $destination ('activities-' + $kind.ToLowerInvariant() + '.txt')) -Text $result.Text
    $map = $launchers
    if ($kind -eq 'LEANBACK_LAUNCHER') { $map = $tvLaunchers }
    foreach ($line in ($result.StdOut -split '\r?\n')) {
        if ($line.Trim() -match '^([A-Za-z0-9_\.]+)/([A-Za-z0-9_\.$]+)$') {
            $packageName = $Matches[1]
            $componentName = $line.Trim()
            if (-not $map.ContainsKey($packageName)) { $map[$packageName] = @() }
            $map[$packageName] += $componentName
        }
    }
}
if ($Detailed) { [void](New-Item -ItemType Directory -Path (Join-Path $destination 'package-dumps')) }
$rows = @(foreach ($packageName in ($all.Keys | Sort-Object)) {
    $type = 'Other'
    if ($system.ContainsKey($packageName)) { $type = 'System' }
    elseif ($thirdParty.ContainsKey($packageName)) { $type = 'ThirdParty' }
    $status = 'Unknown'
    if ($enabled.ContainsKey($packageName)) { $status = 'Enabled' }
    elseif ($disabled.ContainsKey($packageName)) { $status = 'Disabled' }
    $row = [ordered]@{
        Package = $packageName
        UserId = $UserId
        Type = $type
        State = $status
        ApkPath = $pathMap[$packageName]
        LauncherActivities = @($launchers[$packageName]) -join ';'
        TvLauncherActivities = @($tvLaunchers[$packageName]) -join ';'
    }
    if ($Detailed) {
        Write-Host "Inspecting $packageName"
        $dump = Invoke-PanelShell -Context $context -Arguments @('dumpsys', '-t', '10', 'package', $packageName) -AllowFailure
        Write-PanelUtf8 -Path (Join-Path (Join-Path $destination 'package-dumps') ($packageName + '.txt')) -Text $dump.Text
        foreach ($field in @('versionName', 'versionCode', 'minSdk', 'targetSdk')) {
            $found = [regex]::Match($dump.StdOut, '(?m)\b' + $field + '=([^\s\r\n]+)')
            $row[$field] = $found.Groups[1].Value
        }
    }
    [pscustomobject]$row
})
$rows | Export-Csv -LiteralPath (Join-Path $destination 'apps.csv') -NoTypeInformation -Encoding UTF8
Write-PanelUtf8 -Path (Join-Path $destination 'apps.json') -Text (ConvertTo-Json -InputObject $rows -Depth 5)
$meta = [pscustomobject]@{ Serial = $context.Serial; UserId = $UserId; Packages = $rows.Count; SavedAt = (Get-Date).ToString('o'); Detailed = [bool]$Detailed }
Write-PanelUtf8 -Path (Join-Path $destination 'meta.json') -Text ($meta | ConvertTo-Json)
Write-Host "Exported $($rows.Count) installed packages for user $UserId to $destination"

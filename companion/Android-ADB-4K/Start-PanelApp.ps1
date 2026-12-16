<# Start an explicit activity or resolve a package's phone/TV launcher. #>
[CmdletBinding()]
param(
    [string]$Serial,
    [string]$AdbPath = 'adb',
    [ValidatePattern('^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$')][string]$Package,
    [ValidatePattern('^[A-Za-z0-9_\.]+/[A-Za-z0-9_\.$]+$')][string]$Component,
    [ValidateRange(-1, 2147483647)][int]$UserId = -1,
    [ValidateRange(-1, 2147483647)][int]$DisplayId = -1,
    [switch]$PreferTv
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Common.ps1')
if ((-not $Package -and -not $Component) -or ($Package -and $Component)) { throw 'Specify exactly one of -Package or -Component.' }
$context = Get-PanelContext -AdbPath $AdbPath -Serial $Serial
if ($UserId -eq -1) { $UserId = Get-PanelUserId -Context $context }
$category = $null
if (-not $Component) {
    $categories = @('LAUNCHER', 'LEANBACK_LAUNCHER')
    if ($PreferTv) { $categories = @('LEANBACK_LAUNCHER', 'LAUNCHER') }
    foreach ($candidate in $categories) {
        $result = Invoke-PanelShell -Context $context -Arguments @('cmd', 'package', 'resolve-activity', '--brief', '--user', [string]$UserId, '-a', 'android.intent.action.MAIN', '-c', ('android.intent.category.' + $candidate), '-p', $Package) -AllowFailure
        foreach ($line in ($result.StdOut -split '\r?\n')) {
            if ($line.Trim() -match ('^' + [regex]::Escape($Package) + '/[A-Za-z0-9_\.$]+$')) {
                $Component = $line.Trim()
                $category = 'android.intent.category.' + $candidate
                break
            }
        }
        if ($Component) { break }
    }
    if (-not $Component) { throw 'No launcher resolved. Inspect cmd package help or provide an exported activity with -Component.' }
}
$startArguments = @('am', 'start', '-W', '--user', [string]$UserId)
if ($DisplayId -ge 0) { $startArguments += @('--display', [string]$DisplayId) }
if ($category) { $startArguments += @('-a', 'android.intent.action.MAIN', '-c', $category) }
$startArguments += @('-n', $Component)
$started = Invoke-PanelShell -Context $context -Arguments $startArguments
if ($started.Text -match '(?im)(^Error:|Exception|Permission Denial|Status:\s*(?!ok\b)\S+)') { throw "Activity start failed: $($started.Text)" }
$started.Text

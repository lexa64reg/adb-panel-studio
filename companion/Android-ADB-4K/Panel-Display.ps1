<#
.SYNOPSIS
Inspect, save, apply, test or restore Android default-display size and density.
.EXAMPLE
.\Panel-Display.ps1 -Action Test -Serial 192.168.1.50:5555 -Size 1920x1080 -Density 160 -Seconds 30
.EXAMPLE
.\Panel-Display.ps1 -Action Apply -Size 3840x2160 -Density 320
.EXAMPLE
.\Panel-Display.ps1 -Action Restore -StatePath .\records\display-...\display-state.json
#>
[CmdletBinding()]
param(
    [ValidateSet('Info', 'Save', 'Apply', 'Test', 'Restore', 'Reset')][string]$Action = 'Info',
    [string]$Serial,
    [string]$AdbPath = 'adb',
    [ValidatePattern('^[1-9][0-9]{1,4}x[1-9][0-9]{1,4}$')][string]$Size,
    [ValidateRange(72, 2000)][int]$Density,
    [ValidateRange(5, 600)][int]$Seconds = 30,
    [string]$StatePath
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Common.ps1')

function Get-DisplayState {
    param($Context)
    $sizeText = (Invoke-PanelShell -Context $Context -Arguments @('wm', 'size')).StdOut
    $densityText = (Invoke-PanelShell -Context $Context -Arguments @('wm', 'density')).StdOut
    $physicalSize = [regex]::Match($sizeText, '(?m)^\s*Physical size:\s*(\d+x\d+)\s*$')
    $overrideSize = [regex]::Match($sizeText, '(?m)^\s*Override size:\s*(\d+x\d+)\s*$')
    $physicalDensity = [regex]::Match($densityText, '(?m)^\s*Physical density:\s*(\d+)\s*$')
    $overrideDensity = [regex]::Match($densityText, '(?m)^\s*Override density:\s*(\d+)\s*$')
    if (-not $physicalSize.Success -or -not $physicalDensity.Success) {
        throw "Unexpected wm output; no changes made. Inspect manually.`n$sizeText`n$densityText"
    }
    $sizeOverride = $null
    $densityOverride = $null
    if ($overrideSize.Success) { $sizeOverride = $overrideSize.Groups[1].Value }
    if ($overrideDensity.Success) { $densityOverride = [int]$overrideDensity.Groups[1].Value }
    return [pscustomobject]@{
        SchemaVersion = 1
        SavedAt = (Get-Date).ToString('o')
        Serial = $Context.Serial
        UserId = Get-PanelUserId -Context $Context
        DisplayId = 0
        PhysicalSize = $physicalSize.Groups[1].Value
        OverrideSize = $sizeOverride
        PhysicalDensity = [int]$physicalDensity.Groups[1].Value
        OverrideDensity = $densityOverride
        RawSize = $sizeText.Trim()
        RawDensity = $densityText.Trim()
    }
}

function Assert-DisplayState {
    param($Context, $State)
    foreach ($field in @('SchemaVersion', 'Serial', 'UserId', 'DisplayId', 'PhysicalSize', 'PhysicalDensity', 'OverrideSize', 'OverrideDensity')) {
        if ($null -eq $State.PSObject.Properties[$field]) { throw "Invalid snapshot: missing $field" }
    }
    if ($State.SchemaVersion -ne 1 -or $State.DisplayId -ne 0) { throw 'Unsupported snapshot format or display ID.' }
    if ($State.Serial -cne $Context.Serial) { throw "Snapshot target differs: $($State.Serial). Connect using the saved serial/transport, or use manual wm commands from the snapshot." }
    if ($State.UserId -ne (Get-PanelUserId -Context $Context)) { throw 'Current Android user differs from snapshot user; density restore refused.' }
    if ($State.PhysicalSize -notmatch '^\d+x\d+$' -or [int]$State.PhysicalDensity -lt 72) { throw 'Invalid physical display values in snapshot.' }
    if ($null -ne $State.OverrideSize -and $State.OverrideSize -notmatch '^[1-9]\d{1,4}x[1-9]\d{1,4}$') { throw 'Invalid override size in snapshot.' }
    if ($null -ne $State.OverrideDensity -and ([int]$State.OverrideDensity -lt 72 -or [int]$State.OverrideDensity -gt 2000)) { throw 'Invalid override density in snapshot.' }
}

function Set-DisplayValue {
    param($Context, [string]$Kind, [string]$Value)
    $result = Invoke-PanelShell -Context $Context -Arguments @('wm', $Kind, $Value)
    if ($result.Text -match '(?i)(Error:|Exception|Permission Denial|Unknown command|not found)') {
        throw "wm rejected $Kind $Value : $($result.Text)"
    }
}

function Restore-DisplayState {
    param($Context, $State)
    Assert-DisplayState -Context $Context -State $State
    $previousSize = 'reset'
    $previousDensity = 'reset'
    if ($null -ne $State.OverrideSize) { $previousSize = [string]$State.OverrideSize }
    if ($null -ne $State.OverrideDensity) { $previousDensity = [string]$State.OverrideDensity }
    $errors = New-Object 'System.Collections.Generic.List[string]'
    try { Set-DisplayValue -Context $Context -Kind size -Value $previousSize } catch { $errors.Add($_.Exception.Message) }
    try { Set-DisplayValue -Context $Context -Kind density -Value $previousDensity } catch { $errors.Add($_.Exception.Message) }
    if ($errors.Count -gt 0) { throw ($errors -join "`n") }
    Assert-DisplayValues -Context $Context -SizeValue $previousSize -DensityValue $previousDensity
}

function Assert-DisplayValues {
    param($Context, [string]$SizeValue, [string]$DensityValue)
    $actual = Get-DisplayState -Context $Context
    $actualSize = $actual.PhysicalSize
    $actualDensity = $actual.PhysicalDensity
    if ($null -ne $actual.OverrideSize) { $actualSize = $actual.OverrideSize }
    if ($null -ne $actual.OverrideDensity) { $actualDensity = $actual.OverrideDensity }
    if ($SizeValue) {
        $expectedSize = $SizeValue
        if ($SizeValue -eq 'reset') { $expectedSize = $actual.PhysicalSize }
        if ($actualSize -ne $expectedSize) { throw "Size was not applied: expected $expectedSize, got $actualSize" }
    }
    if ($DensityValue) {
        $expectedDensity = $DensityValue
        if ($DensityValue -eq 'reset') { $expectedDensity = [string]$actual.PhysicalDensity }
        if ([string]$actualDensity -ne $expectedDensity) { throw "Density was not applied: expected $expectedDensity, got $actualDensity" }
    }
}

if ($Action -in @('Apply', 'Test') -and -not $Size -and -not $PSBoundParameters.ContainsKey('Density')) {
    throw 'Specify -Size and/or -Density.'
}
if ($Action -eq 'Restore' -and -not $StatePath) { throw 'Restore requires -StatePath.' }
if ($Action -notin @('Apply', 'Test') -and ($Size -or $PSBoundParameters.ContainsKey('Density'))) { throw '-Size and -Density are supported only by Apply and Test.' }
if ($Action -eq 'Info' -and $StatePath) { throw 'Use -Action Save to create a snapshot.' }
$context = Get-PanelContext -AdbPath $AdbPath -Serial $Serial

if ($Action -eq 'Info') {
    Get-DisplayState -Context $context | ConvertTo-Json -Depth 4
    return
}
if ($Action -eq 'Restore') {
    $saved = Get-Content -LiteralPath $StatePath -Raw -Encoding UTF8 | ConvertFrom-Json
    Restore-DisplayState -Context $context -State $saved
    Write-Host 'Previous size/density restored.'
    Get-DisplayState -Context $context | ConvertTo-Json -Depth 4
    return
}

$before = Get-DisplayState -Context $context
if (-not $StatePath) {
    $recordDir = New-PanelOutputDirectory -Prefix 'display'
    $StatePath = Join-Path $recordDir 'display-state.json'
} else {
    $StatePath = [System.IO.Path]::GetFullPath($StatePath)
    if (Test-Path -LiteralPath $StatePath) { throw "Snapshot already exists; choose a new filename: $StatePath" }
    [void](New-Item -ItemType Directory -Path (Split-Path -Parent $StatePath) -Force)
}
Write-PanelUtf8 -Path $StatePath -Text ($before | ConvertTo-Json -Depth 4)
Write-Host "Snapshot: $StatePath"
if ($Action -eq 'Save') { return }

$desiredSize = $Size
$desiredDensity = $null
if ($PSBoundParameters.ContainsKey('Density')) { $desiredDensity = [string]$Density }
if ($Action -eq 'Reset') { $desiredSize = 'reset'; $desiredDensity = 'reset' }
$restoreRequired = $true
try {
    # Ensure user did not change between the snapshot and the mutation.
    Assert-DisplayState -Context $context -State $before
    if ($desiredSize) { Set-DisplayValue -Context $context -Kind size -Value $desiredSize }
    if ($desiredDensity) { Set-DisplayValue -Context $context -Kind density -Value $desiredDensity }
    Assert-DisplayValues -Context $context -SizeValue $desiredSize -DensityValue $desiredDensity
    if ($Action -eq 'Test') {
        Write-Host "Test active for $Seconds seconds. Keep this PowerShell window and ADB connection open."
        Start-Sleep -Seconds $Seconds
    } else {
        $restoreRequired = $false
        Write-Host 'Applied. Standard Android saves wm overrides across reboot; verify on your firmware.'
    }
} finally {
    if ($restoreRequired) {
        try {
            Restore-DisplayState -Context $context -State $before
            Write-Host 'Previous size/density restored.'
        } catch {
            Write-Warning "Automatic restore failed. Reconnect and use -Action Restore -StatePath '$StatePath'. $($_.Exception.Message)"
            throw
        }
    }
}
Get-DisplayState -Context $context | ConvertTo-Json -Depth 4

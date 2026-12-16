<# Collect read-only diagnostics. Screenshot and bugreport are optional. #>
[CmdletBinding()]
param(
    [string]$Serial,
    [string]$AdbPath = 'adb',
    [string]$OutDir,
    [switch]$Screenshot,
    [switch]$Bugreport
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Common.ps1')
$context = Get-PanelContext -AdbPath $AdbPath -Serial $Serial
$destination = New-PanelOutputDirectory -Path $OutDir -Prefix 'diagnostics'
$userId = Get-PanelUserId -Context $context
$jobs = @(
    @{ File = 'properties'; Args = @('getprop') },
    @{ File = 'android-user'; Args = @('am', 'get-current-user') },
    @{ File = 'users'; Args = @('pm', 'list', 'users') },
    @{ File = 'wm-size'; Args = @('wm', 'size') },
    @{ File = 'wm-density'; Args = @('wm', 'density') },
    @{ File = 'wm-help'; Args = @('wm', 'help') },
    @{ File = 'display-help'; Args = @('cmd', 'display', 'help') },
    @{ File = 'commands'; Args = @('cmd', '-l') },
    @{ File = 'services'; Args = @('dumpsys', '-l') },
    @{ File = 'settings-system'; Args = @('settings', '--user', [string]$userId, 'list', 'system') },
    @{ File = 'settings-secure'; Args = @('settings', '--user', [string]$userId, 'list', 'secure') },
    @{ File = 'settings-global'; Args = @('settings', 'list', 'global') },
    @{ File = 'packages'; Args = @('pm', 'list', 'packages', '-f', '--user', [string]$userId) },
    @{ File = 'network-addresses'; Args = @('ip', 'addr') },
    @{ File = 'network-routes'; Args = @('ip', 'route') },
    @{ File = 'network-ipv6-routes'; Args = @('ip', '-6', 'route') },
    @{ File = 'kernel'; Args = @('uname', '-a') },
    @{ File = 'cpu'; Args = @('cat', '/proc/cpuinfo') },
    @{ File = 'memory'; Args = @('cat', '/proc/meminfo') },
    @{ File = 'storage'; Args = @('df', '-h') },
    @{ File = 'processes'; Args = @('ps', '-A') },
    @{ File = 'logcat'; Args = @('logcat', '-d', '-v', 'threadtime', '-t', '1500') }
)
foreach ($serviceName in @('display', 'window', 'SurfaceFlinger', 'input', 'power', 'battery', 'thermalservice', 'meminfo', 'cpuinfo', 'wifi', 'ethernet', 'connectivity', 'audio', 'media.audio_flinger', 'media.codec', 'webviewupdate', 'device_policy', 'hdmi_control', 'activity')) {
    $jobs += @{ File = 'dumpsys-' + $serviceName; Args = @('dumpsys', '-t', '10', $serviceName) }
}
$results = @(foreach ($job in $jobs) {
    Write-Host "Collecting $($job.File)"
    try {
        $result = Invoke-PanelShell -Context $context -Arguments $job.Args -TimeoutSeconds 30 -AllowFailure
        Write-PanelUtf8 -Path (Join-Path $destination ($job.File + '.txt')) -Text $result.Text
        [pscustomobject]@{ File = $job.File + '.txt'; ExitCode = $result.ExitCode; Command = $job.Args -join ' ' }
    } catch {
        Write-PanelUtf8 -Path (Join-Path $destination ($job.File + '.txt')) -Text $_.Exception.Message
        [pscustomobject]@{ File = $job.File + '.txt'; ExitCode = -1; Command = $job.Args -join ' ' }
    }
})
if ($Screenshot) {
    $remoteFile = '/sdcard/adb-panel-' + [guid]::NewGuid().ToString('N') + '.png'
    try {
        [void](Invoke-PanelShell -Context $context -Arguments @('screencap', '-p', $remoteFile))
        [void](Invoke-PanelAdb -Context $context -Arguments @('pull', $remoteFile, (Join-Path $destination 'screen.png')))
    } catch { Write-Warning "Screenshot failed: $($_.Exception.Message)" }
    finally {
        try { [void](Invoke-PanelShell -Context $context -Arguments @('rm', '-f', $remoteFile) -AllowFailure) } catch { Write-Warning 'Temporary screenshot file could not be removed from panel.' }
    }
}
if ($Bugreport) {
    try {
        $result = Invoke-PanelAdb -Context $context -Arguments @('bugreport', (Join-Path $destination 'bugreport.zip')) -TimeoutSeconds 600 -AllowFailure
        Write-PanelUtf8 -Path (Join-Path $destination 'bugreport-status.txt') -Text $result.Text
    } catch { Write-Warning "Bugreport failed: $($_.Exception.Message)" }
}
$results | Export-Csv -LiteralPath (Join-Path $destination 'commands.csv') -NoTypeInformation -Encoding UTF8
$meta = [pscustomobject]@{ Serial = $context.Serial; UserId = $userId; SavedAt = (Get-Date).ToString('o'); Commands = $results.Count; Note = 'Unsupported services may return text errors even with exit code 0. No settings were changed.' }
Write-PanelUtf8 -Path (Join-Path $destination 'meta.json') -Text ($meta | ConvertTo-Json)
Write-Host "Diagnostics saved to $destination"

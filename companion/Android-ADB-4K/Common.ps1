# Shared helpers for Windows PowerShell 5.1 and PowerShell 7.
Set-StrictMode -Version 2.0

function ConvertTo-WindowsProcessArgument {
    param([AllowEmptyString()][string]$Value)
    $escaped = [regex]::Replace($Value, '(\\*)"', '$1$1\"')
    $escaped = [regex]::Replace($escaped, '(\\+)$', '$1$1')
    return '"' + $escaped + '"'
}

function ConvertTo-AndroidShellArgument {
    param([AllowEmptyString()][string]$Value)
    $sq = [string][char]39
    $dq = [string][char]34
    return $sq + $Value.Replace($sq, $sq + $dq + $sq + $dq + $sq) + $sq
}

function Invoke-AdbProcess {
    param(
        [Parameter(Mandatory = $true)][string]$AdbPath,
        [Parameter(Mandatory = $true)][AllowEmptyString()][string[]]$Arguments,
        [ValidateRange(1, 1800)][int]$TimeoutSeconds = 45,
        [switch]$AllowFailure
    )
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $AdbPath
    $psi.Arguments = (@($Arguments | ForEach-Object { ConvertTo-WindowsProcessArgument $_ }) -join ' ')
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = New-Object System.Text.UTF8Encoding($false)
    $psi.StandardErrorEncoding = New-Object System.Text.UTF8Encoding($false)
    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $psi
    try {
        [void]$process.Start()
        $stdoutTask = $process.StandardOutput.ReadToEndAsync()
        $stderrTask = $process.StandardError.ReadToEndAsync()
        if (-not $process.WaitForExit($TimeoutSeconds * 1000)) {
            try { $process.Kill() } catch { }
            throw "ADB timed out after $TimeoutSeconds seconds: $($Arguments -join ' ')"
        }
        $stdout = $stdoutTask.GetAwaiter().GetResult()
        $stderr = $stderrTask.GetAwaiter().GetResult()
        $result = [pscustomobject]@{
            ExitCode = $process.ExitCode
            StdOut = $stdout
            StdErr = $stderr
            Text = ($stdout + "`n" + $stderr).Trim()
        }
        if ($result.ExitCode -ne 0 -and -not $AllowFailure) {
            throw "ADB failed (exit $($result.ExitCode)): $($Arguments -join ' ')`n$($result.Text)"
        }
        return $result
    } finally {
        $process.Dispose()
    }
}

function Get-PanelContext {
    param([string]$AdbPath = 'adb', [string]$Serial)
    $command = Get-Command -Name $AdbPath -CommandType Application -ErrorAction Stop | Select-Object -First 1
    $resolvedAdb = $command.Source
    if (-not $Serial) {
        $result = Invoke-AdbProcess -AdbPath $resolvedAdb -Arguments @('devices')
        $ready = @($result.StdOut -split '\r?\n' | ForEach-Object {
            if ($_ -match '^(\S+)\s+device(?:\s|$)') { $Matches[1] }
        })
        if ($ready.Count -ne 1) {
            throw "Expected exactly one ready device. Use -Serial from 'adb devices -l'. Ready devices: $($ready.Count).`n$($result.Text)"
        }
        $Serial = $ready[0]
    }
    $state = Invoke-AdbProcess -AdbPath $resolvedAdb -Arguments @('-s', $Serial, 'get-state')
    if ($state.StdOut.Trim() -ne 'device') { throw "Device is not ready: $($state.Text)" }
    return [pscustomobject]@{ AdbPath = $resolvedAdb; Serial = $Serial }
}

function Invoke-PanelAdb {
    param(
        [Parameter(Mandatory = $true)]$Context,
        [Parameter(Mandatory = $true)][AllowEmptyString()][string[]]$Arguments,
        [int]$TimeoutSeconds = 45,
        [switch]$AllowFailure
    )
    Invoke-AdbProcess -AdbPath $Context.AdbPath -Arguments (@('-s', $Context.Serial) + $Arguments) -TimeoutSeconds $TimeoutSeconds -AllowFailure:$AllowFailure
}

function Invoke-PanelShell {
    param(
        [Parameter(Mandatory = $true)]$Context,
        [Parameter(Mandatory = $true)][AllowEmptyString()][string[]]$Arguments,
        [int]$TimeoutSeconds = 45,
        [switch]$AllowFailure
    )
    $remoteCommand = @($Arguments | ForEach-Object { ConvertTo-AndroidShellArgument $_ }) -join ' '
    Invoke-PanelAdb -Context $Context -Arguments @('shell', $remoteCommand) -TimeoutSeconds $TimeoutSeconds -AllowFailure:$AllowFailure
}

function Get-PanelUserId {
    param([Parameter(Mandatory = $true)]$Context)
    $result = Invoke-PanelShell -Context $Context -Arguments @('am', 'get-current-user')
    if ($result.StdOut.Trim() -notmatch '^\d+$') { throw "Cannot determine Android user: $($result.Text)" }
    return [int]$result.StdOut.Trim()
}

function Write-PanelUtf8 {
    param([Parameter(Mandatory = $true)][string]$Path, [AllowEmptyString()][string]$Text)
    [System.IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($true)))
}

function New-PanelOutputDirectory {
    param([string]$Path, [string]$Prefix = 'panel')
    if (-not $Path) { $Path = Join-Path (Join-Path $PSScriptRoot 'records') ($Prefix + '-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff')) }
    $absolute = [System.IO.Path]::GetFullPath($Path)
    if (Test-Path -LiteralPath $absolute) { throw "Output already exists; choose a new path: $absolute" }
    [void](New-Item -ItemType Directory -Path $absolute -Force)
    return $absolute
}

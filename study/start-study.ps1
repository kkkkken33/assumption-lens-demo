param([switch]$NoBrowser, [switch]$NoTunnel)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
$serverProcess = $null
$tunnelProcess = $null
$shareFile = Join-Path $env:TEMP "assumption-study-$PID-share.txt"
$serverOut = Join-Path $env:TEMP "assumption-study-$PID-server.log"
$serverErr = Join-Path $env:TEMP "assumption-study-$PID-error.log"
$tunnelOut = Join-Path $env:TEMP "assumption-study-$PID-tunnel.log"
$tunnelErr = Join-Path $env:TEMP "assumption-study-$PID-tunnel-error.log"

function Find-AppxExecutable($packageName, $relativePath) {
    $packages = Get-AppxPackage -Name $packageName -ErrorAction SilentlyContinue | Sort-Object Version -Descending
    foreach ($package in $packages) {
        $candidate = Join-Path $package.InstallLocation $relativePath
        if (Test-Path -LiteralPath $candidate) { return $candidate }
    }
    return $null
}

function Find-NodeExe {
    $node = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($node) { return $node.Source }
    if ($env:ProgramFiles) {
        $common = Join-Path $env:ProgramFiles 'nodejs\node.exe'
        if (Test-Path -LiteralPath $common) { return $common }
    }
    $bundled = Find-AppxExecutable '*CodexPrimaryRuntime*' 'dependencies\node\bin\node.exe'
    if ($bundled) { return $bundled }
    throw 'Node.js 18+ was not found. Install Node.js and try again.'
}

function Find-Port {
    for ($candidate = 4273; $candidate -le 4293; $candidate++) {
        $allListener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Any, $candidate)
        $localListener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $candidate)
        try {
            $allListener.Start()
            $allListener.Stop()
            $localListener.Start()
            $localListener.Stop()
            return $candidate
        } catch { continue }
        finally { $allListener.Stop(); $localListener.Stop() }
    }
    throw 'No free study port (4273-4293). Close an old study window and try again.'
}

function Find-Cloudflared {
    $existing = Join-Path $root 'tools\cloudflared.exe'
    if ((Test-Path -LiteralPath $existing) -and (Get-Item -LiteralPath $existing).Length -gt 1000000) { return $existing }
    $command = Get-Command cloudflared.exe -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    $toolsDir = [System.IO.Path]::GetFullPath((Join-Path $root 'tools'))
    $workspaceDir = [System.IO.Path]::GetFullPath($root)
    if (-not $toolsDir.StartsWith($workspaceDir + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) { throw 'Unexpected helper path.' }
    New-Item -ItemType Directory -Path $toolsDir -Force | Out-Null
    $download = Join-Path $toolsDir 'cloudflared.exe.download'
    Write-Host 'Downloading official Cloudflare tunnel helper (first launch only)...'
    Invoke-WebRequest -Uri 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' -OutFile $download -UseBasicParsing -TimeoutSec 180
    if ((Get-Item -LiteralPath $download).Length -lt 1000000) { throw 'Cloudflare helper download was incomplete.' }
    Move-Item -LiteralPath $download -Destination $existing -Force
    return $existing
}

try {
    $nodeExe = Find-NodeExe
    $port = Find-Port
    $accessCode = ([guid]::NewGuid().ToString('N')).Substring(0, 16)
    $adminCode = [guid]::NewGuid().ToString('N')
    $runId = [guid]::NewGuid().ToString('N')
    $env:STUDY_HOST = '0.0.0.0'
    $env:STUDY_PORT = [string]$port
    $env:STUDY_ACCESS_CODE = $accessCode
    $env:STUDY_ADMIN_CODE = $adminCode
    $env:STUDY_RUN_ID = $runId
    $env:STUDY_LAUNCHER_PID = [string]$PID

    $serverProcess = Start-Process -FilePath $nodeExe -ArgumentList 'study/server.js' -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput $serverOut -RedirectStandardError $serverErr
    $healthy = $false
    for ($i = 0; $i -lt 30; $i++) {
        $serverProcess.Refresh()
        if ($serverProcess.HasExited) { throw "Study server stopped. Log: $serverErr" }
        try {
            $health = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/health" -TimeoutSec 2
            if ($health.runId -eq $runId) { $healthy = $true; break }
        } catch { Start-Sleep -Milliseconds 400 }
    }
    if (-not $healthy) { throw "Study server did not become ready. Log: $serverErr" }

    $localUrl = "http://127.0.0.1:$port/?code=$accessCode&admin=$adminCode"
    if (-not $NoBrowser) { Start-Process $localUrl }
    Write-Host 'Assumption Lens study template is running.' -ForegroundColor Green
    Write-Host "Local management URL (do not share): $localUrl" -ForegroundColor Cyan

    $lanUrl = $null
    try {
        $addresses = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop | Where-Object { $_.IPAddress -notmatch '^(127\.|169\.254\.)' -and $_.AddressState -eq 'Preferred' } | Select-Object -ExpandProperty IPAddress -Unique
        foreach ($address in $addresses) {
            $candidateUrl = "http://$($address):$port/?code=$accessCode"
            if (-not $lanUrl) { $lanUrl = $candidateUrl }
            Write-Host "LAN URL: $candidateUrl" -ForegroundColor Cyan
        }
    } catch { }

    $cloudflared = $null
    if (-not $NoTunnel) {
        try { $cloudflared = Find-Cloudflared }
        catch { Write-Host "Public link unavailable: $($_.Exception.Message)" -ForegroundColor Yellow }
    }
    if ($cloudflared) {
        $env:LAUNCHER_PID = [string]$PID
        $env:CLOUDFLARED_BIN = $cloudflared
        $env:SHARE_URL_FILE = $shareFile
        $env:PORT = [string]$port
        $tunnelProcess = Start-Process -FilePath $nodeExe -ArgumentList 'tunnel-supervisor.mjs' -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput $tunnelOut -RedirectStandardError $tunnelErr
        Write-Host 'Creating temporary public link...'
        for ($i = 0; $i -lt 45; $i++) {
            if (Test-Path -LiteralPath $shareFile) { break }
            $tunnelProcess.Refresh()
            if ($tunnelProcess.HasExited) { break }
            Start-Sleep -Seconds 1
        }
        if (Test-Path -LiteralPath $shareFile) {
            $publicBase = ([string](Get-Content -LiteralPath $shareFile -Raw)).Trim()
            if ($publicBase -match '^https://[a-zA-Z0-9-]+\.trycloudflare\.com$') {
                $publicUrl = "$publicBase/?code=$accessCode"
                Write-Host "Public URL: $publicUrl" -ForegroundColor Green
                try { Set-Clipboard -Value $publicUrl -ErrorAction Stop } catch { }
                Write-Host 'Public link copied to clipboard.'
            }
        } else { Write-Host 'Public link unavailable; local and LAN URLs still work.' -ForegroundColor Yellow }
    } elseif ($NoTunnel) { Write-Host 'Public tunnel skipped for this run.' }
    else { Write-Host 'Public link unavailable; local and LAN URLs work.' -ForegroundColor Yellow }

    if (-not $publicUrl -and $lanUrl) {
        try { Set-Clipboard -Value $lanUrl -ErrorAction Stop; Write-Host 'LAN link copied to clipboard.' } catch { }
    }

    Write-Host 'Keep this window open during the study. Closing it stops access.'
    Read-Host 'Press Enter to stop' | Out-Null
} catch {
    Write-Host "Study startup failed: $($_.Exception.Message)" -ForegroundColor Red
    Read-Host 'Press Enter to close' | Out-Null
    exit 1
} finally {
    if ($tunnelProcess -and -not $tunnelProcess.HasExited) { Stop-Process -Id $tunnelProcess.Id -Force -ErrorAction SilentlyContinue }
    if ($serverProcess -and -not $serverProcess.HasExited) { Stop-Process -Id $serverProcess.Id -Force -ErrorAction SilentlyContinue }
    if (Test-Path -LiteralPath $shareFile) { Remove-Item -LiteralPath $shareFile -Force -ErrorAction SilentlyContinue }
}

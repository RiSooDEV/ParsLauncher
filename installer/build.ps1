param(
    [switch]$SkipCompress,
    [switch]$CopyToDesktop
)

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$launcherExe = Join-Path $root "src-tauri\target\release\Pars Launcher.exe"
$launcherGz = Join-Path $PSScriptRoot "src-tauri\resources\launcher.gz"

if (-not (Test-Path $launcherExe)) {
    throw "Launcher executable not found at: $launcherExe. Please build the launcher first."
}

# Ensure the resources directory exists (git does not track empty folders)
$resourcesDir = Join-Path $PSScriptRoot "src-tauri\resources"
if (-not (Test-Path $resourcesDir)) {
    New-Item -ItemType Directory -Path $resourcesDir -Force | Out-Null
}

# Compress launcher executable into launcher.gz if not skipped or outdated
if (-not $SkipCompress -or -not (Test-Path $launcherGz)) {
    Write-Output "Compressing launcher executable to GZip ($launcherGz)..."
    $inStream = [System.IO.File]::OpenRead($launcherExe)
    $outStream = [System.IO.File]::Create($launcherGz)
    $gzStream = New-Object System.IO.Compression.GZipStream($outStream, [System.IO.Compression.CompressionLevel]::Optimal)
    $inStream.CopyTo($gzStream)
    $gzStream.Dispose()
    $outStream.Dispose()
    $inStream.Dispose()
    Write-Output "Compression complete: $((Get-Item $launcherGz).Length) bytes."
}

# Build the Web Setup Tauri application.
# The NSIS installer is the PRIMARY artifact — a WebSetup failure must never
# fail the whole pipeline. Build best-effort and continue on error.
$webSetupExe = Join-Path $PSScriptRoot "src-tauri\target\release\pars-web-setup.exe"
$out = Join-Path $PSScriptRoot "Pars Launcher WebSetup.exe"
$webSetupOk = $false
if (-not (Test-Path $webSetupExe)) {
    try {
        Write-Output "Building Pars Web Setup (Tauri)..."
        Push-Location (Join-Path $PSScriptRoot "src-tauri")
        try {
            & cargo build --release
            if ($LASTEXITCODE -ne 0) {
                Write-Output "WARNING: WebSetup cargo build failed (exit $LASTEXITCODE) — skipping WebSetup, continuing with NSIS artifacts."
            } else {
                $webSetupOk = $true
            }
        } finally {
            Pop-Location
        }
    } catch {
        Write-Output "WARNING: WebSetup build threw — skipping: $_"
    }
} else {
    $webSetupOk = $true
}

if ($webSetupOk -and (Test-Path $webSetupExe)) {
    Copy-Item -LiteralPath $webSetupExe -Destination $out -Force

    # Sign executable if code signing certificate exists
    $cert = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert | Where-Object { $_.Subject -match "Pars" } | Select-Object -First 1
    if ($cert) {
        Write-Output "Signing with certificate: $($cert.Subject)..."
        try {
            Set-AuthenticodeSignature -FilePath $out -Certificate $cert -TimestampServer "http://timestamp.digicert.com" -ErrorAction SilentlyContinue | Out-Null
        } catch {
            Set-AuthenticodeSignature -FilePath $out -Certificate $cert | Out-Null
        }
        try {
            Set-AuthenticodeSignature -FilePath $launcherExe -Certificate $cert -TimestampServer "http://timestamp.digicert.com" -ErrorAction SilentlyContinue | Out-Null
        } catch {
            Set-AuthenticodeSignature -FilePath $launcherExe -Certificate $cert | Out-Null
        }
    }

    # Update SHA256
    $hash = Get-FileHash -Algorithm SHA256 -LiteralPath $out
    $checksumPath = "$out.sha256"
    Set-Content -LiteralPath $checksumPath -Encoding ascii -Value "$($hash.Hash)  $([IO.Path]::GetFileName($out))"

    Write-Output "Built WebSetup successfully: $out"
    Write-Output "SHA-256: $($hash.Hash)"
} else {
    Write-Output "WebSetup skipped — NSIS installer remains the primary artifact."
}

if ($CopyToDesktop) {
    $desktop = [Environment]::GetFolderPath("Desktop")
    Write-Output "Copying releases to Desktop: $desktop"
    Copy-Item -LiteralPath $out -Destination (Join-Path $desktop "Pars Launcher WebSetup.exe") -Force
    Copy-Item -LiteralPath $launcherExe -Destination (Join-Path $desktop "Pars Launcher.exe") -Force
    Write-Output "Copied 'Pars Launcher WebSetup.exe' and 'Pars Launcher.exe' to Desktop."
}

# ---- Publish build outputs to the dist branch (CI only) ----
# Runs even when WebSetup failed: the NSIS installer + launcher exe are the
# canonical artifacts and must always land on the dist branch.
if ($env:GITHUB_ACTIONS -eq "true") {
    try {
        Write-Output "Publishing build outputs to 'dist' branch..."
        git config user.email "ci@parslauncher.local"
        git config user.name "ci-dist-bot"
        git fetch origin dist 2>$null
        $distRef = git rev-parse --verify "origin/dist" 2>$null
        if ($LASTEXITCODE -eq 0 -and $distRef) {
            git checkout -B dist origin/dist | Out-Null
        } else {
            git checkout -B dist | Out-Null
        }
        $nsisDir = Join-Path $root "src-tauri\target\release\bundle\nsis"
        $nsisSetup = Get-ChildItem $nsisDir -Filter "*-setup.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($nsisSetup) {
            Copy-Item -LiteralPath $nsisSetup.FullName -Destination "Pars-Launcher-latest-x64-setup.exe" -Force
            Copy-Item -LiteralPath $launcherExe -Destination "Pars-Launcher-latest.exe" -Force
            if ($webSetupOk -and (Test-Path $out)) {
                Copy-Item -LiteralPath $out -Destination "Pars-Launcher-WebSetup-latest.exe" -Force
                Copy-Item -LiteralPath "$out.sha256" -Destination "Pars-Launcher-WebSetup-latest.exe.sha256" -Force
            }
            # Clean up old diagnostic scratch files if present
            Get-ChildItem -File -Filter "diag-*.txt" -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
            Get-ChildItem -File -Filter "tauri-build-log*.txt" -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
            git add -A
            git commit -m "dist: Pars Launcher v3.0.0 Sakura build artifacts [skip ci]" | Out-Null
            git push origin dist
            Write-Output "dist branch updated with latest build artifacts."
        } else {
            Write-Output "No NSIS setup exe found; dist publish skipped."
        }
    } catch {
        Write-Output "dist publish skipped: $_"
    }
}

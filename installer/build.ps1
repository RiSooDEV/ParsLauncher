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

# ---- Publish build outputs to the dist branch (CI only) ----
# NOTE: the repo .gitignore excludes *.exe, so the copy step below uses
# `git add -f` and a SEPARATE git worktree (never checking out dist inside
# the build tree, which previously raced with the freshly built artifacts
# and silently dropped them).
if ($env:GITHUB_ACTIONS -eq "true") {
    try {
        Write-Output "Publishing build outputs to 'dist' branch..."
        $nsisDir = Join-Path $root "src-tauri\target\release\bundle\nsis"
        $nsisSetup = Get-ChildItem $nsisDir -Filter "*-setup.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $nsisSetup) {
            Write-Output "No NSIS setup exe found; dist publish skipped."
        } else {
            # Versioned + latest names (version parsed from the NSIS filename
            # which Tauri names as "Pars Launcher_<version>_x64-setup.exe").
            $ver = "0.0.0"
            if ($nsisSetup.Name -match '_([0-9]+\.[0-9]+\.[0-9]+)_') {
                $ver = $Matches[1]
            }
            git config user.email "ci@parslauncher.local"
            git config user.name "ci-dist-bot"
            git fetch origin dist 2>$null
            $distRef = git rev-parse --verify "origin/dist" 2>$null
            if (-not ($LASTEXITCODE -eq 0 -and $distRef)) {
                $distRef = (git rev-parse HEAD)
            }
            $wt = Join-Path $env:RUNNER_TEMP "dist-wt"
            if (Test-Path $wt) {
                git worktree remove --force $wt 2>$null | Out-Null
            }
            git worktree add --detach $wt $distRef | Out-Null
            Copy-Item -LiteralPath $nsisSetup.FullName -Destination (Join-Path $wt "Pars-Launcher-latest-x64-setup.exe") -Force
            Copy-Item -LiteralPath $nsisSetup.FullName -Destination (Join-Path $wt "Pars-Launcher-$ver-x64-setup.exe") -Force
            Copy-Item -LiteralPath $launcherExe -Destination (Join-Path $wt "Pars-Launcher-latest.exe") -Force
            if ($webSetupOk -and (Test-Path $out)) {
                Copy-Item -LiteralPath $out -Destination (Join-Path $wt "Pars-Launcher-WebSetup-latest.exe") -Force
                Copy-Item -LiteralPath "$out.sha256" -Destination (Join-Path $wt "Pars-Launcher-WebSetup-latest.exe.sha256") -Force
            }
            # Clean up old diagnostic scratch files from previous runs
            Get-ChildItem -File -Filter "diag-*.txt" -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
            Get-ChildItem -File -Filter "tauri-build-log*.txt" -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
            Push-Location $wt
            try {
                git add -f "Pars-Launcher-latest-x64-setup.exe" "Pars-Launcher-$ver-x64-setup.exe" "Pars-Launcher-latest.exe" "Pars-Launcher-WebSetup-latest.exe" 2>$null
                git commit -m "dist: Pars Launcher v$ver build artifacts [skip ci]" 2>$null | Out-Null
                if ($LASTEXITCODE -ne 0) {
                    Write-Output "dist: nothing new to commit; pushing anyway."
                }
                git push origin "HEAD:dist"
                if ($LASTEXITCODE -eq 0) {
                    Write-Output "dist branch updated with v$ver build artifacts."
                } else {
                    Write-Output "dist push failed with exit code $LASTEXITCODE."
                }
            } finally {
                Pop-Location
            }
            git worktree remove --force $wt 2>$null | Out-Null
        }
    } catch {
        Write-Output "dist publish skipped: $_"
    }
}

# Always exit 0 — the NSIS installer is the primary artifact and the CI
# pipeline must reach Collect outputs / Upload artifacts even when the
# optional WebSetup build or the dist push failed. Without this, a stale
# non-zero $LASTEXITCODE from the last native command (git/cargo) would
# fail the whole step.
exit 0

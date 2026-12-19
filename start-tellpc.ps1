# Starts everything TellPC needs on this PC, each in its own window:
#   1. the relay (port 8787)
#   2. an ngrok tunnel, so your phone can reach the relay over HTTPS
#   3. the bridge (tray icon)
# Your tunnel domain goes in tellpc.local.json next to this script (not committed):
#   { "ngrokDomain": "your-domain.ngrok-free.dev" }
# Run:  powershell -ExecutionPolicy Bypass -File .\start-tellpc.ps1
# To stop: Quit in the tray, then close the relay and ngrok windows.

$root = $PSScriptRoot
$localFile = Join-Path $root "tellpc.local.json"
$local = if (Test-Path $localFile) { Get-Content $localFile -Raw | ConvertFrom-Json } else { $null }
$domain = $local.ngrokDomain
$ngrok = if ($local.ngrokPath) { $local.ngrokPath } else { (Get-Command ngrok -ErrorAction SilentlyContinue).Source }

function Test-Relay {
  try { (Invoke-WebRequest http://127.0.0.1:8787/health -UseBasicParsing -TimeoutSec 2).Content -eq "ok" } catch { $false }
}

if (Test-Relay) {
  Write-Host "Relay is already running."
} else {
  Write-Host "Starting the relay..."
  Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location '$root'; node relay/server.mjs" -WindowStyle Minimized
  foreach ($i in 1..20) { if (Test-Relay) { break }; Start-Sleep -Milliseconds 300 }
}

$tunnel = try { (Invoke-RestMethod http://127.0.0.1:4040/api/tunnels -TimeoutSec 2).tunnels } catch { $null }
if ($tunnel) {
  Write-Host "ngrok tunnel is already running."
} elseif (-not $domain) {
  Write-Host "No ngrokDomain in tellpc.local.json, so no tunnel was started. The phone app works on this PC at http://localhost:8787."
} elseif (-not $ngrok) {
  Write-Host "ngrok wasn't found. Install it, or set ngrokPath in tellpc.local.json."
} else {
  Write-Host "Starting the ngrok tunnel for $domain..."
  Start-Process $ngrok -ArgumentList "http", "--url=$domain", "8787"
}

Write-Host "Starting the bridge (look for the TellPC icon in the tray)..."
Start-Process "$root\bridge\node_modules\electron\dist\electron.exe" -ArgumentList "`"$root\bridge`"" -WorkingDirectory "$root\bridge"

# Finishes a launch from plain wallets (a Safe uses contracts\scripts\timelock-accept.js instead).
#
#   .\after-launch.ps1 pause      guardian wallet: pause the Wells, Credit Lines and Basket Program
#   .\after-launch.ps1 schedule   admin wallet: schedule the ownership handoff
#   .\after-launch.ps1 execute    admin wallet: finish it, 48 hours after scheduling
#
# The private key is asked for with hidden input and cleared when the script ends.
param([Parameter(Mandatory)][ValidateSet("pause", "schedule", "execute")][string]$Step)

$wallet = if ($Step -eq "pause") { "GUARDIAN" } else { "ADMIN" }
try {
  $secure = Read-Host "Paste the $wallet private key (hidden; right-click or Ctrl+Shift+V to paste)" -AsSecureString
  $env:SIGNER_PRIVATE_KEY = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)) -replace '\s', ''
  node (Join-Path $PSScriptRoot "contracts\scripts\after-launch.js") $Step
} finally {
  Remove-Item env:SIGNER_PRIVATE_KEY -ErrorAction SilentlyContinue
}

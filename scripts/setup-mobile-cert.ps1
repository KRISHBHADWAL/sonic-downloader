$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$tlsDirectory = Join-Path $repoRoot '.local-tls'
$openssl = Get-Command openssl -ErrorAction SilentlyContinue
if (-not $openssl) {
  throw 'OpenSSL is required to create the local HTTPS certificate. Install OpenSSL, reopen PowerShell, and run npm run mobile:setup again.'
}
$opensslConfig = Join-Path (Split-Path -Parent (Split-Path -Parent $openssl.Source)) 'ssl\openssl.cnf'
if (Test-Path -LiteralPath $opensslConfig) {
  $env:OPENSSL_CONF = $opensslConfig
}

$route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue |
  Sort-Object RouteMetric, InterfaceMetric |
  Select-Object -First 1
$addresses = @()
if ($route) {
  $addresses = @(Get-NetIPAddress -InterfaceIndex $route.InterfaceIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue)
}
$lanAddress = $addresses |
  Where-Object { $_.IPAddress -match '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)' } |
  Select-Object -First 1 -ExpandProperty IPAddress
if (-not $lanAddress) {
  $lanAddress = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.InterfaceOperationalStatus -eq 'Up' -and $_.IPAddress -match '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)' } |
    Select-Object -First 1 -ExpandProperty IPAddress
}
if (-not $lanAddress) {
  throw 'No private Wi-Fi/LAN IPv4 address was found. Connect this computer and phone to the same Wi-Fi, then retry.'
}

New-Item -ItemType Directory -Force -Path $tlsDirectory | Out-Null
$caKey = Join-Path $tlsDirectory 'sonic-mobile-ca.key.pem'
$caCert = Join-Path $tlsDirectory 'sonic-mobile-ca.crt'
$caCertForPhone = Join-Path $tlsDirectory 'sonic-mobile-ca.cer'
$serverKey = Join-Path $tlsDirectory 'sonic-mobile-server.key.pem'
$serverCsr = Join-Path $tlsDirectory 'sonic-mobile-server.csr.pem'
$serverCert = Join-Path $tlsDirectory 'sonic-mobile-server.crt'
$extensions = Join-Path $tlsDirectory 'sonic-mobile-server.ext'

if (-not (Test-Path -LiteralPath $caKey) -or -not (Test-Path -LiteralPath $caCert)) {
  & $openssl.Source req -x509 -newkey rsa:3072 -sha256 -days 3650 -nodes `
    -keyout $caKey -out $caCert -subj '/CN=SONIC Local Mobile Root CA' `
    -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' `
    -addext 'keyUsage=critical,keyCertSign,cRLSign' `
    -addext 'subjectKeyIdentifier=hash'
  if ($LASTEXITCODE -ne 0) { throw 'Could not create the local certificate authority.' }
}
Copy-Item -LiteralPath $caCert -Destination $caCertForPhone -Force

& $openssl.Source req -new -newkey rsa:2048 -nodes `
  -keyout $serverKey -out $serverCsr -subj "/CN=$lanAddress"
if ($LASTEXITCODE -ne 0) { throw 'Could not create the local HTTPS server key.' }

@(
  'basicConstraints=critical,CA:FALSE'
  'keyUsage=critical,digitalSignature,keyEncipherment'
  'extendedKeyUsage=serverAuth'
  "subjectAltName=IP:$lanAddress,IP:127.0.0.1,DNS:localhost"
  'subjectKeyIdentifier=hash'
  'authorityKeyIdentifier=keyid,issuer'
) | Set-Content -LiteralPath $extensions -Encoding Ascii

& $openssl.Source x509 -req -in $serverCsr -CA $caCert -CAkey $caKey `
  -CAcreateserial -out $serverCert -days 397 -sha256 -extfile $extensions
if ($LASTEXITCODE -ne 0) { throw 'Could not sign the local HTTPS certificate.' }

Set-Content -LiteralPath (Join-Path $tlsDirectory 'sonic-mobile-ip.txt') -Value $lanAddress -NoNewline -Encoding Ascii
Write-Host ''
Write-Host 'Local HTTPS certificate created.' -ForegroundColor Cyan
Write-Host "Phone address: https://$lanAddress`:5173"
Write-Host "Install and trust this public CA certificate on your phone first: $caCertForPhone"
Write-Host 'Keep sonic-mobile-ca.key.pem private. It must not be copied to the phone or committed.' -ForegroundColor Yellow

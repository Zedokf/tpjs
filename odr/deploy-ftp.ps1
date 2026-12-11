# Depose le script ODR sur ton hebergement par FTP.
# Lancement (PowerShell) :
#   irm https://raw.githubusercontent.com/Zedokf/tpjs/main/odr/deploy-ftp.ps1 | iex
# Les identifiants sont demandes a chaque fois et ne sont enregistres nulle part.

$ErrorActionPreference = 'Stop'
$src  = 'https://raw.githubusercontent.com/Zedokf/tpjs/main/odr/odr-orange-auto.user.js'
$name = 'odr-orange-auto.user.js'

Write-Host "`n=== Deploiement du script ODR par FTP ===`n" -ForegroundColor Cyan

$ftpHost = Read-Host "Serveur FTP (Entree = sendfiles.concessius.fr)"
if (-not $ftpHost) { $ftpHost = 'sendfiles.concessius.fr' }
$dir = Read-Host "Dossier du site sur le FTP (Entree = sendfiles.concessius.fr)"
if (-not $dir) { $dir = 'sendfiles.concessius.fr' }
$site = Read-Host "Adresse du site (Entree = https://sendfiles.concessius.fr)"
if (-not $site) { $site = 'https://sendfiles.concessius.fr' }
$user = Read-Host "Identifiant FTP"
$sec  = Read-Host "Mot de passe FTP" -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
$pass = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)

$tmp = Join-Path $env:TEMP $name
Write-Host "`nTelechargement de la derniere version du script..."
Invoke-WebRequest -Uri $src -OutFile $tmp -UseBasicParsing

$cfg = Join-Path $env:TEMP 'odr-ftp.cfg'
# Les identifiants passent par un fichier temporaire (pas sur la ligne de commande), supprime juste apres
Set-Content -Path $cfg -Value ('user = "' + ($user + ':' + $pass).Replace('\', '\\').Replace('"', '\"') + '"') -Encoding ASCII
$url = "ftp://$ftpHost/$($dir.Trim('/'))/"

try {
  Write-Host "Envoi en FTP chiffre (TLS)..."
  & curl.exe --config $cfg --ssl-reqd --fail -sS -T $tmp $url
  $ok = ($LASTEXITCODE -eq 0)
  if (-not $ok) {
    $r = Read-Host "Echec en chiffre. Reessayer en FTP non chiffre (mot de passe visible sur le reseau) ? o/n"
    if ($r -eq 'o') { & curl.exe --config $cfg --fail -sS -T $tmp $url; $ok = ($LASTEXITCODE -eq 0) }
  }
} finally {
  Remove-Item $cfg -Force -ErrorAction SilentlyContinue
  $pass = $null
}

if (-not $ok) { Write-Host "`nEchec de l'envoi. Verifie l'identifiant, le mot de passe et le dossier." -ForegroundColor Red; return }

$check = "$($site.TrimEnd('/'))/$name"
try {
  $res = Invoke-WebRequest -Uri $check -UseBasicParsing
  if ($res.StatusCode -eq 200) {
    Write-Host "`nOK ! Le script est en ligne : $check" -ForegroundColor Green
    Write-Host "Ouvre ce lien avec Tampermonkey actif pour l'installer."
  }
} catch {
  Write-Host "`nFichier envoye, mais $check ne repond pas encore ($($_.Exception.Message))." -ForegroundColor Yellow
  Write-Host "Le dossier '$dir' n'est peut-etre pas celui du site : verifie dans Plesk."
}

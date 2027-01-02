// Asks Windows about itself through the PowerShell that comes with it. The scripts only read,
// and none of them needs an administrator. What Windows keeps to itself is missing in the answer.
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { cleanEnv } from "../engine.mjs";

const START = `$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
$given = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:GIVEN)) | ConvertFrom-Json
function Read-Fact([scriptblock]$script) { try { & $script } catch { $null } }
function Read-Value($key, $name) { Read-Fact { (Get-ItemProperty -LiteralPath "Registry::$key" -Name $name).$name } }
$answer = [ordered]@{}
`;

/**
 * Runs one of the scripts below, which finds `given` in $given and fills $answer.
 * The input never becomes part of the script, so nothing in it can run.
 */
export async function askWindows(script, given = {}, { signal, timeout = 90_000 } = {}) {
  const { stdout } = await promisify(execFile)(
    path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `${START}${script}\nConvertTo-Json -Compress -Depth 6 $answer`,
    ],
    {
      env: { ...cleanEnv(process.env), GIVEN: Buffer.from(JSON.stringify(given)).toString("base64") },
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
      timeout,
      signal,
    },
  );
  return JSON.parse(stdout);
}

/** Who may change a file or folder. Counts everybody who can sign in, and the account of the app. */
const ACCESS = `$ordinary = @("S-1-1-0", "S-1-5-4", "S-1-5-11", "S-1-5-32-545", [Security.Principal.WindowsIdentity]::GetCurrent().User.Value)
function Test-Open($place, $rights = 0x500C0002) {
  $can = 0; $cannot = 0
  foreach ($rule in (Get-Item -LiteralPath $place -Force).GetAccessControl("Access").GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    if ($ordinary -notcontains $rule.IdentityReference.Value -or ([int]$rule.PropagationFlags -band 2)) { continue }
    if ("$($rule.AccessControlType)" -eq "Allow") { $can = $can -bor [int]$rule.FileSystemRights } else { $cannot = $cannot -bor [int]$rule.FileSystemRights }
  }
  [bool]($can -band (-bnot $cannot) -band $rights)
}
# Without quotes, Windows tries C:\\Program.exe before "C:\\Program Files\\…". Could somebody put it there?
function Test-Shorter($program) {
  for ($at = $program.IndexOf(" "); $at -gt 0; $at = $program.IndexOf(" ", $at + 1)) {
    if (Read-Fact { Test-Open (Split-Path $program.Substring(0, $at)) }) { return $true }
  }
  $false
}
function Find-Program($command) {
  $line = [Environment]::ExpandEnvironmentVariables("$command").Trim() -replace "^\\\\\\?\\?\\\\", "" -replace "^\\\\SystemRoot", $env:SystemRoot
  if ($line -match '^"([^"]+)"') { return $matches[1] }
  if ($line -match "^(.+?\\.(?:exe|com|bat|cmd|ps1|vbs|js|sys))(?=\\s|$)") { return $matches[1] }
  $line.Split(" ")[0]
}
`;

/** Everything check_windows looks at. `areas` in $given says which parts are wanted. */
export const FACTS = `${ACCESS}
$machine = "HKEY_LOCAL_MACHINE"
$system = "$machine\\SYSTEM\\CurrentControlSet"
$now = "$machine\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion"
$policies = "$machine\\SOFTWARE\\Policies\\Microsoft"
# The class Win32_OperatingSystem knows this too, but can take ten seconds to answer.
$answer.system = @{
  name = Read-Value $now ProductName; kind = Read-Value "$system\\Control\\ProductOptions" ProductType
  edition = Read-Value $now EditionID; release = Read-Value $now DisplayVersion
  build = [int](Read-Value $now CurrentBuildNumber); patch = Read-Value $now UBR
}
function Test-Feature($name) { Read-Fact { (Get-CimInstance Win32_OptionalFeature -Filter "Name = '$name'").InstallState -eq 1 } }

if ($given.areas -contains "protection") {
  $answer.firewall = Read-Fact { @{ list = @(Get-NetFirewallProfile -PolicyStore ActiveStore | ForEach-Object { @{ name = $_.Name; on = "$($_.Enabled)" -eq "True"; inbound = "$($_.DefaultInboundAction)" } }) } }
  $answer.antivirus = Read-Fact { @{ list = @(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct | ForEach-Object { @{ name = $_.displayName; state = [int]$_.productState } }) } }
  $answer.defender = Read-Fact { $d = Get-MpComputerStatus; @{ mode = "$($d.AMRunningMode)"; live = $d.RealTimeProtectionEnabled; days = [int]$d.AntivirusSignatureAge; tamper = $d.IsTamperProtected } }
  $answer.updated = Read-Fact { (Get-HotFix | Where-Object InstalledOn | Sort-Object InstalledOn | Select-Object -Last 1).InstalledOn.ToString("yyyy-MM-dd") }
  $answer.bitlocker = Read-Fact { [int](New-Object -ComObject Shell.Application).NameSpace($env:SystemDrive).Self.ExtendedProperty("System.Volume.BitLockerProtection") }
  $answer.secureBoot = Read-Value "$system\\Control\\SecureBoot\\State" UEFISecureBootEnabled
}
if ($given.areas -contains "accounts") {
  $uac = "$machine\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System"
  $answer.uac = @{ on = Read-Value $uac EnableLUA; asks = Read-Value $uac ConsentPromptBehaviorAdmin; dimmed = Read-Value $uac PromptOnSecureDesktop }
  $answer.autoLogon = @{ on = "$(Read-Value "$now\\Winlogon" AutoAdminLogon)" -eq "1"; hasPassword = [bool](Read-Value "$now\\Winlogon" DefaultPassword) }
  $answer.users = Read-Fact { @{ list = @(Get-LocalUser | ForEach-Object { @{ id = [int]("$($_.SID)".Split("-")[-1]); on = $_.Enabled; password = $_.PasswordRequired } }) } }
  $lsa = "$system\\Control\\Lsa"
  $answer.lsa = @{ shielded = Read-Value $lsa RunAsPPL; blank = Read-Value $lsa LimitBlankPasswordUse; old = Read-Value $lsa LmCompatibilityLevel }
  $answer.wdigest = Read-Value "$system\\Control\\SecurityProviders\\WDigest" UseLogonCredential
  $answer.setupFiles = @("Panther\\Unattend.xml", "Panther\\Unattend\\Unattend.xml", "System32\\Sysprep\\unattend.xml", "System32\\Sysprep\\sysprep.xml" | ForEach-Object { Join-Path $env:SystemRoot $_ } | Where-Object {
      $file = $_
      Read-Fact { (Test-Path -LiteralPath $file) -and ([IO.File]::ReadAllText($file) -match "<Password>\\s*<Value>(?!\\*SENSITIVE)[^<]") }
    })
}
if ($given.areas -contains "network") {
  $answer.smb1 = @{ server = Test-Feature SMB1Protocol-Server; client = Test-Feature SMB1Protocol-Client }
  $answer.signing = Read-Value "$system\\Services\\LanmanServer\\Parameters" RequireSecuritySignature
  $answer.multicast = Read-Value "$policies\\Windows NT\\DNSClient" EnableMulticast
  $answer.remoteDesktop = @{ off = Read-Value "$system\\Control\\Terminal Server" fDenyTSConnections; signsIn = Read-Value "$system\\Control\\Terminal Server\\WinStations\\RDP-Tcp" UserAuthentication }
  $answer.remoteShell = Read-Fact { "$((Get-Service WinRM).Status)" -eq "Running" }
  $answer.shares = Read-Fact { @{ list = @(Get-CimInstance Win32_Share -Filter "Type = 0" | ForEach-Object { @{ name = $_.Name; path = $_.Path } }) } }
  $answer.networks = Read-Fact { @{ list = @(Get-NetConnectionProfile | ForEach-Object { "$($_.NetworkCategory)" }) } }
}
if ($given.areas -contains "programs") {
  $answer.services = Read-Fact { @{ list = @(Get-CimInstance Win32_Service | Where-Object PathName | ForEach-Object {
      $program = Find-Program $_.PathName
      if ($program -like "$env:SystemRoot\\*") { return }
      @{
        name = $_.Name; runs = $_.PathName; as = $_.StartName; program = $program
        open = Read-Fact { Test-Open $program }; folder = Read-Fact { Test-Open (Split-Path $program) }
        bare = $_.PathName.Trim()[0] -ne '"' -and (Test-Shorter $program)
      }
    }) } }
  $answer.path = @([Environment]::GetEnvironmentVariable("Path", "Machine").Split(";") | Where-Object { $_.Trim() } | ForEach-Object {
      $place = [Environment]::ExpandEnvironmentVariables($_.Trim().Trim('"'))
      $above = $place
      while ($above -and -not (Test-Path -LiteralPath $above)) { $above = Split-Path $above }
      @{ place = $place; exists = $above -eq $place; open = Read-Fact { Test-Open $above $(if ($above -eq $place) { 0x500C0002 } else { 0x500C0004 }) } }
    })
  $answer.jobs = Read-Fact { @{ list = @(Get-ScheduledTask | Where-Object { $_.TaskPath -notlike "\\Microsoft\\*" -and ("$($_.Principal.RunLevel)" -eq "Highest" -or @("SYSTEM", "S-1-5-18") -contains $_.Principal.UserId) } | ForEach-Object {
      foreach ($action in $_.Actions) { if ($action.Execute) {
        $program = Find-Program $action.Execute
        @{ name = $_.TaskName; program = $program; open = Read-Fact { (Test-Open $program) -or (Test-Open (Split-Path $program)) } }
      } }
    }) } }
  $answer.installer = @("HKEY_LOCAL_MACHINE", "HKEY_CURRENT_USER" | ForEach-Object { Read-Value "$_\\SOFTWARE\\Policies\\Microsoft\\Windows\\Installer" AlwaysInstallElevated })
  $answer.oldShell = Test-Feature MicrosoftWindowsPowerShellV2Root
}
if ($given.areas -contains "startup") {
  $shell = New-Object -ComObject WScript.Shell
  $entries = @(foreach ($root in "HKEY_LOCAL_MACHINE", "HKEY_CURRENT_USER") { foreach ($key in "SOFTWARE\\Microsoft", "SOFTWARE\\WOW6432Node\\Microsoft") { foreach ($once in "Run", "RunOnce") {
        $item = Read-Fact { Get-Item -LiteralPath "Registry::$root\\$key\\Windows\\CurrentVersion\\$once" }
        if ($item) { foreach ($name in $item.GetValueNames()) { @{ name = $name; runs = "$($item.GetValue($name))"; for = if ($root -like "*MACHINE") { "everybody" } else { "you" } } } }
      } } })
  $entries += @(foreach ($place in @("CommonStartup", "everybody"), @("Startup", "you")) {
      Get-ChildItem -LiteralPath ([Environment]::GetFolderPath($place[0])) -File -ErrorAction SilentlyContinue | Where-Object Name -ne "desktop.ini" | ForEach-Object {
        $target = if ($_.Extension -eq ".lnk") { $shell.CreateShortcut($_.FullName).TargetPath } else { $_.FullName }
        @{ name = $_.BaseName; runs = "\`"$target\`""; for = $place[1] }
      }
    })
  foreach ($entry in $entries) {
    $entry.program = Find-Program $entry.runs
    if (-not [IO.Path]::IsPathRooted($entry.program)) { $entry.program = Read-Fact { (Get-Command $entry.program -CommandType Application | Select-Object -First 1).Source } }
    $entry.exists = [bool]$entry.program -and (Test-Path -LiteralPath $entry.program)
    if (-not $entry.exists) { continue }
    $entry.open = Read-Fact { Test-Open $entry.program }
    $signature = Read-Fact { Get-AuthenticodeSignature -LiteralPath $entry.program }
    $entry.signature = "$($signature.Status)"; $entry.by = $signature.SignerCertificate.Subject
  }
  $answer.startup = @($entries)
}`;

/** Who waits for connections. The driver knows the programs behind the numbers. */
export const LISTENERS = `$answer.list = @(
  Get-NetTCPConnection -State Listen | ForEach-Object { @{ kind = "TCP"; port = [int]$_.LocalPort; address = "$($_.LocalAddress)"; id = [int]$_.OwningProcess } }
  Get-NetUDPEndpoint | ForEach-Object { @{ kind = "UDP"; port = [int]$_.LocalPort; address = "$($_.LocalAddress)"; id = [int]$_.OwningProcess } }
)
$answer.services = @(Get-CimInstance Win32_Service -Filter "ProcessId > 0" -Property Name, ProcessId | ForEach-Object { @{ id = [int]$_.ProcessId; name = $_.Name } })
$answer.reserved = @(& "$env:SystemRoot\\System32\\netsh.exe" int ipv4 show excludedportrange protocol=tcp | ForEach-Object { if ($_ -match "^\\s*(\\d+)\\s+(\\d+)\\s*(\\*?)\\s*$") { @{ from = [int]$matches[1]; to = [int]$matches[2]; byHand = $matches[3] -eq "*" } } })`;

/** Who signed files, and what they call themselves. */
export const SIGNATURES = `$answer.files = @(foreach ($file in $given.files) {
    $s = Read-Fact { Get-AuthenticodeSignature -LiteralPath $file }; $c = $s.SignerCertificate
    $about = Read-Fact { (Get-Item -LiteralPath $file).VersionInfo }
    @{
      file = $file; status = "$($s.Status)"; kind = "$($s.SignatureType)"; system = $s.IsOSBinary
      by = $c.Subject; issuer = $c.Issuer; until = "$(if ($c) { $c.NotAfter.ToString("yyyy-MM-dd") })"; print = $c.Thumbprint; stamped = [bool]$s.TimeStamperCertificate
      company = $about.CompanyName; product = $about.ProductName; version = $about.FileVersion; was = $about.OriginalFilename
    }
  })`;

/** Events, grouped by what they are. One message per group is enough, since Windows is slow at writing them out. */
export const EVENTS = `$filter = @{ StartTime = [DateTime]::Parse($given.since, [Globalization.CultureInfo]::InvariantCulture) }
if ($given.file) { $filter.Path = $given.file } else { $filter.LogName = $given.log }
if ($given.ids) { $filter.Id = [int[]]$given.ids } elseif (-not $given.all) { $filter.Level = 1, 2, 3 }
$events = @()
try { $events = @(Get-WinEvent -FilterHashtable $filter -MaxEvents $given.most) }
catch {
  $why = "$($_.FullyQualifiedErrorId)"
  if ($why -like "LogInfoUnavailable*" -or $_.Exception -is [UnauthorizedAccessException]) { $answer.closed = $true }
  elseif ($why -notlike "NoMatchingEventsFound*") { $answer.problem = "$($_.Exception.Message)" }
}
$answer.count = $events.Count
$answer.groups = @($events | Group-Object { "$($_.Id) $($_.ProviderName)" } | Sort-Object Count -Descending | Select-Object -First 60 | ForEach-Object {
    $one = $_.Group[0]
    @{
      id = $one.Id; from = $one.ProviderName; level = [int]$one.Level; count = $_.Count
      last = $one.TimeCreated.ToString("yyyy-MM-dd HH:mm:ss"); first = $_.Group[-1].TimeCreated.ToString("yyyy-MM-dd HH:mm:ss")
      says = Read-Fact { $one.Message.Substring(0, [Math]::Min(700, $one.Message.Length)) }
      values = @($_.Group | Select-Object -First 300 | ForEach-Object { , @($_.Properties | ForEach-Object { $text = "$($_.Value)"; $text.Substring(0, [Math]::Min(300, $text.Length)) }) })
    }
  })`;

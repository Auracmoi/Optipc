# OptiPC 0.3.0 - analyse approfondie (LECTURE SEULE)
# -------------------------------------------------------------------------
# Ce script ne modifie rien sur le PC et n'envoie rien sur Internet.
# Il lit : temps de démarrage, matériel, santé du disque, journaux d'erreurs,
# programmes au démarrage, état de l'antivirus et des réglages.
# Il écrit le résultat dans le fichier « OptiPC-analyse.json » sur le Bureau.
# Ce fichier contient des noms de programmes et des chemins de fichiers
# (dont votre nom d'utilisateur Windows), aucun mot de passe.
#
# Lancement : clic droit sur Démarrer > « Terminal (administrateur) », puis :
#   powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\Downloads\analyse-approfondie.ps1"
# (adaptez le chemin si le fichier est ailleurs).
#
# Fichier généré par scripts/build-analysis-script.js : ne pas modifier à la main.
# -------------------------------------------------------------------------
param([string]$OutFile = '')
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
function Out-Json($Value) { ConvertTo-Json -InputObject $Value -Depth 6 -Compress }
$results = [ordered]@{ tool = 'OptiPC 0.3.0'; createdAt = (Get-Date).ToUniversalTime().ToString('o') }

# ===== 1/7 : Système =====
Write-Host '[1/7] Système...'
$OptArgs = '{}' | ConvertFrom-Json
try {
  $json = & {
    $os = Get-CimInstance Win32_OperatingSystem
    $c = Get-CimInstance Win32_Processor | Select-Object -First 1
    $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    Out-Json @{ os = [string]$os.Caption; build = [string]$os.BuildNumber; uptimeHours = [math]::Round(((Get-Date) - $os.LastBootUpTime).TotalHours, 1); ramGB = [math]::Round([double]$os.TotalVisibleMemorySize / 1MB, 1); freeRamGB = [math]::Round([double]$os.FreePhysicalMemory / 1MB, 1); cpuLoad = [int]$c.LoadPercentage; admin = $admin }
  }
  $results['system'] = ((@($json) -join '') | ConvertFrom-Json)
} catch {
  $results['system'] = @{ error = [string]$_.Exception.Message }
  Write-Host '    Système : lecture impossible (' $_.Exception.Message ')' -ForegroundColor Yellow
}

# ===== 2/7 : Démarrage =====
Write-Host '[2/7] Démarrage...'
$OptArgs = '{}' | ConvertFrom-Json
try {
  $json = & {
    $log = 'Microsoft-Windows-Diagnostics-Performance/Operational'
    # Renvoie les événements et indique si Windows a refusé l'accès (sans variable partagée entre portées).
    function Read-Perf($filter, $max) {
      try { return @{ ev = @(Get-WinEvent -FilterHashtable $filter -MaxEvents $max -ErrorAction Stop); denied = $false } }
      catch { return @{ ev = @(); denied = ($_.Exception -is [System.UnauthorizedAccessException] -or "$($_.Exception.Message)" -match 'unauthori|non autoris|denied|refus') } }
    }
    # Deux lectures séparées : les coupables (nombreux) ne doivent pas évincer l'historique des démarrages.
    $boots = Read-Perf @{ LogName = $log; Id = 100 } 60
    $culprits = Read-Perf @{ LogName = $log; Id = 101,102,103,106,109; StartTime = (Get-Date).AddDays(-30) } 300
    $denied = [bool]($boots.denied -or $culprits.denied)
    $events = @($boots.ev) + @($culprits.ev)
    $keep = @('BootTime','MainPathBootTime','BootPostBootTime','Name','FriendlyName','TotalTime','DegradationTime')
    $out = New-Object System.Collections.ArrayList
    foreach ($e in $events) {
      $d = @{}
      foreach ($n in ([xml]$e.ToXml()).Event.EventData.Data) {
        if ($keep -contains $n.Name) { $d[$n.Name] = [string]$n.InnerText }
      }
      [void]$out.Add(@{ id = $e.Id; time = $e.TimeCreated.ToUniversalTime().ToString('o'); data = $d })
    }
    $fast = $null
    try { $fast = [int](Get-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Power' -Name HiberbootEnabled -ErrorAction Stop).HiberbootEnabled } catch {}
    Out-Json @{ denied = $denied; fastStartup = $fast; events = @($out) }
  }
  $results['boot'] = ((@($json) -join '') | ConvertFrom-Json)
} catch {
  $results['boot'] = @{ error = [string]$_.Exception.Message }
  Write-Host '    Démarrage : lecture impossible (' $_.Exception.Message ')' -ForegroundColor Yellow
}

# ===== 3/7 : Matériel =====
Write-Host '[3/7] Matériel...'
$OptArgs = '{}' | ConvertFrom-Json
try {
  $json = & {
    $r = @{}
    $mem = New-Object System.Collections.ArrayList
    foreach ($m in @(Get-CimInstance Win32_PhysicalMemory)) {
      [void]$mem.Add(@{ capacity = [double]$m.Capacity; speed = [int]$m.Speed; configured = [int]$m.ConfiguredClockSpeed; slot = [string]$m.DeviceLocator; maker = ([string]$m.Manufacturer).Trim(); part = ([string]$m.PartNumber).Trim(); formFactor = [int]$m.FormFactor })
    }
    $r.memory = @($mem)
    $r.memorySlots = (@(Get-CimInstance Win32_PhysicalMemoryArray | Where-Object { $_.Use -eq 3 }) | Measure-Object -Property MemoryDevices -Sum).Sum
    $c = Get-CimInstance Win32_Processor | Select-Object -First 1
    $r.cpu = @{ name = ([string]$c.Name).Trim(); maxMHz = [int]$c.MaxClockSpeed; cores = [int]$c.NumberOfCores; threads = [int]$c.NumberOfLogicalProcessors }
    $cs = Get-CimInstance Win32_ComputerSystem
    $r.mobile = ([int]$cs.PCSystemType -eq 2)
    $b = @(Get-CimInstance Win32_Battery)
    $r.battery = @{ present = ($b.Count -gt 0); onBattery = ($b.Count -gt 0 -and [int]$b[0].BatteryStatus -eq 1) }
    $sys = $null
    try { $sys = [string](Get-Partition -DriveLetter $env:SystemDrive.Substring(0,1) -ErrorAction Stop).DiskNumber } catch {}
    $disks = New-Object System.Collections.ArrayList
    try {
      foreach ($d in @(Get-PhysicalDisk -ErrorAction Stop)) {
        $rc = $null
        try { $rc = $d | Get-StorageReliabilityCounter -ErrorAction Stop } catch {}
        [void]$disks.Add(@{ id = [string]$d.DeviceId; name = [string]$d.FriendlyName; media = [string]$d.MediaType; bus = [string]$d.BusType; health = [string]$d.HealthStatus; size = [double]$d.Size; system = ($null -ne $sys -and [string]$d.DeviceId -eq $sys); wear = $rc.Wear; temperature = $rc.Temperature; readErrors = $rc.ReadErrorsUncorrected; writeErrors = $rc.WriteErrorsUncorrected; hours = $rc.PowerOnHours })
      }
    } catch {}
    $r.disks = @($disks)
    $r.trimDisabled = $null
    try {
      $t = (fsutil behavior query DisableDeleteNotify 2>$null) | Out-String
      if ($t -match 'NTFS\s+DisableDeleteNotify\s*=\s*(\d)') { $r.trimDisabled = [int]$Matches[1] }
      elseif ($t -match 'DisableDeleteNotify\s*=\s*(\d)') { $r.trimDisabled = [int]$Matches[1] }
    } catch {}
    $pf = @(Get-CimInstance Win32_PageFileUsage)
    $r.pagefile = @{ count = $pf.Count; autoManaged = [bool]$cs.AutomaticManagedPagefile; allocatedMB = [double](($pf | Measure-Object -Property AllocatedBaseSize -Sum).Sum) }
    $gpus = New-Object System.Collections.ArrayList
    foreach ($g in @(Get-CimInstance Win32_VideoController)) {
      $date = $null
      if ($g.DriverDate) { try { $date = ([datetime]$g.DriverDate).ToUniversalTime().ToString('o') } catch {} }
      [void]$gpus.Add(@{ name = [string]$g.Name; driver = [string]$g.DriverVersion; driverDate = $date })
    }
    $r.gpus = @($gpus)
    Out-Json $r
  }
  $results['hardware'] = ((@($json) -join '') | ConvertFrom-Json)
} catch {
  $results['hardware'] = @{ error = [string]$_.Exception.Message }
  Write-Host '    Matériel : lecture impossible (' $_.Exception.Message ')' -ForegroundColor Yellow
}

# ===== 4/7 : Santé et démarrage caché =====
Write-Host '[4/7] Santé et démarrage caché...'
$OptArgs = '{"days":14}' | ConvertFrom-Json
try {
  $json = & {
    $since = (Get-Date).AddDays(-[int]$OptArgs.days)
    function Get-Ev($f) { try { @(Get-WinEvent -FilterHashtable $f -MaxEvents 300 -ErrorAction Stop) } catch { @() } }
    $r = @{ days = [int]$OptArgs.days }
    $r.bsod = @(Get-Ev @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WER-SystemErrorReporting'; Id = 1001; StartTime = $since }).Count
    $r.unexpectedShutdowns = @(Get-Ev @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-Kernel-Power'; Id = 41; StartTime = $since }).Count
    $r.whea = @(Get-Ev @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WHEA-Logger'; StartTime = $since }).Count
    $r.diskErrors = @(Get-Ev @{ LogName = 'System'; ProviderName = 'disk'; Id = 7,51,153; StartTime = $since }).Count
    $apps = @{}
    foreach ($e in @(Get-Ev @{ LogName = 'Application'; ProviderName = 'Application Error','Application Hang'; Id = 1000,1002; StartTime = $since })) {
      $n = [string]$e.Properties[0].Value
      if (-not $n) { continue }
      $k = $n.ToLower()
      if (-not $apps.ContainsKey($k)) { $apps[$k] = @{ name = $n; crashes = 0; hangs = 0 } }
      if ($e.Id -eq 1000) { $apps[$k].crashes++ } else { $apps[$k].hangs++ }
    }
    $r.apps = @($apps.Values)
    $r.rebootPending = (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending') -or (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired')
    $os = Get-CimInstance Win32_OperatingSystem
    $r.commit = @{ totalKB = [double]$os.TotalVirtualMemorySize; freeKB = [double]$os.FreeVirtualMemory }
    $skip = @('System','Idle','Registry','csrss','lsass','services','wininit','svchost','MsMpEng','dwm')
    $r.handleHogs = @(Get-Process | Where-Object { $_.HandleCount -gt 10000 -and $skip -notcontains $_.ProcessName } | Sort-Object HandleCount -Descending | Select-Object -First 5 | ForEach-Object { @{ name = $_.ProcessName; pid = $_.Id; handles = $_.HandleCount; memMB = [math]::Round($_.WorkingSet64 / 1MB) } })
    $tasks = New-Object System.Collections.ArrayList
    try {
      foreach ($t in @(Get-ScheduledTask -ErrorAction Stop | Where-Object { [string]$_.State -ne 'Disabled' -and $_.TaskPath -notlike '\Microsoft\*' })) {
        $trig = @($t.Triggers | Where-Object { $_ -and @('MSFT_TaskLogonTrigger','MSFT_TaskBootTrigger') -contains $_.CimClass.CimClassName })
        if ($trig.Count -eq 0) { continue }
        $exe = $null
        if ($t.Actions) { $exe = [string](@($t.Actions)[0].Execute) }
        $boot = @($trig | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskBootTrigger' }).Count -gt 0
        [void]$tasks.Add(@{ name = [string]$t.TaskName; path = [string]$t.TaskPath; author = [string]$t.Author; exe = $exe; onBoot = $boot })
      }
    } catch {}
    $r.tasks = @($tasks)
    $svc = New-Object System.Collections.ArrayList
    foreach ($s in @(Get-CimInstance Win32_Service -Filter "StartMode='Auto'")) {
      $p = [string]$s.PathName
      if (-not $p -or $p -match '\\windows\\|\\microsoft|\\program files( \(x86\))?\\windows ') { continue }
      [void]$svc.Add(@{ name = [string]$s.Name; display = [string]$s.DisplayName; state = [string]$s.State; path = $p })
    }
    $r.services = @($svc)
    Out-Json $r
  }
  $results['health'] = ((@($json) -join '') | ConvertFrom-Json)
} catch {
  $results['health'] = @{ error = [string]$_.Exception.Message }
  Write-Host '    Santé et démarrage caché : lecture impossible (' $_.Exception.Message ')' -ForegroundColor Yellow
}

# ===== 5/7 : Programmes au démarrage =====
Write-Host '[5/7] Programmes au démarrage...'
$OptArgs = '{}' | ConvertFrom-Json
try {
  $json = & {
    $approvedKeys = @{
      HKCU_RUN = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'
      HKLM_RUN = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'
      HKLM_RUN32 = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32'
      USER_FOLDER = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder'
      COMMON_FOLDER = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder'
    }
    function Get-Enabled($source, $name) {
      $p = Get-ItemProperty -Path $approvedKeys[$source] -Name $name -ErrorAction SilentlyContinue
      if ($null -eq $p) { return $true }
      $bytes = $p.$name
      if ($bytes -isnot [byte[]] -or $bytes.Length -eq 0) { return $true }
      return (($bytes[0] -band 1) -eq 0)  # octet impair = désactivé
    }
    function Get-ExePath($cmd) {
      if ($cmd -match '^\s*"([^"]+)"') { return $Matches[1] }
      if ($cmd -match '^\s*(.+?\.(exe|bat|cmd|com|lnk))(\s|$)') { return $Matches[1] }
      return ($cmd -split '\s')[0]
    }
    function Get-Publisher($file) {
      try {
        $f = [Environment]::ExpandEnvironmentVariables($file)
        if (Test-Path -LiteralPath $f -PathType Leaf) { return (Get-Item -LiteralPath $f).VersionInfo.CompanyName }
      } catch {}
      return $null
    }
    $items = New-Object System.Collections.ArrayList
    $runKeys = @(
      @{ s = 'HKCU_RUN'; k = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' },
      @{ s = 'HKLM_RUN'; k = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run' },
      @{ s = 'HKLM_RUN32'; k = 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run' }
    )
    foreach ($rk in $runKeys) {
      $key = Get-Item -Path $rk.k -ErrorAction SilentlyContinue
      if ($null -eq $key) { continue }
      foreach ($name in $key.GetValueNames()) {
        if ([string]::IsNullOrEmpty($name)) { continue }
        $cmd = [string]$key.GetValue($name)
        $exe = Get-ExePath $cmd
        [void]$items.Add(@{ source = $rk.s; name = $name; command = $cmd; path = $exe; publisher = (Get-Publisher $exe); enabled = (Get-Enabled $rk.s $name) })
      }
    }
    $folders = @(
      @{ s = 'USER_FOLDER'; d = [Environment]::GetFolderPath('Startup') },
      @{ s = 'COMMON_FOLDER'; d = [Environment]::GetFolderPath('CommonStartup') }
    )
    $shell = New-Object -ComObject WScript.Shell
    foreach ($f in $folders) {
      if (-not $f.d -or -not (Test-Path -LiteralPath $f.d)) { continue }
      foreach ($file in Get-ChildItem -LiteralPath $f.d -File -ErrorAction SilentlyContinue) {
        if ($file.Name -ieq 'desktop.ini') { continue }
        $target = $file.FullName
        if ($file.Extension -ieq '.lnk') { try { $t = $shell.CreateShortcut($file.FullName).TargetPath; if ($t) { $target = $t } } catch {} }
        [void]$items.Add(@{ source = $f.s; name = $file.Name; command = $target; path = $target; publisher = (Get-Publisher $target); enabled = (Get-Enabled $f.s $file.Name) })
      }
    }
    Out-Json @($items)
  }
  $results['startup'] = ((@($json) -join '') | ConvertFrom-Json)
} catch {
  $results['startup'] = @{ error = [string]$_.Exception.Message }
  Write-Host '    Programmes au démarrage : lecture impossible (' $_.Exception.Message ')' -ForegroundColor Yellow
}

# ===== 6/7 : Sécurité =====
Write-Host '[6/7] Sécurité...'
$OptArgs = '{}' | ConvertFrom-Json
try {
  $json = & {
    function D($d) { if ($d) { try { return ([datetime]$d).ToString('o') } catch {} }; return $null }
    $r = @{}
    try {
      $s = Get-MpComputerStatus
      $r.defender = @{
        available = $true
        serviceEnabled = [bool]$s.AMServiceEnabled
        antivirusEnabled = [bool]$s.AntivirusEnabled
        realTime = [bool]$s.RealTimeProtectionEnabled
        tamperProtected = [bool]$s.IsTamperProtected
        signatureVersion = [string]$s.AntivirusSignatureVersion
        signatureUpdated = (D $s.AntivirusSignatureLastUpdated)
        quickScanEnd = (D $s.QuickScanEndTime)
        fullScanEnd = (D $s.FullScanEndTime)
      }
    } catch { $r.defender = @{ available = $false; error = $_.Exception.Message } }
    try {
      $r.products = @(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct | ForEach-Object { @{ name = [string]$_.displayName; state = [int]$_.productState } })
    } catch { $r.products = @() }
    try {
      $r.firewall = @(Get-NetFirewallProfile | ForEach-Object { @{ name = [string]$_.Name; enabled = ([string]$_.Enabled -eq 'True') } })
    } catch { $r.firewall = @() }
    try {
      $r.uac = [int](Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' -Name EnableLUA).EnableLUA
    } catch { $r.uac = $null }
    Out-Json $r
  }
  $results['security'] = ((@($json) -join '') | ConvertFrom-Json)
} catch {
  $results['security'] = @{ error = [string]$_.Exception.Message }
  Write-Host '    Sécurité : lecture impossible (' $_.Exception.Message ')' -ForegroundColor Yellow
}

# ===== 7/7 : Réglages =====
Write-Host '[7/7] Réglages...'
$OptArgs = '{"values":[{"path":"HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize","name":"EnableTransparency"},{"path":"HKCU:\\Control Panel\\Desktop\\WindowMetrics","name":"MinAnimate"},{"path":"HKCU:\\Control Panel\\Desktop","name":"MenuShowDelay"},{"path":"HKCU:\\Software\\Microsoft\\GameBar","name":"AutoGameModeEnabled"},{"path":"HKCU:\\System\\GameConfigStore","name":"GameDVR_Enabled"},{"path":"HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR","name":"AppCaptureEnabled"}]}' | ConvertFrom-Json
try {
  $json = & {
    $out = New-Object System.Collections.ArrayList
    foreach ($v in $OptArgs.values) {
      $p = Get-ItemProperty -Path $v.path -Name $v.name -ErrorAction SilentlyContinue
      if ($null -eq $p) { [void]$out.Add(@{ exists = $false; value = $null }) }
      else { [void]$out.Add(@{ exists = $true; value = $p.($v.name) }) }
    }
    $scheme = (powercfg /getactivescheme) | Out-String
    Out-Json @{ values = @($out); scheme = $scheme }
  }
  $results['tweaks'] = ((@($json) -join '') | ConvertFrom-Json)
} catch {
  $results['tweaks'] = @{ error = [string]$_.Exception.Message }
  Write-Host '    Réglages : lecture impossible (' $_.Exception.Message ')' -ForegroundColor Yellow
}

$out = $OutFile
if (-not $out) { $out = Join-Path ([Environment]::GetFolderPath('Desktop')) 'OptiPC-analyse.json' }
[System.IO.File]::WriteAllText($out, (ConvertTo-Json -InputObject $results -Depth 8), (New-Object System.Text.UTF8Encoding $false))
Write-Host ''
Write-Host "Analyse terminée. Résultat : $out" -ForegroundColor Green
if (-not $results['system'].admin) { Write-Host 'Astuce : relancez en administrateur pour lire les temps de démarrage et la santé des disques.' -ForegroundColor Yellow }

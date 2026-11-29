param(
    [int]$ParentPid = 0
)

$ErrorActionPreference = 'SilentlyContinue'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
try { [System.Diagnostics.Process]::GetCurrentProcess().PriorityClass = 'Idle' } catch {}

$cs = @'
using System;
using System.Runtime.InteropServices;

public static class ZaloGuardNative {
    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool CloseDesktop(IntPtr hDesktop);

    [DllImport("shell32.dll")]
    private static extern int SHQueryUserNotificationState(out int pquns);

    [StructLayout(LayoutKind.Sequential)]
    public struct SYSTEM_POWER_STATUS {
        public byte ACLineStatus;
        public byte BatteryFlag;
        public byte BatteryLifePercent;
        public byte SystemStatusFlag;
        public int BatteryLifeTime;
        public int BatteryFullLifeTime;
    }

    [DllImport("kernel32.dll")]
    private static extern bool GetSystemPowerStatus(out SYSTEM_POWER_STATUS lpSystemPowerStatus);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

    [DllImport("kernel32.dll")]
    private static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, int length);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

    [StructLayout(LayoutKind.Sequential)]
    public struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct IO_COUNTERS {
        public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
        public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    private static IntPtr _job = IntPtr.Zero;

    public static bool AttachToKillJob(IntPtr processHandle) {
        if (_job == IntPtr.Zero) {
            _job = CreateJobObject(IntPtr.Zero, null);
            var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_CLOSE
            SetInformationJobObject(_job, 9, ref info, Marshal.SizeOf(info));
        }
        return _job != IntPtr.Zero && AssignProcessToJobObject(_job, processHandle);
    }

    public static bool IsDesktopLocked() {
        IntPtr h = OpenInputDesktop(0, false, 0x0100);
        if (h == IntPtr.Zero) return true;
        CloseDesktop(h);
        return false;
    }

    public static int GetQuns() {
        int q = 5;
        SHQueryUserNotificationState(out q);
        return q;
    }

    public static SYSTEM_POWER_STATUS GetPower() {
        SYSTEM_POWER_STATUS s;
        GetSystemPowerStatus(out s);
        return s;
    }
}
'@

Add-Type -TypeDefinition $cs -ErrorAction Stop

$managedPids = New-Object 'System.Collections.Generic.HashSet[int]'

function Get-ActiveConsentApps([string]$cap) {
    $out = @()
    $roots = @(
        "HKCU:\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\$cap\*",
        "HKCU:\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\$cap\NonPackaged\*"
    )
    foreach ($root in $roots) {
        $items = Get-ItemProperty $root -ErrorAction SilentlyContinue
        foreach ($it in $items) {
            if ($null -ne $it.LastUsedTimeStop -and [int64]$it.LastUsedTimeStop -eq 0) {
                $name = [string]$it.PSChildName
                if ($name -and $name -ne 'NonPackaged') {
                    $out += $name
                }
            }
        }
    }
    return @($out | Select-Object -Unique)
}

function Invoke-Probe {
    $pwr = [ZaloGuardNative]::GetPower()
    $acOnline = ($pwr.ACLineStatus -eq 1 -or $pwr.ACLineStatus -eq 255)
    $hasBattery = ($pwr.BatteryFlag -ne 128 -and $pwr.BatteryFlag -ne 255)
    $battPct = if ($pwr.BatteryLifePercent -le 100) { [int]$pwr.BatteryLifePercent } else { 100 }
    $saver = ($pwr.SystemStatusFlag -eq 1)

    $quns = [ZaloGuardNative]::GetQuns()
    $locked = [ZaloGuardNative]::IsDesktopLocked()
    $mic = Get-ActiveConsentApps 'microphone'
    $cam = Get-ActiveConsentApps 'webcam'

    $procs = Get-Process -ErrorAction SilentlyContinue
    $procNames = @($procs | Select-Object -ExpandProperty ProcessName -Unique)
    $pidToName = @{}
    foreach ($pr in $procs) {
        $pidToName[[string]$pr.Id] = [string]$pr.ProcessName
    }

    $gpuTotal = $null; $gpuUsed = $null; $gpuFree = $null; $gpuTemp = $null; $gpuUtil = $null
    $nv = & nvidia-smi --query-gpu=memory.total,memory.used,memory.free,temperature.gpu,utilization.gpu --format=csv,noheader,nounits 2>$null
    if ($LASTEXITCODE -eq 0 -and $nv) {
        $first = ($nv -split "`n")[0].Trim()
        $parts = $first -split ','
        if ($parts.Count -ge 5) {
            $gpuTotal = [math]::Round([double]$parts[0])
            $gpuUsed  = [math]::Round([double]$parts[1])
            $gpuFree  = [math]::Round([double]$parts[2])
            $gpuTemp  = [math]::Round([double]$parts[3], 1)
            $gpuUtil  = [math]::Round([double]$parts[4])
        }
    }

    $gpuProcs = @()
    $samples = (Get-Counter '\GPU Process Memory(*)\Local Usage' -ErrorAction SilentlyContinue).CounterSamples
    foreach ($s in $samples) {
        if ($s.CookedValue -gt 209715200) { # > 200 MB để gọn log
            if ($s.InstanceName -match 'pid_(\d+)_') {
                $pidStr = $Matches[1]
                $mb = [math]::Round($s.CookedValue / 1MB)
                $gpuProcs += [PSCustomObject]@{
                    pid = [int]$pidStr
                    name = $pidToName[$pidStr]
                    mb = $mb
                }
            }
        }
    }

    return ([PSCustomObject]@{
        ok = $true
        ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        acOnline = $acOnline
        hasBattery = $hasBattery
        batteryPct = $battPct
        energySaver = $saver
        quns = $quns
        locked = $locked
        micActive = ($mic.Count -gt 0)
        micApps = @($mic)
        camActive = ($cam.Count -gt 0)
        camApps = @($cam)
        gpuTotalMB = $gpuTotal
        gpuUsedMB = $gpuUsed
        gpuFreeMB = $gpuFree
        gpuTempC = $gpuTemp
        gpuUtil = $gpuUtil
        gpuProcs = @($gpuProcs)
        processes = @($procNames)
    } | ConvertTo-Json -Compress -Depth 4)
}

[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

try {
    while ($true) {
        if ($ParentPid -gt 0 -and -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) {
            break
        }
        $line = [Console]::In.ReadLine()
        if ($null -eq $line) { break }
        $cmd = $line.Trim()
        if (-not $cmd) { continue }

        if ($cmd -eq 'PROBE') {
            [Console]::Out.WriteLine((Invoke-Probe))
            [Console]::Out.Flush()
        } elseif ($cmd -match '^ATTACH\s+(\d+)(?:\s+(idle|below_normal|normal))?$') {
            $targetPid = [int]$Matches[1]
            $prio = if ($Matches[2]) { $Matches[2] } else { 'below_normal' }
            $okJob = $false; $okPrio = $false
            try {
                $p = Get-Process -Id $targetPid -ErrorAction Stop
                $okJob = [ZaloGuardNative]::AttachToKillJob($p.Handle)
                $p.PriorityClass = switch ($prio) {
                    'idle' { 'Idle' }
                    'normal' { 'Normal' }
                    default { 'BelowNormal' }
                }
                $okPrio = $true
                [void]$managedPids.Add($targetPid)
            } catch {}
            [Console]::Out.WriteLine((([PSCustomObject]@{ ok = $true; pid = $targetPid; job = $okJob; prio = $okPrio }) | ConvertTo-Json -Compress))
            [Console]::Out.Flush()
        } elseif ($cmd -match '^KILL\s+(\d+)$') {
            $targetPid = [int]$Matches[1]
            try { Stop-Process -Id $targetPid -Force -ErrorAction SilentlyContinue } catch {}
            [void]$managedPids.Remove($targetPid)
            [Console]::Out.WriteLine((([PSCustomObject]@{ ok = $true; killed = $targetPid }) | ConvertTo-Json -Compress))
            [Console]::Out.Flush()
        } elseif ($cmd -eq 'QUIT') {
            break
        }
    }
} finally {
    foreach ($mpid in $managedPids) {
        try { Stop-Process -Id $mpid -Force -ErrorAction SilentlyContinue } catch {}
    }
}

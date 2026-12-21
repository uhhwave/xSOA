// xSOA working-set trimmer (Rust, no external crates, raw Win32 FFI).
//
// Small background helper compiled locally with rustc. It watches Spotify's
// top-level windows and, once Spotify has been minimized or hidden in the
// tray for a short delay (optionally: merely unfocused), releases the resident
// pages each Spotify process keeps in RAM with EmptyWorkingSet(), but only
// when that process holds more than a small budget for its role.
//
// Nothing is written into Spotify: no hard working-set limits, no injected
// code, no persistent process state. Pages come back from the pagefile when
// Spotify needs them again, which is why trimming waits for a background
// delay and never runs while Spotify is focused.
//
// Usage:
//   xsoa-trimmer.exe --daemon [--delay=20] [--unfocused] [--state=<file>]
//   xsoa-trimmer.exe --once [--force] [--name=Spotify]
//
// Budgets (working set above this is trimmed while backgrounded):
//   main 40 MB, renderer 40 MB, gpu 24 MB, utility 16 MB, helper 10 MB,
//   crashpad 6 MB, audio 46 MB.
#![allow(non_snake_case)]
#![windows_subsystem = "windows"]

use std::collections::{HashMap, HashSet};
use std::env;
use std::ffi::c_void;
use std::fmt::Write as FmtWrite;
use std::fs;
use std::path::PathBuf;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

type HANDLE = isize;
type HWND = isize;
type BOOL = i32;

const PROCESS_SET_QUOTA: u32 = 0x0100;
const PROCESS_VM_READ: u32 = 0x0010;
const PROCESS_QUERY_INFORMATION: u32 = 0x0400;
const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
const IDLE_PRIORITY_CLASS: u32 = 0x0000_0040;
const REALTIME_PRIORITY_CLASS: u32 = 0x0000_0100;
const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
const INVALID_HANDLE_VALUE: HANDLE = -1;

const TRIM_COOLDOWN_MS: u64 = 30_000;
const PASS_INTERVAL_MS: u64 = 15_000;
const POLL_MS: u64 = 3_000;

#[repr(C)]
struct PROCESSENTRY32W {
    dwSize: u32,
    cntUsage: u32,
    th32ProcessID: u32,
    th32DefaultHeapID: usize,
    th32ModuleID: u32,
    cntThreads: u32,
    th32ParentProcessID: u32,
    pcPriClassBase: i32,
    dwFlags: u32,
    szExeFile: [u16; 260],
}

#[repr(C)]
struct PROCESS_MEMORY_COUNTERS {
    cb: u32,
    PageFaultCount: u32,
    PeakWorkingSetSize: usize,
    WorkingSetSize: usize,
    QuotaPeakPagedPoolUsage: usize,
    QuotaPagedPoolUsage: usize,
    QuotaPeakNonPagedPoolUsage: usize,
    QuotaNonPagedPoolUsage: usize,
    PagefileUsage: usize,
    PeakPagefileUsage: usize,
}

#[repr(C)]
struct UNICODE_STRING {
    Length: u16,
    MaximumLength: u16,
    Buffer: *mut u16,
}

#[link(name = "user32")]
extern "system" {
    fn EnumWindows(cb: extern "system" fn(HWND, isize) -> BOOL, lparam: isize) -> BOOL;
    fn GetWindowThreadProcessId(hwnd: HWND, pid: *mut u32) -> u32;
    fn IsWindowVisible(hwnd: HWND) -> BOOL;
    fn IsIconic(hwnd: HWND) -> BOOL;
    fn GetForegroundWindow() -> HWND;
}

#[link(name = "kernel32")]
extern "system" {
    fn OpenProcess(access: u32, inherit: BOOL, pid: u32) -> HANDLE;
    fn CloseHandle(h: HANDLE) -> BOOL;
    fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> HANDLE;
    fn Process32FirstW(snap: HANDLE, entry: *mut PROCESSENTRY32W) -> BOOL;
    fn Process32NextW(snap: HANDLE, entry: *mut PROCESSENTRY32W) -> BOOL;
    fn GetProcessMemoryInfo(process: HANDLE, counters: *mut PROCESS_MEMORY_COUNTERS, cb: u32) -> BOOL;
    fn GetPriorityClass(process: HANDLE) -> u32;
    fn SetPriorityClass(process: HANDLE, priority: u32) -> BOOL;
}

#[link(name = "psapi")]
extern "system" {
    fn EmptyWorkingSet(process: HANDLE) -> BOOL;
}

#[link(name = "ntdll")]
extern "system" {
    fn NtQueryInformationProcess(
        handle: HANDLE,
        class: u32,
        buf: *mut c_void,
        len: u32,
        ret_len: *mut u32,
    ) -> i32;
}

struct ProcStat {
    pid: u32,
    kind: String,
    cap: f64,
    ws_before: f64,
    ws_after: f64,
    trimmed: bool,
}

struct WindowScan {
    pids: HashSet<u32>,
    any_visible: bool,
    any_visible_min: bool,
    any_visible_normal: bool,
}

extern "system" fn enum_windows_cb(hwnd: HWND, lparam: isize) -> BOOL {
    unsafe {
        let scan = &mut *(lparam as *mut WindowScan);
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid != 0 && scan.pids.contains(&pid) && IsWindowVisible(hwnd) != 0 {
            scan.any_visible = true;
            if IsIconic(hwnd) != 0 {
                scan.any_visible_min = true;
            } else {
                scan.any_visible_normal = true;
            }
        }
    }
    1
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn list_pids(name: &str) -> Vec<u32> {
    let mut out = Vec::new();
    let expected = if name.to_ascii_lowercase().ends_with(".exe") {
        name.to_string()
    } else {
        format!("{}.exe", name)
    };
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return out;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snap, &mut entry) != 0 {
            loop {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let exe = String::from_utf16_lossy(&entry.szExeFile[..len]);
                if exe.eq_ignore_ascii_case(&expected) {
                    out.push(entry.th32ProcessID);
                }
                if Process32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snap);
    }
    out
}

fn working_set_mb(h: HANDLE) -> f64 {
    let mut counters: PROCESS_MEMORY_COUNTERS = unsafe { std::mem::zeroed() };
    counters.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
    let ok = unsafe { GetProcessMemoryInfo(h, &mut counters, counters.cb) };
    if ok == 0 {
        return -1.0;
    }
    round1((counters.WorkingSetSize as f64) / 1_048_576.0)
}

fn command_line(h: HANDLE) -> String {
    // 8-byte aligned buffer: NtQueryInformationProcess writes a UNICODE_STRING
    // header followed by the UTF-16 text. ProcessCommandLineInformation = 60.
    let mut buf = [0u64; 1024];
    let mut ret_len: u32 = 0;
    let status = unsafe {
        NtQueryInformationProcess(
            h,
            60,
            buf.as_mut_ptr() as *mut c_void,
            (buf.len() * 8) as u32,
            &mut ret_len,
        )
    };
    if status != 0 {
        return String::new();
    }
    unsafe {
        let us = &*(buf.as_ptr() as *const UNICODE_STRING);
        if us.Length == 0 || us.Buffer.is_null() {
            return String::new();
        }
        let slice = std::slice::from_raw_parts(us.Buffer, (us.Length / 2) as usize);
        String::from_utf16_lossy(slice)
    }
}

fn classify(cmd: &str) -> &'static str {
    let c = cmd.to_ascii_lowercase();
    if c.contains("--type=renderer") {
        "renderer"
    } else if c.contains("--type=gpu-process") {
        "gpu"
    } else if c.contains("--type=crashpad-handler") {
        "crashpad"
    } else if c.contains("audioservice") || c.contains("audio.mojom") {
        "audio"
    } else if c.contains("--type=utility") {
        "utility"
    } else if c.contains("--type=") {
        "helper"
    } else {
        "main"
    }
}

fn cap_mb(kind: &str) -> f64 {
    match kind {
        "main" => 40.0,
        "renderer" => 40.0,
        "gpu" => 24.0,
        "utility" => 16.0,
        "audio" => 46.0,
        "crashpad" => 6.0,
        _ => 10.0,
    }
}

fn open_for_trim(pid: u32) -> HANDLE {
    let mut h = unsafe {
        OpenProcess(
            PROCESS_SET_QUOTA | PROCESS_QUERY_INFORMATION | PROCESS_VM_READ,
            0,
            pid,
        )
    };
    if h == 0 {
        h = unsafe {
            OpenProcess(
                PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ,
                0,
                pid,
            )
        };
    }
    h
}

fn run_pass(
    name: &str,
    force: bool,
    types: &mut HashMap<u32, &'static str>,
    last_trim: &mut HashMap<u32, u64>,
) -> Vec<ProcStat> {
    let pids = list_pids(name);
    run_pass_pids(&pids, force, types, last_trim)
}

fn run_pass_pids(
    pids: &[u32],
    force: bool,
    types: &mut HashMap<u32, &'static str>,
    last_trim: &mut HashMap<u32, u64>,
) -> Vec<ProcStat> {
    let mut stats = Vec::new();
    let alive: HashSet<u32> = pids.iter().copied().collect();
    for &pid in pids {
        let h = open_for_trim(pid);
        let mut stat = ProcStat {
            pid,
            kind: "unknown".to_string(),
            cap: 10.0,
            ws_before: -1.0,
            ws_after: -1.0,
            trimmed: false,
        };
        if h != 0 {
            let kind = if let Some(k) = types.get(&pid) {
                *k
            } else {
                let cmd = command_line(h);
                let k = classify(&cmd);
                types.insert(pid, k);
                k
            };
            stat.kind = kind.to_string();
            stat.cap = cap_mb(kind);
            let before = working_set_mb(h);
            let mut after = before;
            if before > 0.0 && (if force { before > 1.0 } else { before > stat.cap }) {
                let now = now_ms();
                let recent = last_trim
                    .get(&pid)
                    .map(|t| now.saturating_sub(*t) < TRIM_COOLDOWN_MS)
                    .unwrap_or(false);
                if !recent && unsafe { EmptyWorkingSet(h) } != 0 {
                    stat.trimmed = true;
                    last_trim.insert(pid, now);
                    thread::sleep(Duration::from_millis(30));
                    let sampled = working_set_mb(h);
                    if sampled >= 0.0 {
                        after = sampled;
                    }
                }
            }
            stat.ws_before = before;
            stat.ws_after = after;
            unsafe {
                CloseHandle(h);
            }
        }
        stats.push(stat);
    }
    types.retain(|pid, _| alive.contains(pid));
    last_trim.retain(|pid, _| alive.contains(pid));
    stats
}

fn is_background(pids: &[u32], include_unfocused: bool) -> bool {
    if pids.is_empty() {
        return false;
    }
    let set: HashSet<u32> = pids.iter().cloned().collect();
    let fg = unsafe { GetForegroundWindow() };
    let mut fg_pid = 0u32;
    if fg != 0 {
        unsafe {
            GetWindowThreadProcessId(fg, &mut fg_pid);
        }
    }
    let is_foreground = fg_pid != 0 && set.contains(&fg_pid);
    let mut scan = WindowScan {
        pids: set,
        any_visible: false,
        any_visible_min: false,
        any_visible_normal: false,
    };
    unsafe {
        EnumWindows(enum_windows_cb, &mut scan as *mut WindowScan as isize);
    }
    if include_unfocused {
        return !is_foreground;
    }
    if !scan.any_visible {
        return true; // hidden in the tray
    }
    if scan.any_visible_min && !scan.any_visible_normal && !is_foreground {
        return true;
    }
    false
}

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out
}

fn proc_json(s: &ProcStat) -> String {
    format!(
        "{{\"pid\":{},\"type\":\"{}\",\"capMB\":{},\"wsBeforeMB\":{},\"wsAfterMB\":{},\"trimmed\":{}}}",
        s.pid, s.kind, s.cap, s.ws_before, s.ws_after, s.trimmed
    )
}

/* Lower each Spotify process one priority class while the app is away, and
   restore the exact original class on return. No affinity changes, no idle
   priority, no audio-thread-specific meddling: only a gentle nudge so a
   background music player stops stealing cycles from the foreground app. */
fn set_priority(pid: u32, lower: bool, saved: &mut HashMap<u32, u32>) {
    let handle = unsafe {
        OpenProcess(
            PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION,
            0,
            pid,
        )
    };
    if handle == INVALID_HANDLE_VALUE || handle == 0 {
        return;
    }
    unsafe {
        if lower {
            if !saved.contains_key(&pid) {
                let original = GetPriorityClass(handle);
                if original != 0
                    && original != IDLE_PRIORITY_CLASS
                    && original != REALTIME_PRIORITY_CLASS
                {
                    saved.insert(pid, original);
                    SetPriorityClass(handle, BELOW_NORMAL_PRIORITY_CLASS);
                }
            }
        } else if let Some(original) = saved.remove(&pid) {
            SetPriorityClass(handle, original);
        }
        CloseHandle(handle);
    }
}

fn restore_all_priorities(saved: &mut HashMap<u32, u32>) {
    let pids: Vec<u32> = saved.keys().copied().collect();
    for pid in pids {
        set_priority(pid, false, saved);
    }
}

struct DaemonState<'a> {
    state_path: Option<PathBuf>,
    process_name: &'a str,
    include_unfocused: bool,
    delay_sec: u64,
    passes: u32,
    trims: u32,
    total_freed: f64,
    last_freed: f64,
    last_pass_at: u64,
    priority_lowered: bool,
    last_stats: &'a [ProcStat],
}

impl<'a> DaemonState<'a> {
    fn write(&self, background: bool, pid: u32) {
        let path = match &self.state_path {
            Some(p) => p,
            None => return,
        };
        if let Some(dir) = path.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let mut out = String::with_capacity(512);
        let _ = write!(
            out,
            "{{\"updatedAtMs\":{},\"daemonPid\":{},\"processName\":\"{}\",\"background\":{},\"unfocused\":{},\"delaySec\":{},\"passes\":{},\"trims\":{},\"freedMB\":{},\"lastFreedMB\":{},\"lastPassAtMs\":{},\"priorityLowered\":{},\"processes\":[",
            now_ms(),
            pid,
            json_escape(self.process_name),
            background,
            self.include_unfocused,
            self.delay_sec,
            self.passes,
            self.trims,
            round1(self.total_freed),
            round1(self.last_freed),
            self.last_pass_at,
            self.priority_lowered,
        );
        for (i, s) in self.last_stats.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str(&proc_json(s));
        }
        out.push_str("]}\n");
        let tmp = path.with_extension("json.tmp");
        if fs::write(&tmp, out.as_bytes()).is_ok() {
            let _ = fs::rename(&tmp, path);
        }
    }
}

fn arg_value(args: &[String], prefix: &str, fallback: &str) -> String {
    for a in args {
        if let Some(rest) = a.strip_prefix(prefix) {
            return rest.to_string();
        }
    }
    fallback.to_string()
}

fn has_arg(args: &[String], flag: &str) -> bool {
    args.iter().any(|a| a.eq_ignore_ascii_case(flag))
}

fn default_state_path() -> String {
    let base = env::var("LOCALAPPDATA").unwrap_or_else(|_| {
        let profile = env::var("USERPROFILE").unwrap_or_else(|_| ".".to_string());
        format!("{}\\AppData\\Local", profile)
    });
    format!("{}\\xSOA\\trimmer-state.json", base)
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let once = has_arg(&args, "--once");
    let force = has_arg(&args, "--force");
    let unfocused = has_arg(&args, "--unfocused");
    let process_name = arg_value(&args, "--name=", "Spotify");
    let state_path = arg_value(&args, "--state=", &default_state_path());
    let delay_sec: u64 = arg_value(&args, "--delay=", "20").parse().unwrap_or(20);

    let mut types: HashMap<u32, &'static str> = HashMap::new();
    let mut last_trim: HashMap<u32, u64> = HashMap::new();
    let mut lowered: HashMap<u32, u32> = HashMap::new();
    let self_pid = std::process::id();

    if once {
        let stats = run_pass(&process_name, force, &mut types, &mut last_trim);
        let mut trims = 0u32;
        let mut freed = 0.0f64;
        let mut procs = String::new();
        for (i, s) in stats.iter().enumerate() {
            if s.trimmed {
                trims += 1;
                if s.ws_before > s.ws_after {
                    freed += s.ws_before - s.ws_after;
                }
            }
            if i > 0 {
                procs.push(',');
            }
            procs.push_str(&proc_json(s));
        }
        println!(
            "{{\"ok\":true,\"processName\":\"{}\",\"trims\":{},\"freedMB\":{},\"processes\":[{}]}}",
            json_escape(&process_name),
            trims,
            round1(freed),
            procs
        );
        return;
    }

    // daemon mode
    let mut passes: u32 = 0;
    let mut trims: u32 = 0;
    let mut total_freed: f64 = 0.0;
    let mut last_freed: f64 = 0.0;
    let mut last_pass_at: u64 = 0;
    let mut background_since: Option<u64> = None;
    let mut last_pass: u64 = 0;
    let mut last_write: u64 = 0;
    let mut last_background = false;
    let mut last_stats: Vec<ProcStat> = Vec::new();
    let state_file: Option<PathBuf> = if state_path.is_empty() {
        None
    } else {
        Some(PathBuf::from(&state_path))
    };

    loop {
        let pids = list_pids(&process_name);
        let background = is_background(&pids, unfocused);
        let now = now_ms();

        if background {
            if background_since.is_none() {
                background_since = Some(now);
            }
        } else {
            background_since = None;
        }

        let due_for_pass = background
            && background_since
                .map(|since| now.saturating_sub(since) >= delay_sec * 1000)
                .unwrap_or(false)
            && (last_pass == 0 || now.saturating_sub(last_pass) >= PASS_INTERVAL_MS);

        if due_for_pass {
            lowered.retain(|pid, _| pids.contains(pid));
            for pid in &pids {
                set_priority(*pid, true, &mut lowered);
            }
        } else if !background && !lowered.is_empty() {
            restore_all_priorities(&mut lowered);
        }

        let mut wrote = false;
        if due_for_pass {
            /* Reuse the pid list from the poll above instead of taking a
               second Toolhelp process snapshot 15+ seconds into the pass. */
            let stats = run_pass_pids(&pids, false, &mut types, &mut last_trim);
            let mut freed = 0.0f64;
            for s in &stats {
                if s.trimmed {
                    trims += 1;
                    if s.ws_before > s.ws_after {
                        freed += s.ws_before - s.ws_after;
                    }
                }
            }
            total_freed += freed;
            last_freed = freed;
            passes += 1;
            last_pass_at = now;
            last_stats = stats;
            last_pass = now;
            last_write = now;
            last_background = true;
            wrote = true;
        } else if last_write == 0 || background != last_background || now.saturating_sub(last_write) >= 15_000
        {
            last_write = now;
            last_background = background;
            wrote = true;
        }

        if wrote {
            let daemon = DaemonState {
                state_path: state_file.clone(),
                process_name: &process_name,
                include_unfocused: unfocused,
                delay_sec,
                passes,
                trims,
                total_freed,
                last_freed,
                last_pass_at,
                priority_lowered: !lowered.is_empty(),
                last_stats: &last_stats,
            };
            daemon.write(background, self_pid);
        }

        // No Spotify processes: back off to a slow poll instead of waking every 3s.
        let sleep_ms = if pids.is_empty() { 10_000 } else { POLL_MS };
        thread::sleep(Duration::from_millis(sleep_ms));
    }
}

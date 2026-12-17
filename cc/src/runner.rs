//! Pre-contest version checks only. Contestant code is executed by Hydro.
use serde_json::{Value, json};
use std::{
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
fn tool(names: &[&str]) -> Option<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let mut dirs: Vec<_> = std::env::split_paths(&path)
        .filter(|d| d.is_absolute())
        .collect();
    if cfg!(unix) {
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from));
    }
    if let Some(home) = std::env::home_dir() {
        dirs.push(home.join(".cargo/bin"));
    }
    for name in names {
        for dir in &dirs {
            let p = dir.join(format!("{}{}", name, std::env::consts::EXE_SUFFIX));
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}
fn pipe(
    mut stream: impl Read + Send + 'static,
    overflow: Arc<AtomicBool>,
) -> thread::JoinHandle<String> {
    thread::spawn(move || {
        let mut data = Vec::new();
        let _ = stream.by_ref().take(65537).read_to_end(&mut data);
        if data.len() > 65536 {
            overflow.store(true, Ordering::Release);
            data.truncate(65536);
        }
        String::from_utf8_lossy(&data).into_owned()
    })
}
fn version(exe: &Path, flag: &str) -> Option<String> {
    let mut cmd = Command::new(exe);
    cmd.current_dir(std::env::temp_dir())
        .arg(flag)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let start = Instant::now();
    let mut child = cmd.spawn().ok()?;
    let overflow = Arc::new(AtomicBool::new(false));
    let out = pipe(child.stdout.take().unwrap(), overflow.clone());
    let err = pipe(child.stderr.take().unwrap(), overflow.clone());
    let status = loop {
        if let Ok(Some(s)) = child.try_wait() {
            break Some(s);
        }
        if start.elapsed() < Duration::from_secs(2) && !overflow.load(Ordering::Acquire) {
            thread::sleep(Duration::from_millis(10));
            continue;
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            if let Some(root) = std::env::var_os("SystemRoot") {
                let _ = Command::new(PathBuf::from(root).join("System32/taskkill.exe"))
                    .args(["/T", "/F", "/PID", &child.id().to_string()])
                    .creation_flags(0x08000000)
                    .output();
            }
        }
        let _ = child.kill();
        let _ = child.wait();
        break None;
    };
    #[cfg(unix)]
    {
        // We created a fresh process group so helpers inherit cancellation as well.
        unsafe {
            libc::kill(-(child.id() as i32), libc::SIGKILL);
        }
    }
    let end = Instant::now() + Duration::from_secs(1);
    while !(out.is_finished() && err.is_finished()) {
        if Instant::now() > end {
            return None;
        }
        thread::sleep(Duration::from_millis(1));
    }
    if overflow.load(Ordering::Acquire) || !status?.success() {
        return None;
    }
    let stdout = out.join().ok()?;
    let stderr = err.join().ok()?;
    Some(if stdout.trim().is_empty() {
        stderr
    } else {
        stdout
    })
}

pub fn tools() -> Value {
    // Never accept a program name from a page.
    let mut results = serde_json::Map::new();
    for (lang, names, flag) in [
        ("cpp", &["g++", "clang++"][..], "--version"),
        ("c", &["gcc", "clang"][..], "--version"),
        ("python", &["python3", "python"][..], "--version"),
        ("javascript", &["node"][..], "--version"),
        ("go", &["go"][..], "version"),
        ("rust", &["rustc"][..], "--version"),
        ("java", &["javac"][..], "-version"),
    ] {
        let line = tool(names).and_then(|path| {
            if lang == "java" && tool(&["java"]).is_none() {
                return None;
            }
            let line = version(&path, flag)?;
            let text = line.trim();
            if lang == "python" && !text.starts_with("Python 3.") {
                return None;
            }
            Some(text.lines().next()?.chars().take(96).collect::<String>())
        });
        results.insert(lang.to_string(), json!(line));
    }
    Value::Object(results)
}

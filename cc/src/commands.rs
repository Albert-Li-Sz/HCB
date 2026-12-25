// One user-local bridge per active CC session. Authenticate both ends before
// accepting source text. Neither the site URL nor the CC proof leave CC.
use ring::{
    hmac,
    rand::{SecureRandom, SystemRandom},
};
use serde_json::{Value, json};
use std::{
    fs,
    io::{self, Read, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{Arc, Weak},
    thread,
    time::Duration,
};

pub struct Bridge {
    dir: PathBuf,
    descriptor: Vec<u8>,
    pub active: Arc<()>,
}

struct DescriptorLock(fs::File);

impl Drop for DescriptorLock {
    fn drop(&mut self) {
        // A concurrent child process can briefly inherit a duplicate handle.
        // Explicitly release the lock before closing our copy.
        let _ = self.0.unlock();
    }
}

// Serialize short handovers, including a close that races another window.
// A stuck process must never block a contest session indefinitely.
fn lock_descriptor(dir: &Path) -> io::Result<DescriptorLock> {
    let mut options = fs::OpenOptions::new();
    options.create(true).truncate(false).read(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let guard = options.open(dir.join("command.lock"))?;
    if !guard.metadata()?.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let mut retries = 20;
    loop {
        match guard.try_lock() {
            Ok(()) => return Ok(DescriptorLock(guard)),
            Err(fs::TryLockError::WouldBlock) if retries > 0 => {
                retries -= 1;
                thread::sleep(Duration::from_millis(5));
            }
            Err(error) => return Err(error.into()),
        }
    }
}

impl Bridge {
    pub fn current(&self) -> bool {
        let path = self.dir.join("command.json");
        if !path
            .symlink_metadata()
            .is_ok_and(|info| info.is_file() && info.len() == self.descriptor.len() as u64)
        {
            return false;
        }
        let mut data = Vec::new();
        fs::File::open(path)
            .and_then(|file| file.take(1025).read_to_end(&mut data))
            .is_ok()
            && data == self.descriptor
    }
}

fn private_dir() -> io::Result<PathBuf> {
    let dir = if cfg!(windows) {
        PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or(io::ErrorKind::NotFound)?)
            .join("HCB CC")
    } else {
        std::env::home_dir()
            .ok_or(io::ErrorKind::NotFound)?
            .join(".config/hcb-cc")
    };
    if !dir.is_absolute() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    fs::create_dir_all(&dir)?;
    let info = dir.symlink_metadata()?;
    if !info.is_dir() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if info.uid() != unsafe { libc::geteuid() } || info.mode() & 0o022 != 0 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
    }
    Ok(dir)
}

impl Drop for Bridge {
    fn drop(&mut self) {
        if let Ok(_lock) = lock_descriptor(&self.dir)
            && self.current()
        {
            let _ = fs::remove_file(self.dir.join("command.json"));
        }
    }
}

fn handle(mut stream: TcpStream, key: &hmac::Key, active: &Weak<()>) -> io::Result<()> {
    // On macOS accepted sockets inherit O_NONBLOCK from the listener.
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    stream.set_write_timeout(Some(Duration::from_secs(2)))?;
    let mut request = [0; 32];
    stream.read_exact(&mut request)?;
    let mut challenge = [0; 32];
    SystemRandom::new()
        .fill(&mut challenge)
        .map_err(|_| io::Error::other("random source unavailable"))?;
    let mut context = hmac::Context::with_key(key);
    context.update(b"cc-server");
    context.update(&request);
    context.update(&challenge);
    stream.write_all(&challenge)?;
    stream.write_all(context.sign().as_ref())?;
    let mut signature = [0; 32];
    stream.read_exact(&mut signature)?;
    let mut size = [0; 4];
    stream.read_exact(&mut size)?;
    let len = u32::from_be_bytes(size) as usize;
    if len == 0 || len > 2 << 20 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut packet = Vec::from(&b"cc-command"[..]);
    packet.extend(challenge);
    let start = packet.len();
    packet.resize(start + len, 0);
    stream.read_exact(&mut packet[start..])?;
    hmac::verify(key, &packet, &signature).map_err(|_| io::ErrorKind::PermissionDenied)?;
    let mut data: Value = serde_json::from_slice(&packet[start..])?;
    let Some(action) = data["action"].take().as_str().map(String::from) else {
        return Err(io::ErrorKind::InvalidInput.into());
    };
    if !matches!(
        action.as_str(),
        "cliInfo" | "history" | "submit" | "receipt" | "print" | "printStatus"
    ) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    data.as_object_mut().unwrap().remove("action");
    data["origin"] = json!("cli");
    let result = super::dispatch_for(&action, &data.to_string(), Some(active))
        .unwrap_or_else(|err| json!({"error":err}));
    stream.write_all(result.to_string().as_bytes())?;
    Ok(())
}

pub fn open() -> io::Result<Bridge> {
    open_in(private_dir()?)
}

fn open_in(dir: PathBuf) -> io::Result<Bridge> {
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    listener.set_nonblocking(true)?;
    let mut secret = [0; 32];
    SystemRandom::new()
        .fill(&mut secret)
        .map_err(|_| io::Error::other("random source unavailable"))?;
    let key = hmac::Key::new(hmac::HMAC_SHA256, &secret);
    let hex = secret
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    let descriptor = serde_json::to_vec(&json!({"key":hex,"port":listener.local_addr()?.port()}))?;
    let path = dir.join("command.json");
    let guard = lock_descriptor(&dir)?;
    if path.exists() {
        fs::remove_file(&path)?
    }
    let mut file = fs::OpenOptions::new();
    file.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        file.mode(0o600);
    }
    let mut file = file.open(&path)?;
    if let Err(err) = file.write_all(&descriptor) {
        let _ = fs::remove_file(path);
        return Err(err);
    }
    drop(file);
    drop(guard);
    let bridge = Bridge {
        dir,
        descriptor,
        active: Arc::new(()),
    };
    let active = Arc::downgrade(&bridge.active);
    thread::Builder::new()
        .name("cc-commands".into())
        .spawn(move || {
            while active.strong_count() > 0 {
                match listener.accept() {
                    Ok((s, _)) => {
                        let _ = handle(s, &key, &active);
                    }
                    Err(err) if err.kind() == io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(100))
                    }
                    Err(_) => break,
                }
            }
        })?;
    Ok(bridge)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{SESSION, Session};
    use std::{
        io::{BufRead, BufReader},
        process::Command,
    };

    #[test]
    fn only_the_latest_window_owns_the_command_file() {
        let mut suffix = [0; 8];
        SystemRandom::new().fill(&mut suffix).unwrap();
        let dir = std::env::temp_dir().join(format!("hcb-bridge-{:x}", u64::from_ne_bytes(suffix)));
        fs::create_dir(&dir).unwrap();
        let first = open_in(dir.clone()).unwrap();
        assert!(first.current());
        let next = open_in(dir.clone()).unwrap();
        assert!(!first.current());
        drop(first);
        assert!(next.current());
        // A short-lived lock during shutdown shouldn't leave a dead endpoint.
        let guard = lock_descriptor(&dir).unwrap();
        thread::scope(|scope| {
            let (started, ready) = std::sync::mpsc::sync_channel(0);
            let closing = scope.spawn(move || {
                started.send(()).unwrap();
                drop(next);
            });
            ready.recv().unwrap();
            thread::sleep(Duration::from_millis(15));
            drop(guard);
            closing.join().unwrap();
        });
        assert!(!dir.join("command.json").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn bundled_commands_follow_the_live_session() {
        let mut suffix = [0; 8];
        SystemRandom::new().fill(&mut suffix).unwrap();
        let home =
            std::env::temp_dir().join(format!("hcb-cc-test-{:x}", u64::from_ne_bytes(suffix)));
        fs::create_dir(&home).unwrap();
        let dir = home.join(if cfg!(windows) {
            "HCB CC"
        } else {
            ".config/hcb-cc"
        });
        fs::create_dir_all(&dir).unwrap();
        let binary = home.join(format!("submit{}", std::env::consts::EXE_SUFFIX));
        let print = home.join(format!("hcb-print{}", std::env::consts::EXE_SUFFIX));
        assert!(
            Command::new("go")
                .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/cli"))
                .args(["build", "-o"])
                .arg(&binary)
                .arg("main.go")
                .status()
                .unwrap()
                .success()
        );
        fs::copy(&binary, &print).unwrap();
        fs::write(home.join("A.cpp"), "int main(){}").unwrap();
        let bridge = open_in(dir.clone()).unwrap();
        let id = Arc::downgrade(&bridge.active);
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let base = format!("http://{}/contest/test", listener.local_addr().unwrap());
        *SESSION.lock().unwrap() = Some(Session {
            base,
            proof: "f".repeat(64),
            agent: Some(
                ureq::Agent::config_builder()
                    .max_redirects(0)
                    .build()
                    .into(),
            ),
            commands: Some(bridge),
        });
        let server = thread::spawn(move || {
            for action in [
                "cliInfo",
                "submit",
                "history",
                "receipt",
                "print",
                "print",
                "printStatus",
            ] {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(&stream);
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                assert!(line.starts_with(&format!("POST /contest/test/cc/{action} ")));
                let mut len = 0;
                let mut proof = false;
                loop {
                    line.clear();
                    assert!(reader.read_line(&mut line).unwrap() > 0);
                    if line.trim().is_empty() {
                        break;
                    }
                    let (key, value) = line.trim().split_once(": ").unwrap();
                    if key.eq_ignore_ascii_case("content-length") {
                        len = value.parse().unwrap()
                    }
                    if key.eq_ignore_ascii_case("x-hcb-cc") {
                        proof = value == "f".repeat(64)
                    }
                }
                assert!(proof);
                let mut data = vec![0; len];
                reader.read_exact(&mut data).unwrap();
                let body: Value = serde_json::from_slice(&data).unwrap();
                assert_eq!(body["origin"], "cli");
                if matches!(action, "submit" | "print") {
                    assert_eq!(body["code"], "int main(){}");
                    assert_eq!(body["nonce"].as_str().unwrap().len(), 32);
                } else if action == "printStatus" {
                    assert_eq!(body["nonce"], "2".repeat(32));
                    assert!(body.get("code").is_none());
                }
                let result=json!({"team":"Team 1","title":"Trial","state":"received","rid":"123","queued":true,"taskId":"9876","cli":{"submit":true,"print":true}}).to_string();
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    result.len(),
                    result
                )
                .unwrap();
            }
        });
        let run = |bin: &PathBuf, args: &[&str]| {
            Command::new(bin)
                .current_dir(&home)
                .env("HOME", &home)
                .env("LOCALAPPDATA", &home)
                .args(args)
                .output()
                .unwrap()
        };
        for (bin, args) in [
            (&binary, vec!["info"]),
            (&binary, vec!["A.cpp"]),
            (&binary, vec!["status"]),
            (&binary, vec!["status", "11111111111111111111111111111111"]),
            (&binary, vec!["print", "A.cpp"]),
            (&print, vec!["A.cpp"]),
            (&print, vec!["--status", "22222222222222222222222222222222"]),
        ] {
            let output = run(bin, &args);
            assert!(
                output.status.success(),
                "{:?}",
                String::from_utf8_lossy(&output.stderr)
            );
            let out = String::from_utf8_lossy(&output.stdout);
            assert!(out.contains("Team 1") && !out.contains(&"f".repeat(64)));
            if args[0] == "print" || bin == &print {
                assert!(out.contains("9876"));
            }
        }
        server.join().unwrap();
        *SESSION.lock().unwrap() = None;
        assert!(!dir.join("command.json").exists());
        assert!(!run(&binary, &["info"]).status.success());
        assert!(crate::dispatch_for("cliInfo", "{}", Some(&id)).is_err());
        fs::remove_dir_all(home).unwrap();
    }
}

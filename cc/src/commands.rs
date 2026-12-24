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
    path::PathBuf,
    sync::{Arc, Weak},
    thread,
    time::Duration,
};

pub struct Bridge {
    dir: PathBuf,
    pub active: Arc<()>,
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
        let _ = fs::remove_file(self.dir.join("command.json"));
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
    let path = dir.join("command.json");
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
    let mut file = file.open(path)?;
    let bridge = Bridge {
        dir,
        active: Arc::new(()),
    };
    let active = Arc::downgrade(&bridge.active);
    let hex = secret
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    write!(
        file,
        "{}",
        json!({"key":hex,"port":listener.local_addr()?.port()})
    )?;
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

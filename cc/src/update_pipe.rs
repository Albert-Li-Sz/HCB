//! The local helper knows the installed package format and verifies the signed
//! feed again for each download. Its protocol never accepts a path or URL.
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Write},
    process::{Child, ChildStdout, Command, Stdio},
    sync::Mutex,
};

struct Pipe {
    child: Child,
    read: BufReader<ChildStdout>,
}
impl Drop for Pipe {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
static PIPE: Mutex<Option<Pipe>> = Mutex::new(None);

fn exchange(action: &str, argument: &str) -> Option<Value> {
    let mut slot = PIPE.lock().ok()?;
    if action == "check" {
        *slot = None;
        let path = std::env::current_exe()
            .ok()?
            .with_file_name("hcb-cc-updates");
        let mut child = Command::new(path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .ok()?;
        let read = BufReader::new(child.stdout.take()?);
        *slot = Some(Pipe { child, read });
    }
    let pipe = slot.as_mut()?;
    writeln!(
        pipe.child.stdin.as_mut()?,
        "{}",
        json!({"action":format!("deb.{action}"),"argument":argument})
    )
    .ok()?;
    let mut reply = String::new();
    pipe.read.read_line(&mut reply).ok()?;
    serde_json::from_str(&reply).ok()
}

pub fn call(arg: &Value) -> Result<Value, &'static str> {
    let op = arg["op"].as_str().unwrap_or("");
    let value = arg["value"].as_str().unwrap_or("");
    let allowed = match op {
        "check" => matches!(value, "stable" | "preview"),
        "progress" | "download" | "install" => {
            !value.is_empty()
                && value.len() < 128
                && value
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
        }
        _ => false,
    };
    if !allowed {
        return Err("更新操作无效");
    }
    exchange(op, value)
        .filter(|data| data["ok"] == true)
        .ok_or("更新服务不可用")
}

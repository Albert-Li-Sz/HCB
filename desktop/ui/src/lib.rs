//! NSH calls the companion worker on a private, persistent JSON-lines pipe.
//! The worker can outlive a UI window. An interrupted command is never replayed.
use nsh_base as _;
use nsh_core::prelude::*;
use serde_json::json;
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::Mutex,
};

#[native_module("hcb/native")]
fn native(registry: &mut Registry) {
    registry.module::<Station>();
}

struct Pipe {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}
const WORKER: &str = if cfg!(target_os = "windows") {
    "hcb-worker.exe"
} else {
    "hcb-worker"
};

fn executable() -> io::Result<PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(fixture) = std::env::var_os("HCB_DEV_WORKER") {
        return Ok(PathBuf::from(fixture));
    }
    let bundled = std::env::current_exe()?.with_file_name(WORKER);
    if bundled.is_file() {
        return Ok(bundled);
    }
    #[cfg(debug_assertions)]
    {
        let local = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../build/worker")
            .join(WORKER);
        if local.is_file() {
            return Ok(local);
        }
    }
    Err(io::Error::new(
        io::ErrorKind::NotFound,
        "missing companion worker",
    ))
}

impl Pipe {
    fn spawn() -> io::Result<Self> {
        let mut cmd = Command::new(executable()?);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let mut child = cmd
            .arg("--bridge")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        Ok(Self {
            input: child.stdin.take().expect("piped stdin"),
            output: BufReader::new(child.stdout.take().expect("piped stdout")),
            child,
        })
    }

    fn request(&mut self, action: &str, arg: &str) -> io::Result<String> {
        let req = json!({ "Action": action, "Argument": arg });
        writeln!(self.input, "{req}")?;
        self.input.flush()?;
        let mut line = String::new();
        Read::by_ref(&mut self.output)
            .take(2 << 20)
            .read_line(&mut line)?;
        if !line.ends_with('\n') {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        Ok(line)
    }
}
impl Drop for Pipe {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

static PIPE: Mutex<Option<Pipe>> = Mutex::new(None);

fn request(action: &str, arg: &str) -> io::Result<String> {
    let mut pipe = PIPE.lock().map_err(|_| io::Error::other("unavailable"))?;
    if pipe.is_none() {
        *pipe = Some(Pipe::spawn()?);
    }
    let result = pipe.as_mut().unwrap().request(action, arg);
    if result.is_err() || matches!(action, "stop" | "stopForUpgrade") {
        *pipe = None;
    }
    result
}

/// Private link to the local HCB print service.
#[module]
pub struct Station;

#[module]
impl Station {
    /// Never pass raw command errors, environment data or credentials into the view.
    pub async fn request(action: String, arg: String) -> String {
        blocking(move || request(&action, &arg))
            .await
            .ok()
            .and_then(Result::ok)
            .unwrap_or_else(|| {
                json!({"Error":"无法连接本机打印服务，请重新连接或检查安装是否完整。"}).to_string()
            })
    }
}

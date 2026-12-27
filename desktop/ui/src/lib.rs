//! NSH calls the companion worker on a private, persistent JSON-lines pipe.
//! The worker can outlive a UI window. An interrupted command is never replayed.
use nsh_base as _;
use nsh_core::file_dialog::{FileFilter, OpenDialog, SaveDialog};
use nsh_core::prelude::*;
use serde_json::{Value, json};
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::Mutex,
    time::{Duration, Instant},
};

#[native_module("hcb/native")]
fn native(registry: &mut Registry) {
    registry.module::<Station>();
}

struct Pipe {
    child: Child,
    input: Option<ChildStdin>,
    output: BufReader<ChildStdout>,
    desk: bool,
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
    fn spawn(mode: &str) -> io::Result<Self> {
        let mut cmd = Command::new(executable()?);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let mut child = cmd
            .arg(mode)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        Ok(Self {
            input: child.stdin.take(),
            output: BufReader::new(child.stdout.take().expect("piped stdout")),
            child,
            desk: mode == "--desk",
        })
    }

    fn request(&mut self, action: &str, arg: &str) -> io::Result<String> {
        let req = json!({ "Action": action, "Argument": arg });
        let input = self.input.as_mut().ok_or(io::ErrorKind::BrokenPipe)?;
        writeln!(input, "{req}")?;
        input.flush()?;
        let mut line = String::new();
        Read::by_ref(&mut self.output)
            .take(16 << 20)
            .read_line(&mut line)?;
        if !line.ends_with('\n') {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        Ok(line)
    }
}
impl Drop for Pipe {
    fn drop(&mut self) {
        if self.desk {
            // EOF lets the Desktop worker cancel scoped jobs and flush their
            // audit records. A wedged worker still has a bounded shutdown.
            drop(self.input.take());
            let deadline = Instant::now() + Duration::from_millis(500);
            while Instant::now() < deadline {
                match self.child.try_wait() {
                    Ok(Some(_)) => return,
                    Ok(None) => std::thread::sleep(Duration::from_millis(10)),
                    Err(_) => break,
                }
            }
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

static DESK: Mutex<Option<Pipe>> = Mutex::new(None);
static UPDATES: Mutex<Option<Pipe>> = Mutex::new(None);
static PIPE: Mutex<Option<Pipe>> = Mutex::new(None);

fn request(action: &str, arg: &str) -> io::Result<String> {
    let is_desk = action.starts_with("desk.");
    let (pipe, mode) = if action.starts_with("deb.") {
        (&UPDATES, "--updates")
    } else if is_desk {
        (&DESK, "--desk")
    } else {
        (&PIPE, "--bridge")
    };
    let mut pipe = pipe.lock().map_err(|_| io::Error::other("unavailable"))?;
    if pipe.is_none() {
        *pipe = Some(Pipe::spawn(mode)?);
    }
    let result = pipe
        .as_mut()
        .unwrap()
        .request(action.strip_prefix("desk.").unwrap_or(action), arg);
    if result.is_err() || matches!(action, "stop" | "stopForUpgrade" | "desk.end") {
        *pipe = None;
        if action == "stopForUpgrade" {
            *DESK.lock().map_err(|_| io::Error::other("unavailable"))? = None;
        }
    }
    result
}

fn native_failure(error: &str) -> String {
    json!({"Error": error}).to_string()
}

async fn worker_request(action: String, arg: String) -> String {
    let failure = if action.starts_with("desk.lab") {
        "无法连接本机后台，请重新连接或检查安装是否完整。"
    } else {
        "无法连接本机打印服务，请重新连接或检查安装是否完整。"
    };
    blocking(move || request(&action, &arg))
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_else(|| native_failure(failure))
}

fn lab_request_fits(action: &str, payload: &Value) -> bool {
    // Match the Go worker's line limit with room for its picker fields.
    json!({"Action": action, "Argument": payload.to_string()})
        .to_string()
        .len()
        < (2 << 20) - 8192
}

async fn lab_request(action: String, arg: String) -> String {
    // The app may supply operation data. Only this native module can attach
    // a path from the system picker or complete the one-use picker ticket.
    let Ok(Value::Object(input)) = serde_json::from_str::<Value>(&arg) else {
        return native_failure("无效的机房操作请求");
    };
    if action == "desk.labPickTicket" {
        return native_failure("请先打开系统文件选择对话框");
    }
    let mut payload = json!({ "path": input.get("path"), "siteId": input.get("siteId"), "body": input.get("body") });
    if !lab_request_fits(&action, &payload) {
        return native_failure("本次机房数据过大，请缩小操作范围或改用文件导入。");
    }
    let mode = payload["body"]["mode"]
        .as_str()
        .unwrap_or_default()
        .to_owned();
    let dialog = match action.as_str() {
        "desk.labImport" if payload["body"]["text"].is_null() => Some(
            OpenDialog::files()
                .filter(FileFilter::new("队伍名单", ["xlsx", "csv", "tsv"]))
                .title("选择机房名单表格"),
        ),
        "desk.labBadge" => Some(
            OpenDialog::files()
                .filter(FileFilter::new("学校校徽", ["png", "jpg", "jpeg"]))
                .title("选择本场候赛校徽"),
        ),
        "desk.labRemotePick" => match mode.as_str() {
            "upload" => Some(OpenDialog::files().title("选择要分发的文件")),
            "uploadFolder" => Some(OpenDialog::folders().title("选择要分发的目录")),
            "download" => Some(OpenDialog::folders().title("选择收取文件的保存目录")),
            _ => return native_failure("无效的文件选择请求"),
        },
        _ => None,
    };
    if dialog.is_none()
        && !matches!(
            action.as_str(),
            "desk.labExportCsv" | "desk.labTemplate" | "desk.labExportLabels"
        )
    {
        return worker_request(action, payload.to_string()).await;
    }
    let purpose = action.strip_prefix("desk.").unwrap_or_default();
    let ticket_request = json!({
        "path": payload["path"],
        "siteId": payload["siteId"],
        "body": { "purpose": purpose, "mode": mode }
    });
    let reply = worker_request("desk.labPickTicket".into(), ticket_request.to_string()).await;
    let Ok(ticket_reply) = serde_json::from_str::<Value>(&reply) else {
        return native_failure("无法校验本机文件选择");
    };
    let Some(ticket) = ticket_reply["data"]["ticket"].as_str() else {
        return reply;
    };
    let chosen = if let Some(dialog) = dialog {
        pick_paths(dialog)
            .await
            .map(|paths| paths.and_then(|paths| paths.into_iter().next()))
    } else if action == "desk.labExportLabels" {
        pick_save_path(
            SaveDialog::new()
                .title("保存可打印桌签")
                .file_name("HCB-已发布桌签.html")
                .filter(FileFilter::new("可打印桌签", ["html"])),
        )
        .await
    } else if action == "desk.labTemplate" {
        pick_save_path(
            SaveDialog::new()
                .title("保存机房与队伍导入模板")
                .file_name("HCB-机房与队伍导入模板.xlsx")
                .filter(FileFilter::new("Excel", ["xlsx"])),
        )
        .await
    } else {
        pick_save_path(
            SaveDialog::new()
                .title("导出座位表")
                .file_name("HCB-座位表.csv")
                .filter(FileFilter::new("CSV", ["csv"])),
        )
        .await
    };
    payload["NativePick"] = json!(ticket);
    match chosen {
        Ok(Some(path)) => {
            let Some(path) = path.to_str() else {
                return native_failure("所选路径包含无法读取的字符");
            };
            payload["NativePath"] = json!(path);
        }
        Ok(None) => {}
        Err(_) => {
            let _ = worker_request(action, payload.to_string()).await;
            return native_failure("系统文件对话框不可用，请检查桌面环境的文件选择服务。");
        }
    }
    worker_request(action, payload.to_string()).await
}

/// Private link between the bundled Desktop UI and its companion workers.
#[module]
pub struct Station;

#[module]
impl Station {
    /// Never pass raw command errors, environment data or credentials into the view.
    pub async fn request(action: String, arg: String) -> String {
        if action.starts_with("desk.lab") {
            lab_request(action, arg).await
        } else {
            worker_request(action, arg).await
        }
    }
}

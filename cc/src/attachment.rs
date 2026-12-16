//! Only explicit downloads of contest attachments. Contestant code never uses this API.
use ring::digest::{SHA256, digest};
use serde_json::{Value, json};
use std::{fs, io::Write, path::Path};
fn private(dir: &Path) -> Result<(), &'static str> {
    let mut opts = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        opts.mode(0o700);
    }
    opts.recursive(true)
        .create(dir)
        .map_err(|_| "无法创建附件目录，请检查个人文件夹")
}
pub fn download(base: &str, reply: &Value) -> Result<Value, &'static str> {
    use base64::prelude::*;
    let label = reply["problem"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 8 && s.bytes().all(|b| b.is_ascii_uppercase()))
        .ok_or("附件题号无效")?;
    let ext = reply["name"]
        .as_str()
        .and_then(|s| s.rsplit('.').next())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(
        ext.as_str(),
        "pdf"
            | "txt"
            | "png"
            | "jpg"
            | "jpeg"
            | "zip"
            | "in"
            | "out"
            | "csv"
            | "md"
            | "gif"
            | "webp"
            | "cpp"
            | "h"
            | "hpp"
            | "java"
            | "py"
            | "c"
    ) {
        return Err("不支持这种附件类型，请联系裁判");
    }
    let bytes = BASE64_STANDARD
        .decode(reply["data"].as_str().ok_or("未收到附件")?)
        .map_err(|_| "附件内容不完整")?;
    let dir = std::env::home_dir()
        .ok_or("找不到个人文件夹")?
        .join("HCB CC")
        .join("Attachments");
    private(&dir)?;
    let id = digest(&SHA256, format!("{}:{}", base, reply["name"]).as_bytes());
    for seq in 1..=999 {
        let path = dir.join(format!(
            "{label}-{:02x}{:02x}-{seq}.{ext}",
            id.as_ref()[0],
            id.as_ref()[1]
        ));
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut f) => {
                if f.write_all(&bytes).and_then(|_| f.sync_all()).is_err() {
                    drop(f);
                    let _ = fs::remove_file(&path);
                    return Err("附件未写入，请核对磁盘空间");
                }
                return Ok(json!({"path":path}));
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return Err("无法写入附件"),
        }
    }
    Err("请先整理附件文件夹")
}

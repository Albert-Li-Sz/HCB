//! Save only a fresh response from the authenticated contest. The webview
//! supplies a record id, never a destination, filename or source text.
use serde_json::{Value, json};
use std::{fs, io::Write, path::Path};

pub fn record_id(arg: &Value) -> Result<&str, &'static str> {
    arg["rid"]
        .as_str()
        .filter(|id| id.len() == 24 && id.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("提交编号无效")
}

fn extension(lang: &Value) -> &str {
    // Older language definitions can use a variant key instead of code_file.
    for value in [&lang["ext"], &lang["key"]] {
        let key = value.as_str().unwrap_or("").split('.').next().unwrap_or("");
        match key {
            "cpp" | "cc" | "cxx" | "c" | "java" | "kt" | "go" | "rs" | "cs" | "py" | "pas"
            | "ts" | "js" | "rb" | "swift" | "lua" | "hs" | "scala" | "ml" | "f90" | "zig" => {
                return key;
            }
            "python" | "py3" | "pypy" => return "py",
            "kotlin" => return "kt",
            "rust" => return "rs",
            "fpc" => return "pas",
            "node" => return "js",
            _ => {}
        }
    }
    "txt"
}

fn private_dir(path: &Path) -> Result<(), &'static str> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    let error = "无法安全创建提交目录，请检查个人文件夹";
    if let Err(e) = builder.create(path) {
        if e.kind() != std::io::ErrorKind::AlreadyExists {
            return Err(error);
        }
    }
    let metadata = path.symlink_metadata().map_err(|_| error)?;
    if !metadata.is_dir() {
        return Err(error);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return Err(error);
        }
    }
    Ok(())
}

pub fn download(arg: &Value, reply: &Value) -> Result<Value, &'static str> {
    save(&std::env::home_dir().ok_or("找不到个人文件夹")?, arg, reply)
}

fn save(home: &Path, arg: &Value, reply: &Value) -> Result<Value, &'static str> {
    let rid = record_id(arg)?;
    if record_id(reply)? != rid {
        return Err("返回的提交编号不匹配");
    }
    let label = reply["problem"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 8 && s.bytes().all(|b| b.is_ascii_uppercase()))
        .ok_or("提交题号无效")?;
    let code = reply["code"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("本次提交无可下载的代码")?;
    let ext = extension(&reply["lang"]);
    let root = home.join("HCB CC");
    let dir = root.join("Submissions");
    private_dir(&root)?;
    private_dir(&dir)?;
    let mut options = fs::OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    for i in 0..1000 {
        let suffix = if i == 0 {
            String::new()
        } else {
            format!("-{i}")
        };
        let path = dir.join(format!("{label}-{rid}{suffix}.{ext}"));
        let mut file = match options.open(&path) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return Err("无法写入提交代码，请检查个人文件夹权限"),
        };
        if file
            .write_all(code.as_bytes())
            .and_then(|_| file.sync_all())
            .is_err()
        {
            drop(file);
            let _ = fs::remove_file(&path);
            return Err("代码下载失败，请检查磁盘空间");
        }
        return Ok(json!({"path":path}));
    }
    Err("同名文件过多，请先整理提交目录")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_matching_source_is_saved_verbatim_without_overwriting() {
        let home = std::env::temp_dir().join(format!("cc-submission-{}", std::process::id()));
        fs::create_dir(&home).unwrap();
        let rid = "1234567890abcdef12345678";
        let arg = json!({"rid":rid,"code":"draft","path":"unsafe"});
        let code = "// 示例\r\nint main() {}\n";
        let mut reply =
            json!({"rid":rid,"code":code,"lang":{"key":"cc.cc17o2","ext":"cpp"},"problem":"AB"});
        assert!(save(&home, &json!({"rid":"../x"}), &reply).is_err());
        assert!(save(&home, &json!({"rid":"aaaaaaaaaaaaaaaaaaaaaaaa"}), &reply).is_err());
        reply["problem"] = json!("../A");
        assert!(save(&home, &arg, &reply).is_err());
        assert!(!home.join("HCB CC").exists());
        reply["problem"] = json!("AB");
        for suffix in ["", "-1"] {
            let result = save(&home, &arg, &reply).unwrap();
            let path = home
                .join("HCB CC/Submissions")
                .join(format!("AB-{rid}{suffix}.cpp"));
            assert_eq!(result, json!({"path":path}));
            assert_eq!(fs::read_to_string(&path).unwrap(), code);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(path.metadata().unwrap().permissions().mode() & 0o077, 0);
            }
        }
        #[cfg(unix)]
        {
            fs::remove_dir_all(home.join("HCB CC/Submissions")).unwrap();
            std::os::unix::fs::symlink(&home, home.join("HCB CC/Submissions")).unwrap();
            assert!(save(&home, &arg, &reply).is_err());
        }
        fs::remove_dir_all(home).unwrap();
    }
    #[test]
    fn language_variants_and_untrusted_extensions() {
        assert_eq!(extension(&json!({"key":"py.py3","ext":"py3"})), "py");
        assert_eq!(extension(&json!({"key":"rust","ext":"../../exe"})), "rs");
        assert_eq!(extension(&json!({"key":"custom","ext":"exe"})), "txt");
    }
}

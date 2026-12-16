//! Local execution of a contestant's own code, by explicit request. This is not a sandbox.
use serde_json::{Value, json};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
static CURRENT: Mutex<Option<(u64, Arc<AtomicBool>)>> = Mutex::new(None);
struct Job(PathBuf);
impl Drop for Job {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
        *CURRENT.lock().unwrap_or_else(|p| p.into_inner()) = None;
    }
}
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
fn execute(
    dir: &Path,
    exe: &Path,
    args: &[&str],
    input: &str,
    limit: u64,
    stop: &Arc<AtomicBool>,
) -> Result<Value, &'static str> {
    if stop.load(Ordering::Acquire) {
        return Err("已停止运行");
    }
    let mut cmd = Command::new(exe);
    cmd.current_dir(dir)
        .args(args)
        .stdin(Stdio::piped())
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
    let mut child = cmd
        .spawn()
        .map_err(|_| "无法启动，请检查本机编译器或运行环境")?;
    let mut stdin = child.stdin.take().unwrap();
    let input = input.to_owned();
    thread::spawn(move || {
        let _ = stdin.write_all(input.as_bytes());
    });
    let overflow = Arc::new(AtomicBool::new(false));
    let out = pipe(child.stdout.take().unwrap(), overflow.clone());
    let err = pipe(child.stderr.take().unwrap(), overflow.clone());
    let mut reason = "";
    let status = loop {
        if let Ok(Some(s)) = child.try_wait() {
            break Some(s);
        }
        if stop.load(Ordering::Acquire) {
            reason = "已停止运行"
        } else if start.elapsed() >= Duration::from_secs(limit) {
            reason = "运行超时"
        } else if overflow.load(Ordering::Acquire) {
            reason = "输出超过 64 KiB"
        } else {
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
            return Err("程序的子进程仍占用输出管道，请检查代码");
        }
        thread::sleep(Duration::from_millis(1));
    }
    let stdout = out.join().unwrap_or_default();
    let stderr = err.join().unwrap_or_default();
    if overflow.load(Ordering::Acquire) {
        reason = "输出超过 64 KiB"
    } else if reason.is_empty() && !status.is_some_and(|s| s.success()) {
        reason = "程序异常结束"
    }
    Ok(json!({"out":stdout,"err":stderr,"ms":start.elapsed().as_millis(),"reason":reason}))
}
const PYTHON_STDIN: &str = r#"import os, sys
n = int(sys.argv[1])
src = bytearray()
while len(src) < n:
    part = os.read(0, n - len(src))
    if not part:
        raise EOFError("incomplete source")
    src.extend(part)
sys.argv[:] = ['answer.py']
exec(compile(src, 'answer.py', 'exec'), {'__name__': '__main__', '__file__': 'answer.py'})
"#;
const NODE_STDIN: &str = r#"const fs = require('fs');
const src = Buffer.alloc(Number(process.argv[1]));
for (let pos = 0; pos < src.length;) {
    const n = fs.readSync(0, src, pos, src.length - pos, null);
    if (!n) throw Error('incomplete source');
    pos += n;
}
process.argv[1] = 'answer.js';
new Function('exports', 'require', 'module', '__filename', '__dirname',
    src.toString('utf8')).call(exports, exports, require, module, 'answer.js', process.cwd());
"#;

pub fn tools() -> Value {
    // Probe only the same executables as the runner. Never accept a program name from a page.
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
            let res = execute(
                &std::env::temp_dir(),
                &path,
                &[flag],
                "",
                2,
                &Arc::new(AtomicBool::new(false)),
            )
            .ok()?;
            if res["reason"] != "" {
                return None;
            }
            let out = res["out"].as_str()?.trim();
            let text = if out.is_empty() {
                res["err"].as_str()?.trim()
            } else {
                out
            };
            if lang == "python" && !text.starts_with("Python 3.") {
                return None;
            }
            Some(text.lines().next()?.chars().take(96).collect::<String>())
        });
        results.insert(lang.to_string(), json!(line));
    }
    Value::Object(results)
}
pub fn dispatch(action: &str, arg: &Value) -> Result<Value, &'static str> {
    let id = arg["id"].as_u64().ok_or("缺少运行编号")?;
    let mut guard = CURRENT.lock().map_err(|_| "本地运行暂不可用")?;
    if action == "stop" {
        if let Some((v, stop)) = guard.as_ref() {
            if *v == id {
                stop.store(true, Ordering::Release)
            }
        }
        return Ok(json!({}));
    }
    if guard.is_some() {
        return Err("请先停止上一次运行");
    }
    let code = arg["code"]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 1 << 20)
        .ok_or("请先填写代码，最多 1 MiB")?;
    let inputs = arg["inputs"]
        .as_array()
        .filter(|a| {
            !a.is_empty()
                && a.len() <= 20
                && a.iter()
                    .all(|v| v.as_str().is_some_and(|s| s.len() <= 1 << 20))
        })
        .ok_or("一次最多 20 组，每组输入不超过 1 MiB")?;
    let mut bytes = [0; 16];
    use ring::rand::SecureRandom;
    ring::rand::SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "无法生成工作目录")?;
    let dir = std::env::temp_dir().join(format!("hcb-cc-{:032x}", u128::from_ne_bytes(bytes)));
    let mut opts = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        opts.mode(0o700);
    }
    opts.create(&dir).map_err(|_| "无法创建临时目录")?;
    let _job = Job(dir.clone());
    let stop = Arc::new(AtomicBool::new(false));
    *guard = Some((id, stop.clone()));
    drop(guard);
    let bin = if cfg!(windows) {
        "answer.exe"
    } else {
        "answer"
    };
    let mut exe = dir.join(bin);
    let mut params = vec![];
    // Compilers that support stdin receive the source over a pipe. Interpreters
    // consume exactly the source prefix, leaving stdin available for the test case.
    // Never pass contestant code on the command line or in environment variables.
    let length = code.len().to_string();
    let (src, compiler, args) = match arg["language"].as_str().unwrap_or("") {
        "cpp" => (
            None,
            Some(tool(&["g++", "clang++"]).ok_or("未找到 g++ 或 clang++，安装后请重启 CC")?),
            vec![
                match arg["standard"].as_str() {
                    Some("20") => "-std=c++20",
                    Some("23") => "-std=c++23",
                    _ => "-std=c++17",
                },
                "-x",
                "c++",
                "-",
                "-o",
                bin,
            ],
        ),
        "c" => (
            None,
            Some(tool(&["gcc", "clang"]).ok_or("未找到 gcc 或 clang")?),
            vec!["-std=c17", "-x", "c", "-", "-o", bin],
        ),
        "rust" => (
            None,
            Some(tool(&["rustc"]).ok_or("未找到 rustc")?),
            vec!["--edition=2021", "-", "-o", bin],
        ),
        "go" => (
            Some("answer.go"),
            Some(tool(&["go"]).ok_or("未找到 Go")?),
            vec!["build", "-o", bin, "answer.go"],
        ),
        "java" => {
            exe = tool(&["java"]).ok_or("未找到 Java")?;
            params = vec!["-cp", ".", "Main"];
            (
                Some("Main.java"),
                Some(tool(&["javac"]).ok_or("未找到 javac")?),
                vec!["-encoding", "UTF-8", "-proc:none", "Main.java"],
            )
        }
        "python" => {
            exe = tool(&["python3", "python"]).ok_or("未找到 Python 3")?;
            params = vec!["-I", "-B", "-c", PYTHON_STDIN, &length];
            (None, None, vec![])
        }
        "javascript" => {
            exe = tool(&["node"]).ok_or("未找到 Node.js")?;
            params = vec!["-e", NODE_STDIN, &length];
            (None, None, vec![])
        }
        _ => return Err("本机暂不支持这种语言的试运行，仍可按本场规则提交"),
    };
    let mut build = Value::Null;
    if let Some(cc) = compiler.as_ref() {
        build = if let Some(name) = src {
            // javac and go build require a named input. Keep it private and
            // unlink it before starting the program, including on compiler error.
            let path = dir.join(name);
            fs::write(&path, code).map_err(|_| "无法准备临时编译文件")?;
            let result = execute(&dir, cc, &args, "", 30, &stop);
            fs::remove_file(&path).map_err(|_| "无法清理临时编译文件")?;
            result?
        } else {
            execute(&dir, cc, &args, code, 30, &stop)?
        };
        if build["reason"] != "" {
            return Ok(json!({"build":build,"rows":[]}));
        }
    }
    let mut rows = vec![];
    for input in inputs {
        let input = input.as_str().unwrap();
        let combined;
        let data = if compiler.is_none() {
            combined = [code, input].concat();
            &combined
        } else {
            input
        };
        let row = execute(&dir, &exe, &params, data, 4, &stop)?;
        let failed = row["reason"] != "";
        rows.push(row);
        if failed {
            break;
        }
    }
    Ok(json!({"build":build,"rows":rows}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn run_and_limit() {
        assert!(
            dispatch(
                "run",
                &json!({"id":1,"language":"../../bin/sh","code":"echo","inputs":[""]})
            )
            .is_err()
        );
        for (lang, tools, sample) in [
            (
                "c",
                &["gcc", "clang"][..],
                "#include <stdio.h>\nint main(void){int n;scanf(\"%d\",&n);printf(\"%d\\n\",n+1);}",
            ),
            (
                "cpp",
                &["g++", "clang++"][..],
                "#include <iostream>\nint main(){int n;std::cin>>n;std::cout<<n+1<<'\\n';}",
            ),
            (
                "rust",
                &["rustc"][..],
                "fn main(){let mut s=String::new();std::io::stdin().read_line(&mut s).unwrap();println!(\"{}\",s.trim().parse::<i32>().unwrap()+1);}",
            ),
            (
                "javascript",
                &["node"][..],
                "// 水豚\nconst fs=require('fs');if(fs.existsSync('answer.js'))throw Error();console.log(+fs.readFileSync(0,'utf8')+1)",
            ),
            (
                "java",
                &["javac"][..],
                "class Main { public static void main(String[] args){ if(new java.io.File(\"Main.java\").exists())throw new Error();System.out.println(new java.util.Scanner(System.in).nextInt()+1);}}",
            ),
            (
                "go",
                &["go"][..],
                "package main\nimport (\"fmt\";\"os\")\nfunc main(){if _,e:=os.Stat(\"answer.go\");e==nil{panic(0)};var n int;fmt.Scan(&n);fmt.Println(n+1)}",
            ),
        ] {
            if tool(tools).is_none() {
                continue;
            }
            let v = dispatch(
                "run",
                &json!({"id":1,"language":lang,"code":sample,"inputs":["7\n"]}),
            )
            .unwrap();
            assert_eq!(
                v["rows"][0]["out"].as_str().unwrap_or_default().trim(),
                "8",
                "{lang}: {v}"
            );
        }
        if tool(&["python3", "python"]).is_none() {
            return;
        }
        let run = |code: &str| {
            dispatch(
                "run",
                &json!({"id":2,"language":"python","code":code,"inputs":["42\n","7\n"]}),
            )
            .unwrap()
        };
        let v = run(
            "# 水豚\nimport os\nassert not os.path.exists('answer.py')\nprint(int(input()) + 1)",
        );
        let expected = if cfg!(windows) { "8\r\n" } else { "8\n" };
        assert_eq!(v["rows"][1]["out"], expected);
        assert_eq!(
            run("print('x'*70000)")["rows"][0]["reason"],
            "输出超过 64 KiB"
        );
        let worker = thread::spawn(move || run("while True: pass"));
        for _ in 0..100 {
            if CURRENT.lock().unwrap().is_some() {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        thread::sleep(Duration::from_millis(120));
        dispatch("stop", &json!({"id":2})).unwrap();
        assert_eq!(worker.join().unwrap()["rows"][0]["reason"], "已停止运行");
    }
}

//! A contest-scoped transport. Browser cookies and site credentials never enter CC.
mod attachment;
mod commands;
mod reader;
mod runner;
#[cfg(target_os = "linux")]
mod update_pipe;
mod version;
use nsh_base as _;
use nsh_core::prelude::*;
use serde_json::{Value, json};
use std::{sync::Mutex, time::Duration};
use url::Url;

#[native_module("hcb/contest")]
fn native(registry: &mut Registry) {
    registry.module::<Contest>();
}

#[derive(Default)]
struct Session {
    base: String,
    proof: String,
    agent: Option<ureq::Agent>,
    commands: Option<commands::Bridge>,
}
static SESSION: Mutex<Option<Session>> = Mutex::new(None);
type SessionLock<'a> = std::sync::MutexGuard<'a, Option<Session>>;
type CommandOwner<'a> = Option<&'a std::sync::Weak<()>>;
const CHANGED: &str = "CC 会话已变更，请重新核对比赛和队伍";

fn check_owner(session: &Session, owner: CommandOwner<'_>) -> Result<(), &'static str> {
    if let Some(id) = owner {
        if !session
            .commands
            .as_ref()
            .is_some_and(|v| id.ptr_eq(&std::sync::Arc::downgrade(&v.active)) && v.current())
        {
            return Err(CHANGED);
        }
    }
    Ok(())
}

fn contest_url(input: &str) -> Result<String, &'static str> {
    let input = input.trim();
    let bad = "请使用完整的 HTTP 或 HTTPS 比赛地址，网址中不要包含账号和密码";
    let (scheme, rest) = input.split_once("://").ok_or(bad)?;
    if !matches!(scheme.to_ascii_lowercase().as_str(), "https" | "http")
        || rest.starts_with('/')
        || input.contains('\\')
        || input.chars().any(char::is_control)
    {
        return Err(bad);
    }
    let mut url = Url::parse(input).map_err(|_| bad)?;
    if !url.username().is_empty()
        || url.password().is_some()
        || !url.has_host()
        || !matches!(url.scheme(), "http" | "https")
    {
        return Err(bad);
    }
    let parts: Vec<_> = url.path().trim_end_matches('/').split('/').collect();
    let tid = match parts.as_slice() {
        ["", "contest", id] | ["", "contest", id, "cc" | "problems"] => *id,
        ["", "d", domain, "contest", id] | ["", "d", domain, "contest", id, "cc" | "problems"]
            if !domain.is_empty()
                && !["%2f", "%5c", "%00"]
                    .iter()
                    .any(|part| domain.to_ascii_lowercase().contains(part)) =>
        {
            *id
        }
        _ => "",
    };
    if tid.len() != 24 || !tid.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("请复制比赛详情页地址，地址中应包含 /contest/ 和比赛编号");
    }
    let path = format!(
        "{}/contest/{}",
        url.path().rsplit_once("/contest/").unwrap().0,
        tid.to_ascii_lowercase()
    );
    url.set_path(&path);
    url.set_query(None);
    url.set_fragment(None);
    Ok(url.to_string())
}

fn preset() -> String {
    let configured = std::env::var("HCB_CC_CONTEST").ok().or_else(|| {
        let file = if cfg!(windows) {
            std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("HCB CC/contest.txt")
        } else {
            std::path::PathBuf::from(std::env::var_os("HOME")?).join(".config/hcb-cc/contest.txt")
        };
        let meta = file.symlink_metadata().ok()?;
        if !meta.is_file() || meta.len() > 4096 {
            return None;
        }
        std::fs::read_to_string(file).ok()
    });
    configured
        .and_then(|s| contest_url(s.trim_start_matches('\u{feff}')).ok())
        .unwrap_or_default()
}

fn dispatch(action: &str, data: &str) -> Result<Value, &'static str> {
    dispatch_for(action, data, None)
}

// A burst of classroom logins can briefly reset an otherwise healthy
// connection. Retry a read once on a new request, never a submission, print,
// pairing, ticket issuance or any request that returned an HTTP error.
fn retryable(action: &str, err: &ureq::Error) -> bool {
    use std::io::ErrorKind;
    if !matches!(
        action,
        "status"
            | "page"
            | "problem"
            | "file"
            | "history"
            | "receipt"
            | "messages"
            | "printStatus"
            | "cliInfo"
            | "pretestResult"
            | "trialResult"
    ) {
        return false;
    }
    match err {
        ureq::Error::ConnectionFailed | ureq::Error::BodyStalled => true,
        // On macOS a reset during socket setup can surface as EINVAL from
        // TCP_NODELAY or SO_SNDTIMEO. Do not retry general InvalidInput errors.
        #[cfg(target_os = "macos")]
        ureq::Error::Io(e) if e.raw_os_error() == Some(libc::EINVAL) => true,
        ureq::Error::Io(e) => matches!(
            e.kind(),
            ErrorKind::ConnectionReset
                | ErrorKind::ConnectionAborted
                | ErrorKind::UnexpectedEof
                | ErrorKind::BrokenPipe
                | ErrorKind::ConnectionRefused
        ),
        _ => false,
    }
}

fn read_delay(action: &str, jitter: u8) -> Duration {
    // Polls from a whole lab can overflow the listener's accept queue together.
    // Give it time to drain, but keep foreground navigation responsive.
    Duration::from_millis(match action {
        "status" | "receipt" => 500 + 4 * u64::from(jitter),
        _ => 80 + u64::from(jitter),
    })
}

// A delayed poll must not block a last-second submission, or silently follow
// the user to a different team, contest or command window.
fn wait_for_read<'a>(
    state: &'a Mutex<Option<Session>>,
    lock: SessionLock<'a>,
    owner: CommandOwner<'_>,
    wait: impl FnOnce(),
) -> Result<SessionLock<'a>, &'static str> {
    let previous = lock.as_ref().ok_or(CHANGED)?;
    let base = previous.base.clone();
    let proof = previous.proof.clone();
    drop(lock);
    wait();
    let lock = state.lock().map_err(|_| "请重新启动 HCB CC")?;
    let current = lock.as_ref().ok_or(CHANGED)?;
    if proof.is_empty() || current.base != base || current.proof != proof {
        return Err(CHANGED);
    }
    check_owner(current, owner)?;
    Ok(lock)
}

fn send_once(
    session: &Session,
    agent: &ureq::Agent,
    action: &str,
    data: &str,
) -> Result<(ureq::http::StatusCode, String), ureq::Error> {
    let mut request = agent
        .post(format!("{}/cc/{}", session.base, action))
        .header("Accept", "application/json")
        .header("Content-Type", "application/json")
        .header("Referer", &session.base);
    if !session.proof.is_empty() {
        request = request.header("X-HCB-CC", &session.proof);
    }
    let mut response = request.send(data)?;
    let status = response.status();
    if status.is_redirection() {
        return Ok((status, String::new()));
    }
    let body = response
        .body_mut()
        .with_config()
        .limit(if action == "file" { 32 << 20 } else { 8 << 20 })
        .read_to_string();
    // Preserve a rejection even if the error page was truncated.
    Ok((
        status,
        if status.is_success() {
            body?
        } else {
            body.unwrap_or_default()
        },
    ))
}

fn post_contest<'a>(
    state: &'a Mutex<Option<Session>>,
    mut lock: SessionLock<'a>,
    action: &str,
    data: &str,
    owner: CommandOwner<'_>,
) -> Result<(SessionLock<'a>, ureq::http::StatusCode, String), &'static str> {
    use ring::rand::SecureRandom;
    let mut retried = false;
    loop {
        let session = lock.as_ref().ok_or("请先连接比赛")?;
        let agent = session.agent.as_ref().ok_or("请先连接比赛")?;
        let started = std::time::Instant::now();
        let result = send_once(session, agent, action, data);
        if !retried
            && started.elapsed() < Duration::from_secs(2)
            && result.as_ref().is_err_and(|err| retryable(action, err))
        {
            retried = true;
            let mut jitter = [100];
            let _ = ring::rand::SystemRandom::new().fill(&mut jitter);
            lock = wait_for_read(state, lock, owner, || {
                std::thread::sleep(read_delay(action, jitter[0]))
            })?;
            continue;
        }
        if action == "exit" {
            *lock = Some(Session::default());
        }
        let (status, content) = result.map_err(|err| match err {
            ureq::Error::BodyExceedsLimit(_) => "服务器回复内容过大",
            _ => "暂时无法连接 Hydro，请检查网络和比赛地址",
        })?;
        return Ok((lock, status, content));
    }
}

fn dispatch_for(action: &str, data: &str, owner: CommandOwner<'_>) -> Result<Value, &'static str> {
    let mut arg: Value = serde_json::from_str(data).map_err(|_| "请求内容无效")?;
    if action == "home" {
        return Ok(json!({"address":preset(),"version":env!("CARGO_PKG_VERSION")}));
    }
    if action == "version" {
        let base = arg["address"].as_str().and_then(|s| contest_url(s).ok());
        return version::inspect(base.as_deref());
    }
    #[cfg(target_os = "linux")]
    if action == "linuxUpdate" {
        return update_pipe::call(&arg);
    }
    if action == "tools" {
        return Ok(runner::tools());
    }
    if action == "pdfSearch" {
        return reader::search(&arg);
    }
    if action == "pdfPage" {
        return reader::page(&arg, None);
    }
    let mut lock = SESSION.lock().map_err(|_| "请重新启动 HCB CC")?;
    let session = lock.get_or_insert_with(Session::default);
    check_owner(session, owner)?;
    if matches!(action, "connect" | "exit") {
        reader::clear();
    }
    if action == "theme" && !session.proof.is_empty() {
        let filename = arg["name"]
            .as_str()
            .filter(|s| {
                let mut path = s.rsplit('/');
                let leaf = path.next().unwrap_or("");
                s.len() < 200
                    && (leaf.starts_with("theme-") || leaf.starts_with("theme."))
                    && leaf.ends_with(".css")
                    && leaf
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
                    && path.all(|p| {
                        !p.is_empty()
                            && p.bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
                    })
            })
            .ok_or("主题名称无效")?;
        let url = Url::parse(&session.base)
            .and_then(|u| u.join(&format!("/{filename}")))
            .map_err(|_| "主题地址无效")?;
        let mut response = session
            .agent
            .as_ref()
            .ok_or("请先连接比赛")?
            .get(url.as_str())
            .call()
            .map_err(|_| "无法加载 Hydro 主题")?;
        if !response.status().is_success() {
            return Err("站点没有提供对应的 Hydro 主题");
        }
        let mut css = response
            .body_mut()
            .with_config()
            .limit(4 << 20)
            .read_to_string()
            .map_err(|_| "主题加载失败")?;
        // Only the installed theme's fixed icon font may cross into the isolated frame.
        // Do not resolve arbitrary CSS URLs or forward the contest credential to static assets.
        use base64::prelude::*;
        let font = url
            .join("/hydro-icons.woff2")
            .ok()
            .and_then(|u| session.agent.as_ref()?.get(u.as_str()).call().ok())
            .filter(|r| r.status().is_success())
            .and_then(|mut r| {
                r.body_mut()
                    .with_config()
                    .limit(512 << 10)
                    .read_to_vec()
                    .ok()
            })
            .filter(|bytes| bytes.starts_with(b"wOF2"));
        match font {
            Some(bytes) => css.push_str(&format!("@font-face{{font-family:hydro-icons;src:url(data:font/woff2;base64,{}) format('woff2');font-weight:400;font-style:normal}}",BASE64_STANDARD.encode(bytes))),
            None => css.push_str(".icon:before{display:none!important}"),
        }
        return Ok(json!({"css":css}));
    }
    match action {
        "connect" => {
            let base = contest_url(arg["address"].as_str().unwrap_or(""))?;
            version::check(&base)?;
            *session = Session {
                base,
                proof: String::new(),
                commands: None,
                agent: Some(
                    ureq::Agent::config_builder()
                        .max_redirects(0)
                        .timeout_global(Some(Duration::from_secs(15)))
                        .http_status_as_error(false)
                        .build()
                        .into(),
                ),
            };
            arg = json!({"manual":arg["manual"]==true,"client":env!("CARGO_PKG_VERSION"),"build":arg["build"],"protocol":2});
        }
        "exit" if session.proof.is_empty() => {
            *lock = None;
            return Ok(json!({"exited":true}));
        }
        "enter" if !session.proof.is_empty() => {
            version::check(&session.base)?;
        }
        "cliInfo" if owner.is_some() && !session.proof.is_empty() => {}
        "urgent" | "status" | "board" | "page" | "problem" | "submit" | "receipt" | "history"
        | "exit" | "messages" | "read" | "ask" | "print" | "printStatus" | "file" | "capture"
        | "closeCapture" | "ping" | "check" | "trial" | "trialPrint" | "trialResult"
        | "trialConfig" | "pretest" | "pretestResult"
            if !session.proof.is_empty() => {}
        _ => return Err("请先连接本场比赛"),
    }
    let (mut lock, status, content) =
        post_contest(&SESSION, lock, action, &arg.to_string(), owner)?;
    let session = lock.as_mut().ok_or(CHANGED)?;
    if status.is_redirection() {
        return Err("比赛地址发生跳转，请直接填写最终的 Hydro 比赛地址");
    }
    if action == "status" && status.as_u16() == 403 {
        *session = Session::default();
        reader::clear();
    }
    let mut reply: Value = match serde_json::from_str(&content) {
        Ok(body) => body,
        Err(_) if !status.is_success() => json!({"error":"请求被拒绝，请核对参赛权限和比赛地址"}),
        Err(_) => return Err("无法读取服务器回复，请检查站点是否安装新版 HCB 插件"),
    };
    if !status.is_success() || !reply.is_object() || reply.get("error").is_some() {
        let reason = reply["error"]
            .as_str()
            .or_else(|| reply["error"]["message"].as_str())
            .unwrap_or("请求失败，请检查参赛权限和插件版本");
        return Ok(json!({"error":reason,"status":status.as_u16()}));
    }
    if action == "connect" {
        if reply["protocol"] != 2 {
            return Err("本站插件与当前 CC 版本不匹配，请联系工作人员升级插件");
        }
        let proof = reply["proof"].take();
        session.proof = proof
            .as_str()
            .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or("站点未返回有效授权")?
            .to_owned();
        reply["base"] = json!(session.base);
    }
    if matches!(action, "enter" | "status") {
        if !matches!(reply["stage"].as_str(), Some("running" | "ended"))
            || !(reply["cli"]["submit"] == true || reply["cli"]["print"] == true)
        {
            session.commands = None;
        } else if session.commands.is_none() && reply["stage"] == "running" {
            session.commands = commands::open().ok();
        }
        reply["commandReady"] = json!(
            session
                .commands
                .as_ref()
                .is_some_and(commands::Bridge::current)
        );
    }
    if matches!(action, "capture" | "board") {
        let secret = reply["ticket"].take();
        let ticket = secret
            .as_str()
            .filter(|s| s.len() == 64 && s.bytes().all(|v| v.is_ascii_hexdigit()))
            .ok_or("未收到本场临时授权")?;
        let page = if action == "capture" {
            "cc-camera"
        } else {
            "cc-board?connect=1"
        };
        let link = format!("{}/{}#{}", session.base, page, ticket);
        reply["url"] = json!(link);
    }
    if action == "file" && arg["view"] == true {
        let book = reader::receive(&reply)?;
        drop(lock);
        return reader::page(&arg, Some(book));
    }
    if action == "file" {
        return attachment::download(&session.base, &reply);
    }
    Ok(reply)
}

/// Private connection to the selected competition.
#[module]
pub struct Contest;

#[module]
impl Contest {
    /// Send a single command without replaying interrupted submissions.
    pub async fn request(action: String, arg: String) -> String {
        blocking(move || dispatch(&action, &arg))
            .await
            .unwrap_or(Err("本机连接异常，请重新连接"))
            .unwrap_or_else(|s| json!({"error":s}))
            .to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_can_recover_but_commands_never_replay() {
        let reset = ureq::Error::Io(std::io::ErrorKind::ConnectionReset.into());
        let invalid = ureq::Error::Io(std::io::ErrorKind::InvalidInput.into());
        #[cfg(unix)]
        let socket_error = ureq::Error::Io(std::io::Error::from_raw_os_error(libc::EINVAL));
        for op in [
            "page",
            "status",
            "problem",
            "receipt",
            "printStatus",
            "history",
        ] {
            assert!(retryable(op, &reset));
            assert!(!retryable(op, &invalid));
            #[cfg(unix)]
            assert_eq!(retryable(op, &socket_error), cfg!(target_os = "macos"));
            assert!(!retryable(op, &ureq::Error::StatusCode(403)));
            assert!(!retryable(op, &ureq::Error::BodyExceedsLimit(1024)));
        }
        for op in [
            "submit", "print", "enter", "connect", "capture", "board", "exit", "ask", "pretest",
            "urgent", "read", "unknown",
        ] {
            assert!(!retryable(op, &reset));
            #[cfg(unix)]
            assert!(!retryable(op, &socket_error));
        }
        assert!(read_delay("status", 0) > read_delay("problem", u8::MAX));
        assert!(read_delay("receipt", u8::MAX) < Duration::from_secs(2));
    }

    #[test]
    fn a_waiting_poll_yields_to_commands_and_rechecks_the_session() {
        let session = || Session {
            base: "https://oj.example.org/contest/demo".into(),
            proof: "a".repeat(64),
            ..Session::default()
        };
        let state = Mutex::new(Some(session()));
        let lock = wait_for_read(&state, state.lock().unwrap(), None, || {
            // A submit or print can acquire this lock while the poll waits.
            assert!(state.try_lock().unwrap().is_some());
        })
        .unwrap();
        drop(lock);
        for change in ["exit", "contest", "team", "window"] {
            let state = Mutex::new(Some(session()));
            let old = std::sync::Weak::new();
            let owner = (change == "window").then_some(&old);
            let result = wait_for_read(&state, state.lock().unwrap(), owner, || {
                let mut active = state.try_lock().unwrap();
                match change {
                    "exit" => *active = None,
                    "contest" => active.as_mut().unwrap().base.push('2'),
                    "team" => active.as_mut().unwrap().proof = "b".repeat(64),
                    "window" => {}
                    _ => unreachable!(),
                }
            });
            assert_eq!(result.err(), Some(CHANGED));
        }
    }

    #[test]
    fn interrupted_response_is_retried_only_once() {
        use std::io::{BufRead, BufReader, Read, Write};
        use std::net::TcpListener;
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::thread;
        for (action, rejection, recover, expected) in [
            ("problem", false, true, 2),
            ("receipt", false, false, 2),
            ("status", true, false, 1),
            ("print", false, false, 1),
            ("submit", false, false, 1),
        ] {
            let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
            listener.set_nonblocking(true).unwrap();
            let session = Session {
                base: format!("http://{}/contest/demo", listener.local_addr().unwrap()),
                proof: "a".repeat(64),
                agent: Some(
                    ureq::Agent::config_builder()
                        .max_redirects(0)
                        .timeout_global(Some(Duration::from_secs(3)))
                        .http_status_as_error(false)
                        .build()
                        .into(),
                ),
                commands: None,
            };
            let done = AtomicBool::new(false);
            thread::scope(|scope| {
                let server = scope.spawn(|| {
                    let mut attempts = 0;
                    while !done.load(Ordering::Acquire) {
                        let Ok((mut stream, _)) = listener.accept() else {
                            thread::sleep(Duration::from_millis(3));
                            continue;
                        };
                        attempts += 1;
                        stream.set_nonblocking(false).unwrap();
                        stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
                        let mut reader = BufReader::new(&stream);
                        let mut headers = String::new();
                        while !headers.ends_with("\r\n\r\n") {
                            assert!(reader.read_line(&mut headers).unwrap() > 0);
                        }
                        assert!(headers.starts_with(&format!("POST /contest/demo/cc/{action} ")));
                        let mut body = [0; 2];
                        reader.read_exact(&mut body).unwrap();
                        assert_eq!(&body, b"{}");
                        let status = if rejection { "403 Forbidden" } else { "200 OK" };
                        let body = if recover && attempts > 1 { "{}" } else { "{" };
                        write!(stream, "HTTP/1.1 {status}\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{body}").unwrap();
                    }
                    attempts
                });
                let state = Mutex::new(Some(session));
                let result = post_contest(&state, state.lock().unwrap(), action, "{}", None)
                    .map(|(_, status, content)| (status, content));
                done.store(true, Ordering::Release);
                assert_eq!(server.join().unwrap(), expected, "{action}: {result:?}");
                if rejection {
                    assert_eq!(result.unwrap().0.as_u16(), 403);
                } else if recover {
                    assert_eq!(result.unwrap().1, "{}");
                } else {
                    assert!(result.is_err());
                }
            });
        }
    }
    #[test]
    fn links() {
        let tid = "1234567890abcdef12345678";
        let base = format!("https://oj.example.org/d/demo/contest/{tid}");
        assert_eq!(
            contest_url(&format!("{base}/problems?x=1#v")).unwrap(),
            base
        );
        for site in [
            "http://127.0.0.1:18888",
            "http://192.168.1.5:8888/d/test",
            "http://oj.example.org",
            "http://[fd00::1]:8888/d/contest",
        ] {
            let link = format!("{site}/contest/{tid}");
            assert_eq!(contest_url(&format!("{link}/cc/?x=1#abc")).unwrap(), link);
        }
        for url in [
            "ftp://oj.example.org",
            "http://admin:pass@oj.example.org",
            "http:///oj.example.org",
            "http:oj.example.org",
            "ht\ntp://oj.example.org",
            "https://user@oj.example.org",
            "file:///tmp",
            "https://oj.example.org/wrong",
            "https://oj.example.org/d/school%2Fother",
            "https://oj.example.org/d/school%5cother",
            "https://oj.example.org/d/school%00",
        ] {
            assert!(contest_url(&format!("{url}/contest/{tid}")).is_err());
        }
    }
    #[test]
    fn rejects_code_storage() {
        for action in ["load", "store", "save", "folder"] {
            assert!(dispatch(action, r#"{"code":"private"}"#).is_err());
        }
    }
}

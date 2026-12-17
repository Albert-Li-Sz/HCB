//! Admission uses the installed channel, not a UI preference or an installer's
//! "no update" result (which can also mean that this platform was omitted).
use base64::prelude::*;
use ring::signature::{ED25519, UnparsedPublicKey};
use semver::Version;
use serde_json::{Value, json};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

static CONFIG: LazyLock<Value> =
    LazyLock::new(|| serde_json::from_str(include_str!("../nsh.json")).unwrap());
static NEWEST: Mutex<Option<Version>> = Mutex::new(None);
const UNAVAILABLE: &str = "无法确认 HCB CC 最新版本。请检查网络和比赛地址后重试，或联系工作人员。";

fn get(agent: &ureq::Agent, url: &str, limit: u64) -> Option<Vec<u8>> {
    let mut response = agent
        .get(url)
        .header("Cache-Control", "no-cache")
        .call()
        .ok()?;
    if response.status().as_u16() != 200 {
        return None;
    }
    response
        .body_mut()
        .with_config()
        .limit(limit)
        .read_to_vec()
        .ok()
}

fn platform() -> Option<(String, String, String)> {
    let os = std::env::consts::OS;
    let name = format!("{}-{}", os, std::env::consts::ARCH);
    let (suffix, extension) = match os {
        "windows" => ("", "zip"),
        "macos" => ("", "tar.gz"),
        "linux" => {
            let file = std::env::current_exe().ok()?.with_file_name("hcb-package");
            let marker = match std::fs::read_to_string(file) {
                Ok(s) => s,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => "deb".into(),
                _ => return None,
            };
            match marker.trim() {
                "deb" => ("", "deb"),
                "rpm" => ("-rpm", "rpm"),
                "AppImage" => ("-appimage", "AppImage"),
                "tar.gz" => ("-tar", "tar.gz"),
                _ => return None,
            }
        }
        _ => return None,
    };
    Some((format!("{name}{suffix}"), name, extension.into()))
}

fn verify(raw: &[u8], signature: &str, channel: &str) -> Option<Version> {
    if raw.len() > 1 << 20 || signature.len() > 512 {
        return None;
    }
    let key = BASE64_STANDARD
        .decode(CONFIG["updater"]["publicKey"].as_str()?)
        .ok()?;
    let sig = BASE64_STANDARD.decode(signature.trim()).ok()?;
    let signed = [b"nsh-updater-manifest\0".as_slice(), raw].concat();
    UnparsedPublicKey::new(&ED25519, key)
        .verify(&signed, &sig)
        .ok()?;
    let doc: Value = serde_json::from_slice(raw).ok()?;
    let version = Version::parse(doc["version"].as_str()?).ok()?;
    if doc["id"] != CONFIG["id"]
        || !version.build.is_empty()
        || (channel == "preview") == version.pre.is_empty()
    {
        return None;
    }
    let (id, name, ext) = platform()?;
    let asset = &doc["platforms"][id];
    let sha = asset["sha256"].as_str()?;
    let repo = CONFIG["updater"]["github"].as_str()?;
    let expected = format!(
        "https://github.com/{repo}/releases/download/v{version}/HCB-CC-{version}-{name}.{ext}"
    );
    if asset["url"] != expected
        || sha.len() != 64
        || !sha.bytes().all(|v| v.is_ascii_hexdigit())
        || !(1..=2_147_483_648).contains(&asset["size"].as_u64()?)
    {
        return None;
    }
    Some(version)
}

fn mirror(bytes: &[u8], channel: &str, now: u64) -> Option<Version> {
    let doc: Value = serde_json::from_slice(bytes).ok()?;
    if now.abs_diff(doc["checkedAt"].as_u64()?) > 90_000 {
        return None;
    }
    let raw = BASE64_STANDARD.decode(doc["manifest"].as_str()?).ok()?;
    verify(&raw, doc["signature"].as_str()?, channel)
}

fn latest(base: Option<&str>, channel: &str, url: &str) -> Option<(Version, &'static str)> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(7)))
        .build()
        .into();
    let official = || {
        let (raw, sig) = std::thread::scope(|scope| {
            let sig = scope.spawn(|| get(&agent, &format!("{url}.sig"), 512));
            let raw = get(&agent, url, 1 << 20)?;
            Some((raw, sig.join().ok()??))
        })?;
        verify(&raw, std::str::from_utf8(&sig).ok()?, channel)
    };
    if let Some(version) = official() {
        return Some((version, "official"));
    }
    let (site, _) = base?.rsplit_once("/contest/")?;
    let data = get(&agent, &format!("{site}/hcb-cc/version/{channel}"), 2 << 20)?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_millis() as u64;
    Some((mirror(&data, channel, now)?, "contest"))
}

fn is_current(
    installed: &Version,
    latest: Version,
    seen: &mut Option<Version>,
) -> Result<bool, &'static str> {
    if latest < *installed || seen.as_ref().is_some_and(|v| latest < *v) {
        return Err(UNAVAILABLE);
    }
    let current = latest == *installed;
    *seen = Some(latest);
    Ok(current)
}

pub fn inspect(base: Option<&str>) -> Result<Value, &'static str> {
    let installed = Version::parse(env!("CARGO_PKG_VERSION")).map_err(|_| UNAVAILABLE)?;
    let channel = if installed.pre.is_empty() {
        "stable"
    } else {
        "preview"
    };
    let url = CONFIG["updater"]["channels"][channel]
        .as_str()
        .ok_or(UNAVAILABLE)?;
    let (version, source) = latest(base, channel, url).ok_or(UNAVAILABLE)?;
    let mut newest = NEWEST.lock().map_err(|_| UNAVAILABLE)?;
    let current = is_current(&installed, version.clone(), &mut newest)?;
    Ok(json!({"current":current, "source":source, "channel":channel, "latest":version.to_string()}))
}

pub fn check(base: &str) -> Result<(), &'static str> {
    if inspect(Some(base))?["current"] != true {
        return Err("发现新版 HCB CC。请返回连接页，点击「版本与更新」安装新版后重新入场。");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires the published update service"]
    fn published_release() {
        let proof = inspect(None).unwrap();
        assert_eq!(proof["source"], "official");
        assert_eq!(proof["current"], true);
        eprintln!("verified: {proof}");
    }

    #[test]
    fn unavailable_origin_uses_the_selected_domain_only() {
        use std::io::{BufRead, BufReader, Write};
        use std::net::TcpListener;
        let site = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!(
            "http://{}/d/demo/contest/{}",
            site.local_addr().unwrap(),
            "1".repeat(24)
        );
        let origin = format!("http://{}/official", site.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            for _ in 0..3 {
                let (mut stream, _) = site.accept().unwrap();
                let mut req = BufReader::new(&stream);
                let mut line = String::new();
                req.read_line(&mut line).unwrap();
                for header in req.lines() {
                    if header.unwrap().is_empty() {
                        break;
                    }
                }
                if line.starts_with("GET /official") {
                    stream.write_all(b"HTTP/1.1 503 Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n").unwrap();
                } else {
                    assert!(line.starts_with("GET /d/demo/hcb-cc/version/preview "));
                    let data = json!({
                        "checkedAt": SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as u64,
                        "manifest": BASE64_STANDARD.encode(include_bytes!("../../.github/cc-updates/preview/latest.json")),
                        "signature": include_str!("../../.github/cc-updates/preview/latest.json.sig")
                    }).to_string();
                    write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{data}",
                        data.len()
                    )
                    .unwrap();
                }
            }
        });
        let (_, source) = latest(Some(&base), "preview", &origin).unwrap();
        assert_eq!(source, "contest");
        server.join().unwrap();
        assert!(latest(None, "preview", &origin).is_none());
    }
    #[test]
    fn only_exact_current_version_is_admitted() {
        let mut seen = None;
        let v = |s| Version::parse(s).unwrap();
        let here = v("0.6.0-rc.1");
        assert!(is_current(&here, v("0.5.0"), &mut seen).is_err());
        assert_eq!(is_current(&here, here.clone(), &mut seen), Ok(true));
        assert_eq!(is_current(&here, v("0.6.0-rc.2"), &mut seen), Ok(false));
        assert!(is_current(&here, here.clone(), &mut seen).is_err());
    }
    #[test]
    fn signed_manifest_and_freshness() {
        let raw = include_bytes!("../../.github/cc-updates/preview/latest.json");
        let signature = include_str!("../../.github/cc-updates/preview/latest.json.sig");
        assert!(verify(raw, signature, "preview").is_some());
        assert!(verify(raw, signature, "stable").is_none());
        assert!(verify(&raw[1..], signature, "preview").is_none());
        let data = json!({"checkedAt":123456, "manifest":BASE64_STANDARD.encode(raw), "signature":signature});
        let bytes = serde_json::to_vec(&data).unwrap();
        assert!(mirror(&bytes, "preview", 123457).is_some());
        assert!(mirror(&bytes, "preview", 234567).is_none());
        assert!(mirror(b"{}", "preview", 123456).is_none());
    }
}

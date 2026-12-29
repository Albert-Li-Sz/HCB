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
const UNAVAILABLE: &str = "无法确认 HCB CC 入场版本。请核对完整比赛链接和网络，断外网时请工作人员检查本通道的赛前冻结或开赛记录。";
const BAD_CLOCK: &str = "本机与比赛服务器时差超过 90 秒，请工作人员同步两端时钟后重试。";
const BAD_PROOF: &str =
    "无法核验本场 CC 版本记录。请工作人员核对比赛链接、时间、通道、安装平台和清单签名。";
const FREEZE_WINDOW_MS: u64 = 24 * 60 * 60 * 1000;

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

fn now_ms() -> Option<u64> {
    Some(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_millis() as u64,
    )
}

#[derive(Debug, PartialEq)]
struct Opening {
    version: Version,
    checked_at: u64,
    frozen_at: Option<u64>,
    served_at: u64,
    skew_ms: u64,
}

// The selected contest determines the time window. Only the publisher can
// sign the release, and this proof can never select a download or installer.
fn opening_release(
    doc: &Value,
    base: &str,
    channel: &str,
    served: u64,
    skew: u64,
) -> Option<Opening> {
    let base = url::Url::parse(base).ok()?;
    let (site, contest) = base.path().rsplit_once("/contest/")?;
    let domain = doc["domainId"].as_str()?;
    if !site.is_empty() {
        let segment = site.strip_prefix("/d/")?;
        let query = format!("d={}", segment.replace('+', "%2B").replace('&', "%26"));
        if url::form_urlencoded::parse(query.as_bytes()).next()?.1 != domain {
            return None;
        }
    }
    let begin = doc["beginAt"].as_u64()?;
    let end = doc["endAt"].as_u64()?;
    let checked = doc["checkedAt"].as_u64()?;
    if domain.is_empty()
        || doc["contestId"] != contest
        || doc["channel"] != channel
        || begin >= end
        || served >= end
    {
        return None;
    }
    let frozen_at = match doc.get("frozenAt") {
        Some(value) => {
            let frozen = value.as_u64()?;
            if !(begin.saturating_sub(FREEZE_WINDOW_MS)..begin).contains(&checked)
                || !(checked..begin).contains(&frozen)
                || frozen - checked > 90_000
                || served < frozen
            {
                return None;
            }
            Some(frozen)
        }
        None => {
            if served < begin || !(begin.saturating_sub(90_000)..=begin).contains(&checked) {
                return None;
            }
            None
        }
    };
    let raw = BASE64_STANDARD.decode(doc["manifest"].as_str()?).ok()?;
    Some(Opening {
        version: verify(&raw, doc["signature"].as_str()?, channel)?,
        checked_at: checked,
        frozen_at,
        served_at: served,
        skew_ms: skew,
    })
}

fn opening_version(
    bytes: &[u8],
    base: &str,
    channel: &str,
    now: u64,
) -> Result<Opening, &'static str> {
    let doc: Value = serde_json::from_slice(bytes).map_err(|_| BAD_PROOF)?;
    let served = doc["servedAt"].as_u64().ok_or(BAD_PROOF)?;
    let skew = now.abs_diff(served);
    if skew > 90_000 {
        return Err(BAD_CLOCK);
    }
    opening_release(&doc, base, channel, served, skew).ok_or(BAD_PROOF)
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .max_redirects(0)
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_secs(7)))
        .build()
        .into()
}

fn contest_version(base: &str, channel: &str) -> Result<Option<Opening>, &'static str> {
    let mut response = agent()
        .get(format!("{base}/hcb-cc/version/{channel}"))
        .header("Accept", "application/json")
        .header("Cache-Control", "no-cache")
        .call()
        .map_err(|_| UNAVAILABLE)?;
    match response.status().as_u16() {
        // Outside the contest window or a server predating contest pins.
        204 | 404 => Ok(None),
        200 => {
            let bytes = response
                .body_mut()
                .with_config()
                .limit(2 << 20)
                .read_to_vec()
                .map_err(|_| UNAVAILABLE)?;
            opening_version(&bytes, base, channel, now_ms().ok_or(UNAVAILABLE)?).map(Some)
        }
        503 => Err(BAD_PROOF),
        _ => Err(UNAVAILABLE),
    }
}

fn latest(base: Option<&str>, channel: &str, url: &str) -> Option<(Version, &'static str)> {
    let agent = agent();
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
    Some((mirror(&data, channel, now_ms()?)?, "contest"))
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
    // A startup check without an address may already have seen a later
    // release. Keep the global rollback guard intact for all unpinned checks.
    if let Some(base) = base
        && let Some(proof) = contest_version(base, channel)?
    {
        return Ok(json!({
            "current": installed == proof.version, "source": "opening", "channel": channel,
            "latest": proof.version.to_string(), "frozenAt": proof.frozen_at, "checkedAt": proof.checked_at,
            "servedAt": proof.served_at, "skewMs": proof.skew_ms
        }));
    }
    let url = CONFIG["updater"]["channels"][channel]
        .as_str()
        .ok_or(UNAVAILABLE)?;
    let (version, source) = latest(base, channel, url).ok_or(UNAVAILABLE)?;
    let mut newest = NEWEST.lock().map_err(|_| UNAVAILABLE)?;
    let current = is_current(&installed, version.clone(), &mut newest)?;
    Ok(json!({"current":current, "source":source, "channel":channel, "latest":version.to_string()}))
}

pub fn check(base: &str) -> Result<(), &'static str> {
    let proof = inspect(Some(base))?;
    if proof["current"] != true {
        if proof["source"] == "opening" {
            return Err(
                "本机与本场固定版本不符。请返回连接页，在「版本与更新」核对所需版本并联系工作人员。",
            );
        }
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
    fn opening_report() -> Value {
        json!({
            "domainId":"demo", "contestId":"1".repeat(24), "channel":"preview",
            "beginAt":100_000, "endAt":500_000, "checkedAt":10_000, "servedAt":300_000,
            "manifest":BASE64_STANDARD.encode(include_bytes!("../../.github/cc-updates/preview/latest.json")),
            "signature":include_str!("../../.github/cc-updates/preview/latest.json.sig")
        })
    }

    #[test]
    fn opening_release_is_scoped_signed_and_checked_before_start() {
        let base = format!("https://example.org/d/demo/contest/{}", "1".repeat(24));
        let read = |doc: &Value| {
            opening_version(&serde_json::to_vec(doc).unwrap(), &base, "preview", 300_000)
        };
        let report = opening_report();
        assert!(read(&report).is_ok());
        for (field, invalid) in [
            ("domainId", json!("other")),
            ("contestId", json!("2".repeat(24))),
            ("channel", json!("stable")),
            ("signature", json!("invalid")),
            ("manifest", json!("e30=")),
            ("servedAt", json!(209_999)),
            ("endAt", json!(300_000)),
            ("checkedAt", json!(9_999)),
            ("checkedAt", json!(100_001)),
        ] {
            let mut doc = report.clone();
            doc[field] = invalid;
            assert!(read(&doc).is_err(), "{field}");
        }
    }

    #[test]
    fn explicit_freeze_has_a_bounded_preflight_and_still_requires_a_live_signed_reply() {
        let base = format!("https://example.org/d/demo/contest/{}", "1".repeat(24));
        let read = |doc: &Value, now| {
            opening_version(&serde_json::to_vec(doc).unwrap(), &base, "preview", now)
        };
        let checked = 10_000_000_u64;
        let begin = checked + FREEZE_WINDOW_MS;
        let mut report = opening_report();
        report["beginAt"] = json!(begin);
        report["endAt"] = json!(begin + 300_000);
        report["checkedAt"] = json!(checked);
        report["frozenAt"] = json!(checked + 500);
        report["servedAt"] = json!(checked + 500);
        let before = read(&report, checked + 2_500).unwrap();
        assert_eq!(before.skew_ms, 2_000);
        assert_eq!(before.checked_at, checked);
        assert_eq!(before.frozen_at, Some(checked + 500));
        let replacement = begin + 120_000;
        report["servedAt"] = json!(replacement);
        let during = read(&report, replacement).unwrap();
        assert_eq!(before.version, during.version);
        assert_eq!(during.served_at, replacement);
        assert_eq!(read(&report, replacement + 90_001), Err(BAD_CLOCK));
        assert_eq!(read(&report, replacement - 90_001), Err(BAD_CLOCK));
        for (field, invalid) in [
            ("domainId", json!("other")),
            ("contestId", json!("2".repeat(24))),
            ("channel", json!("stable")),
            ("checkedAt", json!(checked - 1)),
            ("checkedAt", json!(checked + 501)),
            ("frozenAt", json!(checked + 90_001)),
            ("frozenAt", json!(begin)),
            ("frozenAt", Value::Null),
            ("endAt", json!(replacement)),
            ("manifest", json!("e30=")),
            ("signature", json!("invalid")),
        ] {
            let mut doc = report.clone();
            doc[field] = invalid;
            assert_eq!(read(&doc, replacement), Err(BAD_PROOF), "{field}");
        }
        report["servedAt"] = json!(checked);
        assert_eq!(read(&report, checked), Err(BAD_PROOF));
        report.as_object_mut().unwrap().remove("frozenAt");
        report["servedAt"] = json!(replacement);
        assert_eq!(read(&report, replacement), Err(BAD_PROOF));
        let bytes = serde_json::to_vec(&report).unwrap();
        assert!(mirror(&bytes, "preview", replacement).is_none());
    }

    #[test]
    fn contest_endpoint_distinguishes_legacy_from_failed_checks() {
        use std::io::{BufRead, BufReader, Write};
        use std::net::TcpListener;
        let site = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!(
            "http://{}/d/demo/contest/{}",
            site.local_addr().unwrap(),
            "1".repeat(24)
        );
        let server = std::thread::spawn(move || {
            let now = now_ms().unwrap();
            let mut report = opening_report();
            report["beginAt"] = json!(now - 300_000);
            report["checkedAt"] = report["beginAt"].clone();
            report["endAt"] = json!(now + 300_000);
            report["servedAt"] = json!(now);
            let mut frozen = report.clone();
            frozen["beginAt"] = json!(now + 300_000);
            frozen["endAt"] = json!(now + 600_000);
            frozen["checkedAt"] = json!(now - 3_600_000);
            frozen["frozenAt"] = json!(now - 3_599_900);
            for (status, data) in [
                (204, String::new()),
                (404, String::new()),
                (503, String::new()),
                (200, "{}".into()),
                (200, report.to_string()),
                (200, report.to_string()),
                (200, frozen.to_string()),
            ] {
                let (mut stream, _) = site.accept().unwrap();
                let mut req = BufReader::new(&stream).lines();
                assert!(req.next().unwrap().unwrap().starts_with(&format!(
                    "GET /d/demo/contest/{}/hcb-cc/version/preview ",
                    "1".repeat(24)
                )));
                for line in req {
                    if line.unwrap().is_empty() {
                        break;
                    }
                }
                write!(stream, "HTTP/1.1 {status} Response\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{data}", data.len()).unwrap();
            }
        });
        for _ in 0..2 {
            assert_eq!(contest_version(&base, "preview"), Ok(None));
        }
        for _ in 0..2 {
            assert!(contest_version(&base, "preview").is_err());
        }
        let first = contest_version(&base, "preview").unwrap().unwrap();
        let second = contest_version(&base, "preview").unwrap().unwrap();
        assert_eq!(first.version, second.version);
        assert_eq!(first.checked_at, second.checked_at);
        let rehearsal = contest_version(&base, "preview").unwrap().unwrap();
        assert_eq!(rehearsal.version, first.version);
        assert_eq!(rehearsal.frozen_at, Some(rehearsal.checked_at + 100));
        server.join().unwrap();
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

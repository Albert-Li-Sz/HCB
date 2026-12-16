use base64::prelude::*;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

type Book = (String, Arc<Vec<u8>>);
static TEXT: Mutex<Option<(String, Arc<Vec<String>>)>> = Mutex::new(None);
static CURRENT: Mutex<Option<Book>> = Mutex::new(None);
pub fn clear() {
    *CURRENT.lock().unwrap_or_else(|p| p.into_inner()) = None;
    *TEXT.lock().unwrap_or_else(|p| p.into_inner()) = None;
}
fn uri(bytes: &[u8]) -> String {
    format!("data:image/png;base64,{}", BASE64_STANDARD.encode(bytes))
}

pub fn receive(reply: &Value) -> Result<Book, &'static str> {
    let bytes = BASE64_STANDARD
        .decode(reply["data"].as_str().ok_or("PDF 文件为空")?)
        .map_err(|_| "无法读取题册")?;
    if !bytes.starts_with(b"%PDF-") || bytes.len() > 20 << 20 {
        return Err("题册格式无效或超过 20 MiB");
    }
    let hash = ring::digest::digest(&ring::digest::SHA256, &bytes);
    let book = (BASE64_STANDARD.encode(hash.as_ref()), Arc::new(bytes));
    clear();
    *CURRENT.lock().map_err(|_| "无法打开题册")? = Some(book.clone());
    Ok(book)
}
// Keep the text index in memory only and release it along with its document.
pub fn search(arg: &Value) -> Result<Value, &'static str> {
    let term = arg["term"]
        .as_str()
        .map(str::trim)
        .filter(|t| !t.is_empty() && t.chars().count() <= 100)
        .ok_or("请输入 1 至 100 个字")?
        .to_lowercase();
    let (id, bytes) = CURRENT
        .lock()
        .map_err(|_| "请重新打开题册")?
        .as_ref()
        .filter(|(id, _)| arg["id"] == id.as_str())
        .cloned()
        .ok_or("请重新打开题册")?;
    let existing = TEXT
        .lock()
        .map_err(|_| "题册索引不可用")?
        .as_ref()
        .filter(|(key, _)| key == &id)
        .map(|(_, pages)| pages.clone());
    let pages = if let Some(pages) = existing {
        pages
    } else {
        let pdf = hayro::hayro_syntax::Pdf::new(bytes.clone()).map_err(|_| "无法解析 PDF")?;
        if pdf.pages().len() > 500 {
            return Err("超过 500 页的题册请按页阅读");
        }
        let pages =
            std::panic::catch_unwind(|| pdf_extract::extract_text_from_mem_by_pages(&bytes))
                .ok()
                .and_then(Result::ok)
                .ok_or("未能提取文字，仍可按页阅读")?;
        if pages.iter().all(|p| p.trim().is_empty()) {
            return Err("未提取到文字，扫描件请按页阅读");
        }
        if pages.iter().map(String::len).sum::<usize>() > 16 << 20 {
            return Err("题册文字过多，请按页阅读");
        }
        let current = CURRENT.lock().map_err(|_| "请重新打开题册")?;
        if current
            .as_ref()
            .is_none_or(|(_, data)| !Arc::ptr_eq(data, &bytes))
        {
            return Err("题册已切换");
        }
        let pages = Arc::new(pages);
        *TEXT.lock().map_err(|_| "题册索引不可用")? = Some((id, pages.clone()));
        pages
    };
    let hits:Vec<_>=pages.iter().enumerate().filter_map(|(index,text)|{
        let folded=text.to_lowercase();
        let start=folded.find(&term)?;
        let before=folded[..start].chars().rev().take(26).collect::<String>().chars().rev().collect::<String>();
        let after=folded[start+term.len()..].chars().take(46).collect::<String>();
        Some(json!({"index":index,"before":before,"after":after,"count":folded.matches(&term).count()}))
    }).collect();
    Ok(json!({"hits":hits}))
}
pub fn page(arg: &Value, book: Option<Book>) -> Result<Value, &'static str> {
    use hayro::{PixmapSettings, RenderCache, hayro_syntax::Pdf};
    let (id, data) = match book {
        Some(b) => b,
        None => CURRENT
            .lock()
            .map_err(|_| "无法打开题册")?
            .as_ref()
            .filter(|(key, _)| arg["id"] == key.as_str())
            .cloned()
            .ok_or("请重新打开这份题册")?,
    };
    let pdf = Pdf::new(data).map_err(|_| "无法解析 PDF，请确认题册未加密")?;
    let pages = pdf.pages();
    let index = arg["index"].as_u64().unwrap_or(0) as usize;
    let p = pages.get(index).ok_or("找不到这一页")?;
    let (w, h) = p.render_dimensions();
    if !w.is_finite()
        || !h.is_finite()
        || w < 1.
        || h < 1.
        || w > 100000.
        || h > 100000.
        || !(0.08..=12.).contains(&(w / h))
    {
        return Err("PDF 页面大小不在支持范围");
    }
    let scale = if arg["thumbnail"].as_bool() == Some(true) {
        (240. / w).min(360. / h)
    } else {
        (1500. / w).min(2400. / h)
    };
    let settings = PixmapSettings {
        x_scale: scale,
        y_scale: scale,
        bg_color: hayro::vello_cpu::color::palette::css::WHITE,
    };
    let image = hayro::render(
        p,
        &RenderCache::new(),
        &Default::default(),
        &Default::default(),
        &settings,
    );
    let png = image.into_png().map_err(|_| "无法显示此页")?;
    Ok(json!({"id":id,"index":index,"total":pages.len(),"ratio":h/w,"image":uri(&png)}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn find_page_and_forget_on_exit() {
        let mut pdf = String::from("%PDF-1.4\n");
        let stream = "BT /F1 16 Tf 20 200 Td (Sum of a Sum) Tj ET\n";
        let mut xref = String::from("xref\n0 6\n0000000000 65535 f \n");
        for (idx,object) in [
            "<< /Type /Catalog /Pages 2 0 R >>",
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 360] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
            &format!("<< /Length {} >>\nstream\n{stream}endstream",stream.len()),
        ].iter().enumerate(){
            xref.push_str(&format!("{:010} 00000 n \n",pdf.len()));
            pdf.push_str(&format!("{} 0 obj\n{object}\nendobj\n",idx+1));
        }
        pdf.push_str(&format!(
            "{xref}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
            pdf.len()
        ));
        let (id, _) = receive(&json!({"data":BASE64_STANDARD.encode(pdf.as_bytes())})).unwrap();
        let query = json!({"id":id,"term":"sUM"});
        let result = search(&query).unwrap();
        assert_eq!(result["hits"][0]["count"], 2);
        assert_eq!(result["hits"][0]["index"], 0);
        assert_eq!(search(&query).unwrap(), result);
        assert!(search(&json!({"id":id,"term":" "})).is_err());
        clear();
        assert!(search(&query).is_err());
    }
    #[test]
    fn invalid_pdf() {
        assert!(receive(&json!({"data":"SGVsbG8="})).is_err());
        assert!(page(&json!({"id":"invalid"}), None).is_err());
    }
}

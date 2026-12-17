// ui-default's highlighter needs only text interpolation, translations and feedback.
// It never receives a Hydro login, WebView bridge or a general network client.
const words = {
  'Sample Input': '输入数据',
  'Sample Output': '输出数据',
  'Fill to Pretest': '填充到自测',
  'Content copied to clipboard!': '内容已复制到剪贴板！',
  'Copy failed :(': '复制失败，请选中文本后复制。',
  'Failed to fill input': '填充失败，请手动复制输入。',
}
export const i18n = key => words[key] || key
export function tpl(parts, ...values) {
  const span = document.createElement('span')
  return values.reduce((html, value, i) => {
    span.textContent = String(value)
    return html + span.innerHTML + parts[i + 1]
  }, parts[0])
}
export default {
  success(text) {
    // The parent confirms "fill" only after it has accepted the sample.
    if (text === words['Content copied to clipboard!']) parent.postMessage({ type: 'copied' }, '*')
  },
  error(text) {
    parent.postMessage({ type: 'statement-error', value: text }, '*')
  },
}

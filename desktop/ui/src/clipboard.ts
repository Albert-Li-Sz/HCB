import { Clipboard, type ClipboardWrite } from 'nsh'

export type Writer = (text: string) => Promise<ClipboardWrite>

// A resolved write can still be refused. Never read the clipboard back to verify a code or URL.
export async function copyText(
  text: string,
  notify: (message: string) => void,
  success: string,
  failure = '无法写入剪贴板，请手动复制',
  write: Writer = (value) => Clipboard.writeText(value),
) {
  try {
    const result = await write(text)
    if (result !== 'failed') {
      notify(result === 'written' ? success : '已请求复制，请在目标窗口粘贴并核对')
      return true
    }
  } catch {
    // Platforms with permission prompts can reject instead of returning "failed".
  }
  notify(failure)
  return false
}

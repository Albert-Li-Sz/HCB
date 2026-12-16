// Only the visible, temporary code may reach the clipboard. Do not copy a proof, URI or session.
export function bindCopyCode(output, button, feedback) {
    function show(code) {
        output.textContent = code;
        button.hidden = !code;
        feedback.textContent = '';
    }
    button.addEventListener('click', async () => {
        const code = output.textContent;
        if (!code) return;
        try {
            await navigator.clipboard.writeText(code);
            if (output.textContent === code) feedback.textContent = '已复制';
        } catch {
            if (output.textContent !== code) return;
            const selection = window.getSelection();
            selection?.selectAllChildren(output);
            feedback.textContent = '请手动复制所选号码';
        }
    });
    return show;
}

export function bindPasteCode(field, button, feedback) {
    const normalize = value => value.replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10)).replace(/[\s-]/g, '');
    const paste = value => {
        const digits = normalize(value);
        if (!/^\d{8}$/.test(digits)) {
            field.value = '';
            feedback.textContent = '请核对剪贴板中的八位数字';
            field.setCustomValidity(feedback.textContent);
            field.focus();
            return;
        }
        field.setCustomValidity('');
        field.value = digits;
        field.focus();
        feedback.textContent = '已填入八位数字，请核对账号后确认';
    };
    field.addEventListener('input', () => {
        feedback.textContent = '';
        field.setCustomValidity('');
        const digits = normalize(field.value);
        if (digits !== field.value && /^\d{8}$/.test(digits)) field.value = digits;
    });
    field.addEventListener('paste', event => {
        if (!event.clipboardData) return;
        event.preventDefault();
        paste(event.clipboardData.getData('text'));
    });
    button.hidden = false;
    button.addEventListener('click', async () => {
        try {
            const before = field.value;
            const text = await navigator.clipboard.readText();
            if (field.value === before) paste(text);
        } catch {
            field.focus();
            field.select();
            feedback.textContent = '浏览器无法读取剪贴板，请手动粘贴或输入';
        }
    });
}

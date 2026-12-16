import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindCopyCode, bindPasteCode } from '../resolver/public/js/short-code.js';

function controls() {
    const field = Object.assign(new EventTarget(), {
        value: '', textContent: '', focus: vi.fn(), select: vi.fn(), setCustomValidity: vi.fn(),
    });
    const button = Object.assign(new EventTarget(), { hidden: true });
    const feedback = { textContent: '' };
    return { field, button, feedback };
}

describe('short-lived HCB codes', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('only reads on request, preserves leading zeros and clears a previous code on invalid paste', async () => {
        const readText = vi.fn().mockResolvedValue('００１２-３４５６');
        vi.stubGlobal('navigator', { clipboard: { readText } });
        const { field, button, feedback } = controls();
        bindPasteCode(field, button, feedback);
        expect(readText).not.toHaveBeenCalled();
        button.dispatchEvent(new Event('click'));
        await Promise.resolve();
        expect(field.value).toBe('00123456');
        const event = Object.assign(new Event('paste', { cancelable: true }), {
            clipboardData: { getData: () => 'https://example.invalid/12345678' },
        });
        field.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
        expect(field.value).toBe('');
        expect(field.setCustomValidity).toHaveBeenLastCalledWith('请核对剪贴板中的八位数字');
        field.value = '０１２３ ４５６７';
        field.dispatchEvent(new Event('input'));
        expect(field.value).toBe('01234567');
        expect(field.setCustomValidity).toHaveBeenLastCalledWith('');
    });

    it('does not overwrite manual input while waiting for clipboard permission', async () => {
        const { field, button, feedback } = controls();
        const readText = async () => '00001234';
        vi.stubGlobal('navigator', { clipboard: { readText } });
        bindPasteCode(field, button, feedback);
        button.dispatchEvent(new Event('click'));
        field.value = '5678';
        await Promise.resolve();
        expect(field.value).toBe('5678');
    });

    it('copies only a visible code, ignores stale results and offers manual copy if blocked', async () => {
        const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error('denied'));
        const selectAllChildren = vi.fn();
        vi.stubGlobal('navigator', { clipboard: { writeText } });
        vi.stubGlobal('window', { getSelection: () => ({ selectAllChildren }) });
        const { field, button, feedback } = controls();
        const show = bindCopyCode(field, button, feedback);
        show('ABC-123');
        button.dispatchEvent(new Event('click'));
        show('');
        await Promise.resolve();
        expect(writeText).toHaveBeenCalledWith('ABC-123');
        expect(button.hidden).toBe(true);
        expect(feedback.textContent).toBe('');
        show('01020304');
        button.dispatchEvent(new Event('click'));
        await Promise.resolve();
        expect(selectAllChildren).toHaveBeenCalledWith(field);
        expect(feedback.textContent).toContain('手动复制');
    });
});

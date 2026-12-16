type CodeText = Pick<HTMLElement, 'textContent'>;
type CodeButton = EventTarget & Pick<HTMLButtonElement, 'hidden'>;
type CodeField = EventTarget & Pick<HTMLInputElement, 'value' | 'focus' | 'select' | 'setCustomValidity'>;

export function bindCopyCode(output: CodeText, button: CodeButton, feedback: CodeText): (code: string) => void;
export function bindPasteCode(field: CodeField, button: CodeButton, feedback: CodeText): void;

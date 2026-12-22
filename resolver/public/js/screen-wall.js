import { arrange, screenLayout } from './screen-layout.js';

// Each pane has a viewport for its original CSS, canvas, and media. Only the parent
// authenticates, watches, fetches programs and sends receipts. No contest input is HTML.
const stylesheet = new URL('../hydro-screen.css', import.meta.url);
const script = new URL('hydro-screen.js', import.meta.url);
const shell = `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer">
<link rel="stylesheet" href="${stylesheet}"></head><body class="wall-pane">
<canvas id="screen"></canvas><main id="screen-content" hidden></main>
<div id="screen-style-controls" hidden></div><p id="screen-status" hidden></p>
<button id="screen-full" hidden></button><p id="screen-hint" hidden></p>
<script id="screen-runtime" type="application/json">{"pane":true}</script>
<script type="module" src="${script}"></script></body></html>`;

function viewport(slot) {
    const frame = document.createElement('iframe');
    frame.title = '分区 ' + (slot + 1);
    frame.tabIndex = -1;
    frame.className = 'wall-viewport';
    frame.setAttribute('aria-hidden', 'true');
    frame.srcdoc = shell;
    const ready = new Promise(resolve => {
        frame.onload = () => resolve(frame.contentWindow?.screenPane);
    });
    return { frame, ready };
}

export class ScreenWall {
    constructor(root) {
        this.root = root;
        this.slots = [];
        this.observer = new ResizeObserver(() => {
            clearTimeout(this.timer);
            this.timer = setTimeout(() => this.resize(false), 160);
        });
        this.observer.observe(root);
    }
    resize(lock) {
        if (!this.programs || !this.root.clientWidth || !this.root.clientHeight) return;
        const layout = screenLayout(this.root.clientWidth, this.root.clientHeight, this.programs, this.layout?.name, lock);
        this.layout = layout;
        arrange(this.root, layout);
        this.report = { revision: this.revision, positions: layout.positions, warnings: [] };
        this.programs.forEach((p, i) => {
            const size = layout.sizes[i];
            if (!p.blank && (size.score < 0.4 || p.notice || this.slots[i].failed)) this.report.warnings.push(i);
        });
    }
    async update({ programs, revision }, scale = 1) {
        const countChanged = this.slots.length !== programs.length;
        if (countChanged) this.clear();
        const previous = this.programs;
        this.revision = revision;
        this.programs = programs.map(p => ({ ...p, scale: Math.min(3, Math.max(0.4, p.scale * scale)) }));
        if (!previous || this.programs.some((p, i) => p.type !== previous[i].type || p.scale !== previous[i].scale)) this.layout = null;
        this.root.hidden = false;
        for (const [i, p] of this.programs.entries()) {
            const old = this.slots[i];
            if (old && !old.failed && previous[i].type === p.type && previous[i].boardId === p.boardId && previous[i].blank === p.blank) continue;
            const next = p.blank ? { frame: document.createElement('div') } : viewport(i);
            if (old) old.frame.replaceWith(next.frame);
            else this.root.append(next.frame);
            this.slots[i] = next;
        }
        this.resize(!!this.layout);
        const slots = this.slots;
        // All panes use the same clock even if one iframe or font takes longer to load.
        const clockOffset = programs[0].serverTime - Date.now();
        await Promise.all(slots.map(async (slot, i) => {
            if (!slot.ready) return;
            try {
                slot.api ||= await Promise.race([slot.ready, new Promise(resolve => {
                    slot.timer = setTimeout(resolve, 6500);
                })]);
                clearTimeout(slot.timer);
                if (this.slots !== slots || !slot.frame.isConnected) return;
                await slot.api.show(this.programs[i], clockOffset);
            } catch {
                if (this.slots !== slots || !slot.frame.isConnected) return;
                slot.failed = true;
                const error = document.createElement('div');
                error.className = 'wall-error';
                error.textContent = '画面暂时不可用';
                slot.frame.replaceWith(error);
                slot.frame = error;
            }
        }));
        if (this.slots === slots) this.resize(true);
    }
    cursors() {
        return this.slots.map(slot => slot.api?.cursor());
    }
    async remote(command) {
        const slot = this.slots[command.pane];
        if (!slot?.api || slot.failed) return { ok: false, message: '该区未显示页面' };
        const result = await slot.api.remote(command.key);
        return { ...result, state: result.state || slot.api.state() };
    }
    snapshot() {
        const box = document.createElement('div');
        box.style.cssText = 'position:fixed;inset:0;overflow:hidden;background:black';
        for (const slot of this.slots) {
            if (!slot.api || slot.failed) continue;
            const { offsetLeft: x, offsetTop: y, offsetWidth: w, offsetHeight: h } = slot.frame;
            const holder = document.createElement('div');
            Object.assign(holder.style, { position: 'absolute', overflow: 'hidden', left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
            const thumb = slot.api.thumb();
            if (thumb?.kind === 'image') {
                const image = document.createElement('img');
                image.src = thumb.data;
                image.style.cssText = 'width:100%;height:100%;object-fit:contain';
                holder.append(image);
            } else if (thumb) {
                // Copy the trusted local DOM tree, never parse markup from a remote screen.
                holder.append(thumb.node);
            }
            box.append(holder);
        }
        return box.outerHTML;
    }
    clear() {
        clearTimeout(this.timer);
        this.slots.forEach(slot => clearTimeout(slot.timer));
        this.slots = [];
        this.layout = this.programs = this.report = null;
        this.root.replaceChildren();
        this.root.hidden = true;
    }
    dispose() { this.observer.disconnect(); this.clear(); }
}

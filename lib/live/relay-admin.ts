import { Context, Handler, PRIV, requireSudo } from 'hydrooj';
import { resolverCodeBase } from '../resolver-data';
import pkg from '../../package.json';
import { redeem, saveConnection, watchConnection } from './relay-pairing';
import { relayStatus, setRelayConnection } from './video-relay';

function relayMetrics(status: Record<string, unknown>) {
    const size = (n: number) => {
        const unit = Math.min(Math.floor(Math.log2(Math.max(1, n)) / 10), 5);
        return (n / (1024 ** unit)).toFixed(unit ? 1 : 0) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'][unit];
    };
    // Never send unrecognised response fields or upstream strings to the browser.
    const metric = (key: string, label: string, bytes = false) => {
        const n = status[key];
        const value = typeof n === 'number' && Number.isFinite(n) && n >= 0
            ? bytes ? size(n) : n.toLocaleString('zh-CN') : '—';
        return { label, value };
    };
    return {
        streams: [metric('publishers', '推流连接'), metric('viewers', '观看连接'),
            metric('ingress', '累计接收', true), metric('forwarded', '累计转发', true)],
        storage: [metric('free', '磁盘剩余', true), metric('reserve', '预留空间', true),
            metric('uploaded', '累计写入', true), metric('restored', '已恢复文件')],
        remote: status.remote === true ? [metric('pending', '等待复制'), metric('replicated', '已复制'),
            metric('failed', '复制失败次数')] : [],
        low: typeof status.free === 'number' && typeof status.reserve === 'number' && status.free <= status.reserve,
    };
}

export function applyRelayAdmin(ctx: Context) {
    ctx.effect(() => watchConnection());
    class HcbRelayAdminHandler extends Handler {
        async prepare() {
            this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
            this.response.addHeader('Cache-Control', 'no-store');
        }
        @requireSudo
        async get() { await this.renderStatus(); }
        async renderStatus(error = '') {
            const status = await relayStatus();
            this.response.template = 'xcpcio_manage_relay.html';
            this.response.body = {
                codeBase: resolverCodeBase(pkg.version), enabled: status.enabled, online: !!status.online, error,
                metrics: status.online ? relayMetrics(status) : null,
            };
        }
        @requireSudo
        async post() {
            const token = String(this.request.body.token || '').trim();
            let next;
            try {
                next = await redeem(token, 'https://' + this.request.host);
            } catch (err) {
                this.response.status = 400;
                await this.renderStatus((err as Error).message);
                return;
            }
            saveConnection(next);
            setRelayConnection(next);
            this.response.redirect = this.url('manage_hcb_relay');
        }
    }
    ctx.Route('manage_hcb_relay', '/manage/hcb-relay', HcbRelayAdminHandler, PRIV.PRIV_EDIT_SYSTEM);
    ctx.injectUI('ControlPanel', 'manage_hcb_relay', { after: 'manage_xcpcio_printers' }, PRIV.PRIV_EDIT_SYSTEM);
    ctx.i18n.load('zh', { manage_hcb_relay: 'HCB 视频中转' });
    ctx.i18n.load('en', { manage_hcb_relay: 'HCB Relay' });
}

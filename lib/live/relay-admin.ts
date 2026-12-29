import { randomBytes } from 'node:crypto';
import { Context, Handler, PRIV, requireSudo } from 'hydrooj';
import { resolverCodeBase } from '../resolver-data';
import pkg from '../../package.json';
import { installRelaySessions } from './relay-session';
import { addNode, changeRegistry, editNode, redeem, watchConnection } from './relay-pairing';
import { primaryRelay, recordingHealth, relayId, relayNodes, relayRequest, relayStatus, type RelayStatus } from './video-relay';

function relayMetrics(status: RelayStatus) {
    const size = (n: number) => {
        const unit = Math.min(Math.floor(Math.log2(Math.max(1, n)) / 10), 5);
        return (n / (1024 ** unit)).toFixed(unit ? 1 : 0) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'][unit];
    };
    // Never send unrecognised response fields or upstream strings to the browser.
    const metric = (key: string, label: string, bytes = false) => {
        const n = key === 'free' && status.recordingIssue === 'disk' ? undefined : status[key];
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
        low: status.recordingIssue === 'space' || (status.recordingIssue !== 'disk'
            && typeof status.free === 'number' && typeof status.reserve === 'number' && status.free <= status.reserve),
        recordingIssue: recordingHealth(status).reason,
    };
}

export function applyRelayAdmin(ctx: Context) {
    ctx.effect(() => watchConnection());
    const sessions = installRelaySessions(ctx);
    class HcbRelayAdminHandler extends Handler {
        async prepare() {
            this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
            this.response.addHeader('Cache-Control', 'no-store');
        }
        @requireSudo
        async get() {
            const { authorize, state } = this.request.query || {};
            if (!authorize) return this.renderStatus();
            const target = relayNodes().find(node => relayId(node.url) === authorize && !node.disabled);
            if (!target || typeof state !== 'string' || !/^[a-f0-9]{64}$/.test(state)) {
                this.response.status = 400;
                return this.renderStatus('无效的中转授权，请从已配对节点重新登录');
            }
            const grant = randomBytes(32).toString('hex');
            try {
                const { code } = await relayRequest('authorize', { state, grant }, 5000, target.id);
                if (typeof code !== 'string' || !/^[a-f0-9]{64}$/.test(code)) throw Error();
                await sessions.issue(grant, target.id, this.user._id, this.domain._id);
                this.response.addHeader('Referrer-Policy', 'no-referrer');
                this.response.redirect = target.url + '/admin/callback?code=' + code;
            } catch {
                this.response.status = 409;
                await this.renderStatus('节点未响应或登录已过期，请从节点管理页重新登录');
            }
        }
        async renderStatus(error = '') {
            const nodes = relayNodes();
            const status = await relayStatus();
            const list = await Promise.all(nodes.map(async node => {
                const primary = node.id === primaryRelay;
                const state = primary ? status : await relayStatus(node.id);
                const { reason } = recordingHealth(state);
                return { ...node, primary, online: state.online,
                    storage: reason || (state.recordable === true ? '录像目录可写' : '节点未提供写入检测') };
            }));
            this.response.template = 'xcpcio_manage_relay.html';
            this.response.body = {
                codeBase: resolverCodeBase(pkg.version), enabled: status.enabled, online: !!status.online, error,
                nodes: list, metrics: status.online ? relayMetrics(status) : null,
            };
        }
        @requireSudo
        async post() {
            const token = String(this.request.body.token || '').trim();
            const name = String(this.request.body.name || '').trim().slice(0, 80);
            try {
                if (this.request.body.intent === 'rename') {
                    changeRegistry(current => editNode(current, String(this.request.body.id), name, false));
                } else {
                    const next = await redeem(token, 'https://' + this.request.host);
                    changeRegistry(current => addNode(current, { ...next, name }));
                }
            } catch (err) {
                this.response.status = 400;
                await this.renderStatus((err as Error).message);
                return;
            }
            this.response.redirect = this.url('manage_hcb_relay');
        }
    }
    ctx.Route('manage_hcb_relay', '/manage/hcb-relay', HcbRelayAdminHandler, PRIV.PRIV_EDIT_SYSTEM);
    ctx.injectUI('ControlPanel', 'manage_hcb_relay', { after: 'manage_xcpcio_printers' }, PRIV.PRIV_EDIT_SYSTEM);
    ctx.i18n.load('zh', { manage_hcb_relay: 'HCB 视频中转' });
    ctx.i18n.load('en', { manage_hcb_relay: 'HCB Relay' });
}

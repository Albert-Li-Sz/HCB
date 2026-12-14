import { Context, Handler, PRIV, requireSudo } from 'hydrooj';
import { redeem, saveConnection, watchConnection } from './relay-pairing';
import { relayStatus, setRelayConnection } from './video-relay';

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
            this.response.body = { enabled: status.enabled, online: !!status.online, error };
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

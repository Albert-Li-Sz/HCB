import { $, esc, code, button, note, option, modes, batchLabel, findImage, findBatch, mib, when } from './ui.js';
import { imageDescription } from './pages.js';

const hints = {
    sequential: '按设备登记先后，在本次编组内顺序分配，自动跳过保留地址。重装时优先保留原地址。',
    seat: '编组时填写座位。1 号座位对应起始地址，2 号对应下一地址。保留地址会留下空位。',
    'seat-dynamic': '先使用 DHCP。请在授权前由 Desktop 向全部设备下发 Agent 邀请，首次启动选座后再按座位分配。',
    imported: '编组时可以逐台填写 IP，或粘贴、导入设备到 IP 的对应表。所有地址都要在池内。',
    dhcp: '首次启动从 DHCP 服务获取网络配置。请检查赛场网络上的可用租约。',
    keep: '保留系统的网络配置。请提前确认镜像具备可用的联网方式。',
};
const list = raw => raw.split(/[\s,，]+/).filter(Boolean);
const scopeOf = form => {
    const server = form.elements.server.value.trim().replace(/\/$/, '');
    const tid = form.elements.tid.value.trim().toLowerCase();
    const siteId = form.elements.siteId.value.trim();
    if (/^0+$/.test(tid)) throw Error('比赛 ID 不能全为 0。');
    const url = new URL(server);
    if (url.username || url.password || !['https:', 'http:'].includes(url.protocol)
        || /[?#\\]/.test(server) || (url.pathname !== '/' && !/^\/d\/[A-Za-z0-9_-]{1,128}$/.test(url.pathname))) {
        throw Error('请使用 Hydro 站点地址，可包含 /d/域名。不要附带凭据、参数或比赛路径。');
    }
    return { server, tid, siteId, minutes: Number(form.elements.minutes.value) };
};

function scopeFields(data, batch, pair) {
    return `<div class="fields">
      ${data.batches.length ? `<label class="wide">沿用比赛与赛点
        <select name="source">${option('', '手动填写')}${data.batches.map(b => option(b.id, batchLabel(b), b.id === batch?.id)).join('')}</select>
      </label>` : ''}
      <label class="wide">Hydro 域地址
        <input name="server" type="url" required maxlength="2048" placeholder="${data.trustedLAN ? 'http://hcb/d/contest' : 'https://judge.example/d/contest'}" spellcheck="false">
        <small>包含协议与域路径，例如 /d/contest。${data.trustedLAN ? '明文 HTTP 仅限可信内网。' : '除本机回环地址外需使用 HTTPS。'}</small>
      </label>
      <label class="wide">比赛 ID
        <input class="mono" name="tid" required pattern="[0-9a-fA-F]{24}" placeholder="24 位十六进制 ID" maxlength="24" autocapitalize="off" spellcheck="false">
      </label>
      <label>赛点 ID
        <input class="mono" name="siteId" required pattern="[a-z][a-z0-9_\\-]{0,31}" placeholder="例如 venue-a" maxlength="32" title="小写字母开头，可用小写字母、数字、短横和下划线" autocapitalize="off" spellcheck="false">
      </label>
      <label>${pair ? '配对有效期' : '安装授权时长'}（分钟）
        <input name="minutes" type="number" min="5" max="1440" required value="${pair ? 30 : 120}">
        <small>5–1440 分钟，${pair ? '生成密钥' : '批次获授权'}后计时。</small>
      </label>
    </div>`;
}

function bindScope(form, data) {
    const source = form.elements.source;
    if (!source) return;
    source.onchange = () => {
        const batch = findBatch(data, source.value);
        for (const key of ['server', 'tid', 'siteId']) {
            form.elements[key].value = batch?.[key] || '';
            form.elements[key].oninput = () => { source.value = ''; };
        }
    };
    source.onchange();
}

export function pairing(data, batch, open) {
    return {
        title: '新建 Desktop 配对',
        body: `${note('仅允许操作选定比赛和赛点的 Agent 邀请。配对密钥只在生成后显示一次。')}
          ${scopeFields(data, batch, true)}`,
        submitLabel: '生成配对密钥',
        setup: form => bindScope(form, data),
        submit(form) {
            const payload = scopeOf(form);
            return {
                endpoint: 'pair', payload,
                after: result => open({
                    title: '配对密钥已生成',
                    body: `${note('在 Desktop 中填写部署服务地址与下方密钥。关闭此窗口后无法再次查看密钥。')}
                      <dl class="facts">
                        <div><dt>赛点</dt><dd>${esc(payload.siteId)}</dd></div>
                        <div><dt>比赛</dt><dd>${code(payload.tid)}</dd></div>
                        <div><dt>到期时间</dt><dd>${when(result.expiresAt)}</dd></div>
                      </dl>
                      <label>部署服务地址<input id="endpoint" class="mono" readonly value="${esc(data.deployURL)}"></label>
                      <label>Desktop 配对密钥<textarea id="token" class="mono" rows="3" spellcheck="false" readonly></textarea></label>
                      <p class="help" id="copy-message" role="status"></p>`,
                    footer: button('copy', '复制密钥', { symbol: 'copy', id: 'token' }) + button('close', '已保存，关闭', { style: 'primary' }),
                    setup: node => { $('#token', node).value = result.token; result.token = ''; },
                }),
            };
        },
    };
}

function budgetInput(rate, batch) {
    return `<label>${batch ? '批次' : '全场'} HTTP 限速（MiB/s）
        <input name="httpRate" type="number" min="${batch ? 0 : 1}" max="10240" step="any" required value="${(rate || 0) / mib}">
        <small>${batch ? '填 0 继承全场上限，或填 ' : ''}1–10240 MiB/s</small></label>`;
}

function budgetRate(raw) {
    const rate = Number(raw);
    if (rate > 0 && rate < 1) throw Error('HTTP 总限速最低为 1 MiB/s。');
    return Math.round(rate * mib);
}

export function httpBudget(data, batch) {
    const currentRate = batch ? batch.httpBytesPerSecond || 0 : data.httpBytesPerSecond;
    return {
        title: batch ? '调整批次 HTTP 限速' : '全场 HTTP 限速',
        body: `${batch ? `<h3>${esc(batchLabel(batch))}</h3><p>全场上限 ${data.httpBytesPerSecond / mib} MiB/s</p>` : ''}
          ${budgetInput(currentRate, batch)}
          ${note('HTTP 单播和多播丢包补传共享全场带宽。各批次轮流发送，批次内按请求排队。保存后立即生效，多播发送和单机限速保持原值。')}`,
        submitLabel: '保存限速',
        check: current => {
            const b = batch && findBatch(current, batch.id);
            if (batch && (!b || !['draft', 'active', 'paused'].includes(b.state))) return '此批次已结束。';
            if (data.httpBytesPerSecond !== current.httpBytesPerSecond || batch?.httpBytesPerSecond !== b?.httpBytesPerSecond) {
                return '限速已变更，请重新核对。';
            }
            return '';
        },
        submit: form => ({
            endpoint: 'http-budget',
            payload: { batchId: batch?.id, httpBytesPerSecond: budgetRate(form.elements.httpRate.value) },
            message: '已更新 HTTP 限速。',
        }),
    };
}

export function createBatch(data, after) {
    if (!data.images.length) {
        return {
            title: '请先注册镜像',
            body: note('部署服务尚未注册可用的安装镜像。请前往镜像库查看操作方法。'),
            footer: button('images', '前往镜像库', { style: 'primary', symbol: 'disk' }),
        };
    }
    return {
        title: '新建安装批次',
        size: 'wide-dialog',
        body: `<fieldset><legend>批次与镜像</legend>
          <div class="fields">
            <label>批次名称<input name="name" required maxlength="60" placeholder="例如 一层 A 机房" autofocus></label>
            <label>分区编号<input class="mono" name="area" required maxlength="64" pattern="[a-zA-Z0-9]{1,64}" placeholder="例如 A" title="英文字母和数字" spellcheck="false"></label>
            <label class="wide">系统镜像
              <select name="imageId" required>${option('', '选择已注册的本地镜像')}${data.images.map(i => option(i.id, i.name + ' · ' + imageDescription(i))).join('')}</select>
              <small id="image-hint"></small>
            </label>
          </div>
        </fieldset>
        <fieldset><legend>比赛范围</legend>${scopeFields(data)}</fieldset>
        <fieldset><legend>设备网络</legend>
          <label>地址分配方式<select name="mode">${Object.entries(modes).map(([key, title]) => option(key, title)).join('')}</select></label>
          <p class="help" id="mode-hint"></p>
          <fieldset id="static-options">
            <div class="fields">
              <label>起始 IP<input name="start" class="mono" required placeholder="10.20.4.1" maxlength="15"></label>
              <label>结束 IP<input name="end" class="mono" required placeholder="10.20.7.240" maxlength="15"></label>
              <label>子网前缀长度<input name="prefix" type="number" min="1" max="30" required placeholder="例如 21"></label>
              <label>网关（可选）<input name="gateway" class="mono" placeholder="同一子网的网关" maxlength="15"></label>
              <label class="wide">DNS（可选）<input name="dns" class="mono" placeholder="最多 3 个 IP，逗号分隔" maxlength="70"></label>
              <label class="wide">排除地址（可选）<textarea rows="2" name="exclude" class="mono" placeholder="池内的 IP 地址，逗号或换行分隔"></textarea>
                <small>使用同一内网子网内的连续地址，包含首尾，最多 65,536 个。避开 DHCP 池及基础设施。网关、DNS、hcb 地址会自动保留。</small>
              </label>
            </div>
          </fieldset>
          <div class="fields">
            <label>主机名前缀（可选）<input name="hostPrefix" class="mono" placeholder="HCB-A" maxlength="57"><small id="host-hint"></small></label>
            <label>hcb 解析地址（可选）<input name="hostIP" class="mono" placeholder="比赛网站的 IP" maxlength="15"><small>在装好的系统中把 hcb 解析到该 IP。</small></label>
          </div>
        </fieldset>
        <fieldset><legend>镜像分发</legend>
          <div class="fields">
            <label>单机 / 多播限速（MiB/s）<input type="number" name="rate" min="0.0625" max="10240" step="0.0625" required value="50">
              <small>每台 HTTP 接收限速，也用于多播发送。</small></label>
            ${budgetInput(0, true)}
          </div>
          <p class="help">全场 HTTP 上限 ${(data.httpBytesPerSecond || 100 * mib) / mib} MiB/s，由单播和补传共享。可在「安装批次」调整。</p>
          <label class="tick"><input type="checkbox" name="multicast">启用多播</label>
          <p class="help" id="stream-hint"></p>
          <fieldset id="stream-options" disabled hidden>
            <div class="fields">
              <label class="wide">多播组地址与端口<input class="mono" name="group" required placeholder="239.192.0.1:8091"></label>
              <label>等待加入（秒）<input type="number" name="joinSeconds" min="5" max="600" required value="60"></label>
            </div>
          </fieldset>
        </fieldset>`,
        submitLabel: '创建草稿',
        setup(form) {
            bindScope(form, data);
            const f = form.elements;
            f.imageId.onchange = () => {
                const image = findImage(data, f.imageId.value);
                $('#image-hint', form).textContent = image ? `SHA-256   ${image.sha256}` : '';
            };
            f.mode.onchange = () => {
                const hidden = ['keep', 'dhcp'].includes(f.mode.value);
                const fields = $('#static-options', form);
                fields.hidden = fields.disabled = hidden;
                $('#mode-hint', form).textContent = hints[f.mode.value];
            };
            f.mode.onchange();
            f.multicast.onchange = () => {
                const stream = $('#stream-options', form);
                stream.hidden = stream.disabled = !f.multicast.checked;
                $('#stream-hint', form).textContent = f.multicast.checked
                    ? '全部设备加入或等待时间结束后开始传输。请使用 239.x.x.x 的独立组地址和 1024–65535 端口，丢包可经 HTTP 补传。'
                    : '默认使用 HTTP 单播。确认交换机支持多播后，可为大批设备启用一次发送、多机接收。';
            };
            f.multicast.onchange();
            const showPrefix = () => {
                f.hostPrefix.placeholder = 'HCB-' + (f.area.value.toUpperCase().slice(0, 53) || 'A');
                $('#host-hint', form).textContent = '示例 ' + (f.hostPrefix.value || f.hostPrefix.placeholder) + '-001';
            };
            f.area.oninput = f.hostPrefix.oninput = showPrefix;
            showPrefix();
        },
        submit(form) {
            const params = new FormData(form);
            const value = key => String(params.get(key) || '').trim();
            const pool = { mode: value('mode'), hostIP: value('hostIP'), hostPrefix: value('hostPrefix') };
            if (!value('name')) throw Error('请填写批次名称。');
            if (!['dhcp', 'keep'].includes(pool.mode)) {
                Object.assign(pool, {
                    start: value('start'), end: value('end'), prefix: Number(value('prefix')),
                    gateway: value('gateway'), dns: list(value('dns')), exclude: list(value('exclude')),
                });
            }
            const payload = { ...scopeOf(form), name: value('name'), imageId: value('imageId'), area: value('area').toUpperCase(), pool };
            payload.bytesPerSecond = Number(value('rate')) * mib;
            payload.httpBytesPerSecond = budgetRate(value('httpRate'));
            if (params.has('multicast')) {
                Object.assign(payload, {
                    group: value('group'), joinSeconds: Number(value('joinSeconds')),
                });
                if (!payload.group) throw Error('请指定多播组地址与端口。');
            }
            return { endpoint: 'batches', payload, after, message: '批次草稿已创建。' };
        },
    };
}

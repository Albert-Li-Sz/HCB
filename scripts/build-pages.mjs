import { readFileSync, writeFileSync, readdirSync, mkdirSync, rmSync, copyFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import MarkdownIt from 'markdown-it';
import { readFigures } from './manual-figures.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = resolve(root, 'docs/site');
const offline = process.argv.includes('--offline');
const dest = resolve(root, offline ? 'dist/pages-offline' : 'dist/pages');
// file:// doesn't resolve directory indexes or permit fetch() of a local JSON file.
const indexFile = offline ? 'index.html' : '';
const repo = 'https://github.com/Albert-Li-Sz/HCB';
const version = '0.9.0';
const read = name => readFileSync(resolve(src, name), 'utf8');
const md = new MarkdownIt({ html: false });
const escape = md.utils.escapeHtml;
const groups = [
    ['开始使用', ['intro', 'first-contest', 'registration', 'venues']],
    ['安装与部署', ['install', 'desktop', 'linux', 'agent', 'contest-image', 'deploy', 'deploy-batch', 'deploy-handoff', 'agent-lab-platforms', 'relay', 'maintenance']],
    ['HCB CC 选手端', ['cc', 'cc-setup', 'cc-incident']],
    ['比赛管理', ['operations', 'center', 'seats', 'ranking', 'judging']],
    ['现场服务', ['printing', 'screens', 'broadcast', 'recording']],
    ['赛后与对接', ['ceremony', 'exports', 'ccs']],
    ['帮助', ['faq']],
    ['演练与历版指南', ['rc8', 'rc7', 'rc6', 'rc5', 'rc4', 'rc3', 'rc2', 'rc1']],
];
const pages = groups.flatMap(([group, ids]) => ids.map(id => {
    const raw = read('pages/' + id + '.md').trim();
    const [, title, body] = /^# (.+)\n\n([\s\S]+)$/.exec(raw) || [];
    assert(title, 'Expected a document title in ' + id);
    const lead = body.split('\n')[0].replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*`]/g, '');
    return { group, id, title, lead, body, path: id === 'intro' ? '' : id + '/' };
}));
assert.deepEqual(readdirSync(src + '/pages').filter(s => s.endsWith('.md')).sort(), pages.map(p => p.id + '.md').sort());
const pageById = new Map(pages.map(p => [p.id,p]));
const icons = {
    menu: 'M3 6h18M3 12h18M3 18h18',
    x: 'm6 6 12 12M18 6 6 18',
    panel: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM9 4v16',
    search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM16 16l5 5',
    angle: 'm9 6 6 6-6 6', down: 'm6 9 6 6 6-6', back: 'M19 12H5m6-6-6 6 6 6', next: 'M5 12h14m-6-6 6 6-6 6',
    arrow: 'M6 18 18 6M7 6h11v11', list: 'M7 5h14M7 12h10M7 19h7M3 5h.1M3 12h.1M3 19h.1',
    sun: 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1',
    moon: 'M21 13a9 9 0 1 1-10-10 7 7 0 0 0 10 10Z',
    auto: 'M3 4h18v13H3zM12 17v3m-4 0h8',
    copy: 'M9 9h12v12H9zM15 6V3H3v12h3',
    check: 'm4 12 5 5L20 6', info: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 11v5m0-9v.5',
    terminal: 'm4 6 6 6-6 6m9-1h7',
    git: 'M6 7a2 2 0 1 0 0-4 2 2 0 1 0 0 4ZM6 21a2 2 0 1 0 0-4 2 2 0 1 0 0 4ZM18 7a2 2 0 1 0 0-4 2 2 0 1 0 0 4ZM6 7v10m12-10v1a6 6 0 0 1-6 6 6 6 0 0 0-5 3',
    book: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1Zm0 0v14',
    enlarge: 'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M8 12h8m-4-4v8',
    plus: 'M5 12h14m-7-7v14', minus: 'M5 12h14',
    fit: 'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M7 9h10v6H7z',
};
function icon(key) {
    assert(Object.hasOwn(icons, key), 'Unknown icon: ' + key);
    return `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${icons[key]}"/></svg>`;
}
const figures = new Set(['hcb.png']);
const guides = new Map((await readFigures()).map(item => ['manual/guide-' + item.id + '.png', item]));
const dimensions = new Map();
// Reserve the image box before the browser lazy-loads it. A missing height
// makes a long image-heavy page initially fetch every file near the top.
function imageSize(file) {
    const data = readFileSync(resolve(root, 'docs/images', file));
    if (file.endsWith('.png') && data.toString('ascii', 12, 16) === 'IHDR') {
        return [data.readUInt32BE(16), data.readUInt32BE(20)];
    }
    if (file.endsWith('.jpg') && data.readUInt16BE(0) === 0xffd8) {
        // Scan JPEG segments up to Start of Frame, before compressed data.
        let p = 2;
        while (p + 9 < data.length && data[p] === 0xff) {
            const marker = data[p + 1];
            if (marker === 0xff) { p++; continue; }
            if (marker === 0xda || marker === 0xd9) break;
            if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
                return [data.readUInt16BE(p + 7), data.readUInt16BE(p + 5)];
            }
            p += 2 + data.readUInt16BE(p + 2);
        }
    }
    throw new Error('Could not read image size: ' + file);
}

// The text alternative comes from the same numbered annotations as the PNG.
// Keep only text and inline code, never interpret HTML from figure sources.
const guideText = text => escape(text).replace(/`([^`]+)`/g, '<code>$1</code>');
function figure(image, url, alt, guide) {
    let notes = '';
    if (guide) {
        const items = guide.steps.map(step => '<li><strong>' + guideText(step.label) + '</strong>' +
            (step.detail ? '<span>' + guideText(step.detail) + '</span>' : '') + '</li>').join('');
        notes = '<details class="guide-notes"><summary>' + icon('list') + '图解步骤（' + guide.steps.length + '）' + icon('down') + '</summary>' +
            (guide.caption && escape(guide.caption) !== alt ? '<p>' + guideText(guide.caption) + '</p>' : '') + '<ol role="list">' + items + '</ol></details>';
    }
    return '<figure aria-label="' + alt + '"><a href="' + url + '" data-zoom aria-haspopup="dialog" aria-controls="zoom" aria-label="放大图片，' + alt + '">' + image +
        '<span class="zoom-open">' + icon('enlarge') + '放大</span></a><figcaption><p>' + alt + '</p>' + notes + '</figcaption></figure>';
}
const search = [];
const keywords = {
    center: '0.10.0-rc.1 办赛中心 我的比赛 队伍排查 队伍状态 赛场服务 比赛服务 服务器资源 服务器状态 CC 版本冻结',
    cc: 'Contest Center 选手端 客户端 答题 提交 回执 PDF',
    'cc-setup': '机房部署 下载 安装 正式版 预览版 ARM64 Windows macOS Linux 退回 CC 冻结版本 断外网换机',
    'cc-incident': '现场处置 换机 缺片 异常 设备 断线',
    install: '安装插件 插件安装 怎么安装 如何安装 安装教程 一键部署 安装包',
    desktop: '桌面端 客户端 工作站 下载 安装桌面端',
    agent: '机房 选手端 命令行 安装 submit printfile 采集程序 候赛 配机',
    relay: '视频服务器 中转服务器 视频中转 部署中转 Relay 录制可写 接管',
    maintenance: '更新插件 插件升级 降级 删除插件 升级前检查 preflight',
    'first-contest': '创建比赛 新建比赛 快速开始 赛前准备',
    rc1: '0.9.0 插件安装 首次小赛 五种场景 XCPC 现场赛 网络赛 日常训练赛 普通周赛 小票 后摄 问裁判 交代码 补打 复办',
    rc2: '0.9.0 RC2 彩排 容量估算 只录屏幕 封榜 顺延 更正 重测 入口切换 差异 补传 赛后核对',
    venues: '0.9.0 2.8.0 混合赛 组队报名 邀请 截止时间 考点 机房 打印 A1 仅通过片段 监考 Reaction 临时补录 保留名额 预留名额',
    rc8: '0.9.0-rc.8 2.8.0-rc.8 混合赛 组队报名 邀请 截止时间 考点 机房 打印 A1 仅通过片段 监考 Reaction',
    'contest-image': 'Ubuntu 24.04.5 ICPC 2026 Linux 选手系统 机房 装机 ISO 自动安装 书签 Firefox ESR Agent submit printfile',
    deploy: 'PXE iPXE DHCP ProxyDHCP UEFI 网络 装机网 HCB Deploy',
    'deploy-batch': '多播 单播 母盘 还原 重装 HTTP 克隆 IP 固定地址 顺序分配 Deploy 带宽预估 可用内存 内存缺口',
    'deploy-handoff': 'Desktop Agent 邀请 机位 动态地址 自检 撤销 排障',
    rc7: '0.9.0-rc.7 2.8.0-rc.7 多考点 操作手册 组队报名 混合赛 分区 名额 换机 配机 网络赛 XCPC IOI 试交',
    registration: '注册 个人资料 学号 姓名 学校 专业 年级 组队报名 补齐资料 审批 CP OAuth CPOAuth NianWise 迁移',
    rc6: '0.9.0-rc.6 2.8.0-rc.6 组队报名 多考点 管理员 分区参赛 线上线下并行赛 混合赛 线上名单 现场 CC 机房模板 应急调区 交题回执 严格 IOI 子任务 得分制 并列 成绩 CSV',
    rc5: '0.9.0-rc.5 2.8.0-rc.5 RC5 升级 四种比赛场景 Agent 配机 强制全屏 双语候赛 放行 区域 座位号 A-01 终端 SSH SFTP',
    rc4: '0.9.0-rc.4 2.8.0-rc.4 RC4 功能关闭 入口消失 先配置 未启用 暂停 开放打印申请 设置 开启 权限 气球配送 机位 监考 录制',
    rc3: 'RC3 预览版 升级 切题 草稿 断线 换机 后置 录像回放 交接 查收回执',
    ranking: '排行榜 排名 奖牌 打星', judging: '取消比赛资格 取消参赛资格 恢复参赛资格 判罚',
    screens: '分屏 分区 单屏 双屏 三屏 四屏 竖屏 超宽屏 投影 ICPC Tools',
    printing: '打印机 小票机', seats: '分配权限 IP登录 机房 座位表',
    recording: '录制 回放 反应视频 Reaction 队列 退避 重试', faq: '掉线 故障排查 报错',
};
const aliases = { start: 'intro', release: 'desktop', configuration: 'first-contest', prepare: 'first-contest',
    presence: 'seats', clarifications: 'judging', balloons: 'printing', print: 'printing', 'submit-client': 'agent',
    jury:'judging', resolver:'ceremony', results:'exports', integration:'ccs', troubleshoot:'faq', 'screen-devices': 'screens' };
for (const page of pages) aliases[page.id] = page.id;
rmSync(dest, { recursive: true, force: true });
mkdirSync(dest + '/images/manual', { recursive: true });
for (const name of ['site.css', 'site.js']) copyFileSync(src + '/' + name, dest + '/' + name);
copyFileSync(resolve(root,'docs/favicon.png'), dest + '/favicon.png');

md.renderer.rules.table_open = () => '<div class="scroll" tabindex="0"><table>';
md.renderer.rules.table_close = () => '</table></div>\n';
const renderImage = md.renderer.rules.image;
md.renderer.rules.image = (tokens, i, options, env, renderer) => {
    const node = tokens[i];
    const image = renderImage(tokens, i, options, env, renderer);
    return figure(image, node.attrGet('src'), escape(node.attrGet('alt')), node.meta);
};
const headingId = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx];
    const lang = token.info.trim() || 'text';
    const name = ({bash:'终端', powershell:'PowerShell', text:'示例'})[lang] || lang;
    return `<div class="snippet"><div>${icon('terminal')}${escape(name)}<button type="button" data-copy aria-label="复制代码">${icon('copy')}${icon('check')}<span aria-live="polite">复制</span></button></div><pre tabindex="0"><code>${escape(token.content.trimEnd())}</code></pre></div>`;
};
function content(page, base) {
    const tokens = md.parse(page.body, {});
    const toc = [];
    const dotted = new Map();
    let part;
    const add = (heading, hash, text='') => {
        part = { page:page.title, section:heading, group:page.group, href:page.path + indexFile + hash, text };
        if (!heading && keywords[page.id]) part.keywords = keywords[page.id];
        search.push(part);
    };
    add('', '');
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        if (token.type === 'heading_open') {
            assert.notEqual(token.tag, 'h1', 'Expected a single title in ' + page.id);
            const heading = tokens[i+1];
            const title = md.renderer.renderInlineAsText(heading.children, md.options, {});
            // Preserve anchors already used in issue links and saved checklists.
            const id = headingId(heading.content);
            assert(id && !toc.some(item => item.id === id), page.id + ': duplicate heading ' + id);
            toc.push({id, title, level:token.tag});
            // GitHub removes dots in a version (24.04 → 2404), while older
            // Pages URLs use 24-04. Accept both names on the same heading.
            const plain = headingId(heading.content.replaceAll('.', ''));
            if (plain && plain !== id) dotted.set(id, plain);
            token.attrSet('id',id);
            add(title, '#' + id);
        }
        if (token.type === 'blockquote_open') {
            const text = tokens[i+2].children[0];
            const kind = text.content === '[!WARNING]' ? 'warning' : 'info';
            token.attrSet('class',kind);
            if (/^\[!(NOTE|WARNING)\]$/.test(text.content)) tokens[i+2].children.splice(0,2);
        }
        if (token.type === 'fence') part.text += ' ' + token.content;
        for (const node of token.children || []) {
            if (node.type === 'link_open') {
                const url = node.attrGet('href');
                if (url.startsWith('https://')) continue;
                const [file, fragment] = url.split('#');
                const destPage = file ? pageById.get(file.replace(/\.md$/, '')) : page;
                assert(destPage, 'Broken link in ' + page.id + ': ' + url);
                node.attrSet('href', base + destPage.path + indexFile + (fragment ? '#' + fragment : ''));
            }
            if (node.type === 'image') {
                const file = node.attrGet('src').replace(/^\.\.\/\.\.\/images\//,'');
                assert(/^(manual\/)?[\w-]+\.(jpg|png)$/.test(file) && node.content, 'Check image: ' + file);
                assert(token.children.length === 1 && tokens[i - 1]?.type === 'paragraph_open' && tokens[i + 1]?.type === 'paragraph_close',
                    page.id + ': place image on a separate paragraph with blank lines before and after it: ' + file);
                // Figure and figcaption are block elements and replace the paragraph.
                tokens[i - 1].hidden = tokens[i + 1].hidden = true;
                if (file.startsWith('manual/guide-')) assert(guides.has(file), 'Missing guide text: ' + file);
                figures.add(file);
                if (!dimensions.has(file)) dimensions.set(file, imageSize(file));
                const [width, height] = dimensions.get(file);
                node.attrSet('src', base + 'images/' + file);
                node.attrSet('loading','lazy');
                node.attrSet('decoding','async');
                node.attrSet('width', width);
                node.attrSet('height', height);
                const guide = guides.get(file);
                node.meta = guide;
                if (guide) part.text += ' ' + [guide.title, guide.caption, ...guide.steps.flatMap(step => [step.label, step.detail])].filter(Boolean).join(' ');
            }
            if (tokens[i-1]?.type !== 'heading_open' && ['text','code_inline'].includes(node.type)) part.text += ' ' + node.content;
        }
    }
    assert(toc.length, 'Missing sections: ' + page.id);
    const used = new Set(toc.map(item => item.id));
    const html = md.renderer.render(tokens, md.options, {})
        .replace(/<blockquote class="(warning|info)">/g, `<blockquote class="$1">${icon('info')}`)
        .replace(/<(h[23]) id="([^"]+)">([^<]+)<\/\1>/g, (_, tag, id, title) => {
            const plain = dotted.get(id);
            const extra = plain && !used.has(plain) ? ` id="${plain}"` : '';
            if (extra) used.add(plain);
            return `<${tag} id="${id}"><a${extra} href="#${id}">${title}</a></${tag}>`;
        });
    return { html, toc };
}
const template = read('layout.html');
for (const [index,page] of pages.entries()) {
    const base = index ? '../' : './';
    const link = id => base + pageById.get(id).path + indexFile;
    const {html,toc} = content(page,base);
    const sections = toc.map(({id,title,level}) => `<a data-level="${level}" href="#${escape(id)}">${escape(title)}</a>`).join('');
    const nav = groups.map(([group,ids]) => `<details class="group"${group === '演练与历版指南' && !ids.includes(page.id) ? '' : ' open'}><summary>${group}${icon('angle')}</summary>${ids.map(id =>
        `<a href="${link(id)}"${id===page.id?' aria-current="page"':''}>${escape(id==='intro'?'介绍':pageById.get(id).title)}</a>`).join('')}</details>`).join('');
    const pager = [-1,1].map(step => {
        const other = pages[index+step];
        return other ? `<a href="${link(other.id)}"><span>${step<0?icon('back')+'上一篇':'下一篇'+icon('next')}</span>${escape(other.title)}</a>` : '<span></span>';
    }).join('');
    const edition = page.id === 'center' ? 'v0.10.0-rc.1 · 开发中'
        : page.id.startsWith('deploy') ? 'HCB Deploy · V' + version : 'V' + version + ' · 安装与操作指南';
    const vars = { base,indexFile,version,edition,repo,nav,sections,pager,html,id:page.id,group:page.group,title:escape(page.title),lead:escape(page.lead),
        searchIndex: offline ? 'search.js' : 'search.json',
        aliases: index ? '' : `<script>const legacy=${JSON.stringify(aliases)}[location.hash.slice(1).replace(/-heading$/,'')];if(typeof legacy==="string"&&legacy!=="intro")location.replace("./"+legacy+"/${indexFile}")</script>` };
    const doc = template.replace(/\{\{([\w:]+)\}\}/g, (_,key) => {
        if (key.startsWith('icon:')) return icon(key.slice(5));
        assert(key in vars, 'Unknown template key: ' + key);
        return vars[key];
    });
    mkdirSync(dest + '/' + page.path,{recursive:true});
    writeFileSync(dest + '/' + page.path + 'index.html',doc);
}
for (const file of figures) copyFileSync(resolve(root,'docs/images',file),dest+'/images/'+file);
if (offline) {
    writeFileSync(dest+'/search.js', 'window.hcbOfflineSearch = ' + JSON.stringify(search) + ';\n');
} else {
    writeFileSync(dest+'/search.json',JSON.stringify(search));
    writeFileSync(dest+'/media-worker.html','<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=./recording/"><title>Reaction</title><a href="./recording/">录像与 Reaction</a></html>');
    writeFileSync(dest+'/404.html','<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>页面不存在 · HCB</title><h1>找不到此页</h1><p>请从 <a href="/HCB/">HCB 办赛手册</a> 搜索。</p></html>');
    writeFileSync(dest+'/.nojekyll','');
}
for (const page of pages) {
    const path=dest+'/'+page.path, doc=readFileSync(path+'index.html','utf8');
    for (const [,url] of doc.matchAll(/(?:href|src)="([^"]+)"/g)) {
        if (url.startsWith('https://')) continue;
        const [file, fragment] = url.split('#');
        if (offline) assert(!file.endsWith('/'), 'Offline links need a file name: '+url);
        const target = resolve(path, file.endsWith('/') ? file+'index.html' : file);
        if (file) assert(existsSync(target), 'Missing: '+url);
        if (fragment) {
            const html = file ? readFileSync(target, 'utf8') : doc;
            assert(html.includes('id="'+decodeURIComponent(fragment)+'"'), 'Invalid anchor: '+url);
        }
    }
}
for (const entry of search) {
    const [file, fragment] = entry.href.split('#');
    if (offline) assert(file.endsWith('index.html'), 'Offline search needs a file name: '+entry.href);
    const target = resolve(dest, !file || file.endsWith('/') ? file+'index.html' : file);
    assert(existsSync(target), 'Broken search result: '+entry.href);
    if (fragment) assert(readFileSync(target,'utf8').includes('id="'+fragment+'"'), 'Broken search anchor: '+entry.href);
}
console.log((offline ? 'HCB offline' : 'HCB Pages') + ' · ' + pages.length + ' documents, ' + search.length + ' search entries, ' + figures.size + ' images. Static links OK.');

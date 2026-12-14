import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';
import { ancestor, simple } from 'acorn-walk';
import postcss from 'postcss';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = file => readFileSync(resolve(root, file), 'utf8');
const hydro = /(?:^|\s)(?:button|primary|textbox|checkbox|select|menu__link|section__body)(?:\s|$)/;
const property = node => node?.type === 'MemberExpression'
    ? node.computed ? node.property.value : node.property.name : undefined;

function strings(node) {
    if (node?.type === 'Literal' && typeof node.value === 'string') return [node.value];
    if (node?.type === 'TemplateLiteral') return node.quasis.map(q => q.value.raw);
    if (node?.type === 'ConditionalExpression') return [...strings(node.consequent), ...strings(node.alternate)];
    if (node?.type === 'BinaryExpression' && node.operator === '+') return [...strings(node.left), ...strings(node.right)];
    if (node?.type === 'CallExpression' && property(node.callee) === 'join' && node.callee.object.type === 'ArrayExpression') {
        return node.callee.object.elements.flatMap(strings);
    }
    return [];
}

// Reading a style (for example to position a tooltip) does not restyle the element.
function changesStyle(callback) {
    let changed = false;
    simple(callback, {
        AssignmentExpression({ left }) {
            if (['style', 'className'].includes(property(left)) || property(left.object) === 'style') changed = true;
        },
        CallExpression({ callee, arguments: args }) {
            const method = property(callee);
            if (property(callee.object) === 'classList' && ['add', 'replace', 'toggle', 'remove'].includes(method)) changed = true;
            if (property(callee.object) === 'style' && ['setProperty', 'removeProperty'].includes(method)) changed = true;
            if (['setAttribute', 'removeAttribute'].includes(method) && strings(args[0]).some(s => ['class', 'style'].includes(s))) changed = true;
        },
    });
    return changed;
}

// Only the embedded adapters run here. A Hydro form in a neighbouring toolbar is allowed.
export function scriptIssues(source) {
    const issues = [];
    const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module', locations: true });
    function check(node, parents, args) {
        if (!args.flatMap(strings).some(token => hydro.test(token))) return;
        const loop = parents.findLast(parent => parent.type === 'ForOfStatement');
        const scope = loop ? source.slice(loop.right.start, loop.right.end) + ' → ' : '';
        issues.push({ line: node.loc.start.line, rule: 'hydro-class', text: scope + source.slice(node.start, node.end) });
    }
    ancestor(ast, {
        CallExpression(node, parents) {
            const method = property(node.callee);
            if (property(node.callee.object) === 'classList' && ['add', 'replace', 'toggle'].includes(method)) {
                check(node, parents, method === 'add' ? node.arguments : [node.arguments[method === 'replace' ? 1 : 0]]);
            }
            if (method === 'setAttribute' && strings(node.arguments[0]).includes('class')) check(node, parents, [node.arguments[1]]);
        },
        AssignmentExpression(node, parents) {
            if (property(node.left) === 'className') check(node, parents, [node.right]);
        },
        NewExpression(node, parents) {
            if ((node.callee.name ?? property(node.callee)) !== 'MutationObserver') return;
            let callback = node.arguments[0];
            if (callback?.type === 'Identifier') {
                const name = callback.name;
                for (const scope of parents.toReversed()) {
                    if (!['Program', 'BlockStatement'].includes(scope.type)) continue;
                    const fn = scope.body.find(s => s.type === 'FunctionDeclaration' && s.id?.name === name);
                    const variable = scope.body.flatMap(s => s.declarations ?? []).find(d => d.id.name === name);
                    if (fn || variable) {
                        callback = fn ?? variable.init;
                        break;
                    }
                }
            }
            if (callback && changesStyle(callback)) {
                issues.push({ line: node.loc.start.line, rule: 'observer-restyle', text: 'MutationObserver changes component styles' });
            }
        },
    });
    return issues;
}

export function styleIssues(source, file) {
    const issues = [];
    postcss.parse(source, { from: file }).walkRules(rule => {
        const protectedSelector = rule.selectors.some(selector =>
            /\.Mui[\w-]+|#(?:root|stage|app)\b.*\.(?:button|primary|textbox|checkbox|select|menu__link|section__body)\b/.test(selector)
            || /(?:\.xp-modal(?:-menu)?\b|\[z-1997\]|\.xp-toggle\b)/.test(selector)
                && rule.nodes.some(node => node.type === 'decl' && /^(?:color|background|border|font|box-shadow|appearance|opacity|display|clip)/.test(node.prop)));
        if (protectedSelector) {
            const context = [];
            for (let parent = rule.parent; parent?.type === 'atrule'; parent = parent.parent) context.unshift('@' + parent.name + ' ' + parent.params);
            issues.push({ line: rule.source.start.line, rule: 'client-theme', text: [...context, rule.toString()].join(' → ') });
        }
    });
    return issues;
}

// Diff context includes upstream themes. Evaluate only additions to the patch.
export function patchIssues(source) {
    const problems = [];
    const forbidden = /\b(?:createTheme|createMuiTheme|ThemeProvider|GlobalStyles|CssBaseline|MutationObserver)\b|\.Mui\w+-[\w-]+|hydro-(?:workspace|control)\.css/;
    source.split(/\r?\n/).forEach((line, i) => {
        if (!line.startsWith('+') || line.startsWith('+++ ')) return;
        const classes = [...line.matchAll(/\bclassName\s*=\s*\{?\s*["']([^"']+)["']/g)];
        if (forbidden.test(line) || classes.some(match => hydro.test(match[1]))) {
            problems.push({ line: i + 1, rule: 'live-theme', text: line.slice(1).trim() });
        }
    });
    return problems;
}

export function separateLegacy(issues, baseline) {
    // One exemption covers one matching operation. A duplicate is a new violation.
    const unused = new Set(baseline);
    const failures = issues.filter(issue => !unused.delete(issue.file + ' | ' + issue.text));
    return { failures, unused: [...unused], known: issues.length - failures.length };
}

function main() {
    const issues = [];
    const collect = (file, entries) => issues.push(...entries.map(entry => ({ ...entry, file })));
    for (const directory of ['client', 'frontend', 'resolver/public']) {
        for (const entry of readdirSync(resolve(root, directory), { recursive: true, withFileTypes: true })) {
            if (!entry.isFile()) continue;
            const file = relative(root, resolve(entry.parentPath, entry.name)).split(sep).join('/');
            if (file.endsWith('.css')) collect(file, styleIssues(read(file), file));
            if (/^(?:client\/(?!settings\.js$|board-filter\.mjs$).+|resolver\/public\/js\/(?:play|hydro-live-overlay|render\/.+|ccpcoj\/.+))\.m?js$/.test(file)) {
                collect(file, scriptIssues(read(file)));
            }
        }
    }
    const patch = read('live/frontend.patch');
    collect('live/frontend.patch', patchIssues(patch));
    const live = JSON.parse(read('live/UPSTREAM.json'));
    if (!/^[0-9a-f]{40}$/.test(live.commit) || createHash('sha256').update(patch).digest('hex') !== live.patchSha256) {
        throw new Error('live/UPSTREAM.json 与补丁不匹配，请检查上游提交并运行 pnpm build:live');
    }
    const expected = JSON.parse(read('package.json')).dependencies['@xcpcio/board-app'];
    const installed = createRequire(import.meta.url)('@xcpcio/board-app/package.json').version;
    if (expected !== installed) throw new Error('XCPCIO 需固定到已安装版本 ' + installed);
    const baseline = read('test/fixtures/xcpcio-existing-styles.txt').trim().split(/\r?\n/).filter(Boolean);
    const { failures, unused, known } = separateLegacy(issues, baseline);
    for (const entry of failures) console.error(entry.file + ':' + entry.line, entry.rule, entry.text);
    for (const line of unused) console.error('过期的样式例外，请删除对应行', line);
    console.log('第三方界面检查，新增违规 %d，存量 %d，过期例外 %d', failures.length, known, unused.length);
    if (failures.length || unused.length) process.exitCode = 1;
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) main();

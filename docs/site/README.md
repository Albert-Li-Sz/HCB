# HCB 文档站

[打开在线手册](https://albert-li-sz.github.io/HCB/) · [按岗位查找](../README.md) · [批量装机指南](pages/deploy.md) · [页面源码](pages/)

出发前按比赛实际使用的组件版本准备手册。需要在体育馆断网查阅时，把离线版拷到赛务、机房、裁判、打印和导播工作站，各自打开一次并试搜自己的任务。

**v0.10.0-rc.1 开发中。** 使用开发版演练时，请从配套源码构建手册，打开[办赛中心](pages/center.md)或离线目录中的 `center/index.html`。已发布的 V0.9.0 离线包仍对应正式版功能。

![核对软件版本，保留整份手册目录，断网后检查检索与图片](../images/manual/guide-start-handbook.png)

## 本地预览

在仓库根目录使用 Node.js 24 和 `package.json` 指定的 pnpm。安装依赖后构建在线版，在本机通过 HTTP 访问索引与图片。

```bash
pnpm install --frozen-lockfile --ignore-scripts
node scripts/build-pages.mjs
python3 -m http.server 8080 --bind 127.0.0.1 --directory dist/pages
```

打开[本地预览](http://127.0.0.1:8080/)。改动源码后重新构建并刷新。按 `Ctrl+C` 停止预览。

## 带进不通外网的机房

1. 已发布版本优先取同版手册，例如 [正式版离线包](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0/HCB-Handbook-0.9.0.zip)。部署开发版时，从对应源码运行 `node scripts/build-pages.mjs --offline`。
2. 完整解压，或把 `dist/pages-offline/` **整个目录**复制到目标电脑。目录里有章节、图片、样式和本地索引。保留它们的相对路径。
3. 断开外网，双击 `index.html`。搜索“机位”，打开其中一个章节，查看图中编号及对应步骤，按浏览器的返回键回到上一页。访问外部仓库、下载发行包仍需联网。
4. 给技术组留好 `deploy/index.html`、`deploy-batch/index.html` 和 `deploy-handoff/index.html` 三个入口，分别查找引导、批次和首启处置。V0.9.0 起的离线手册包含这三页。

### 搜索和看图

| 要做的事 | 操作 |
| --- | --- |
| 找章节 | 按 `Ctrl+K`、`⌘K` 或 `/`。输入两个关键词进一步筛选，按上下方向键选中结果，回车打开 |
| 放大屏幕截图 | 单击图片。用 `+`、`-` 调整，`1` 显示原始尺寸，`0` 适合窗口。拖动或按方向键查看边缘 |
| 回到原文 | 用关闭按钮或 `Esc`，窄屏也可展开图解直接读编号步骤 |

## 更新内容

- 正文放在 [pages](pages/) 中。首行写一级标题，空一行写简介。二级标题生成页内目录和搜索结果。用 `[安装插件](install.md)` 链接其他章节。改标题时保留旧链接可达。
- 先描述操作者、前置条件和成功标志，紧接一张图解。使用演练数据，遮住凭据、选手资料和未公开成绩。将操作位置、编号和说明写入[配图源数据](../../scripts/manual-figures/data/README.md)，在正文独立一行引用 `../../images/manual/guide-名称.png` 并写清替代文本。
- 新页面登记到[构建脚本](../../scripts/build-pages.mjs)的 `groups`。核对发布版本、对应组件、文件名和链接。开发版操作要说明版本范围。

以下命令以 `boot` 配图为例。生成需要 Chrome。使用 `--verify` 在原生成环境逐字节复核。只改正文时可直接构建两版并检查搜索、导航、图片、复制和布局。

```bash
pnpm docs:figures --topic boot
pnpm docs:figures --topic boot --verify
node --test scripts/manual-figures/*.test.mjs
node scripts/manual-figures.mjs --check
node scripts/build-pages.mjs
node scripts/build-pages.mjs --offline
node scripts/check-pages.mjs --all
```

[Pages 工作流](../../.github/workflows/pages.yml) 对拉取请求执行构建与检查。在主分支更新对应站点文件，或从 Actions 选择主分支手动运行时，工作流发布 `dist/pages/`。离线手册、服务器配置、工作站安装包和竞赛镜像均不放入该目录。

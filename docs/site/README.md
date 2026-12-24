# HCB 文档站

[在线手册](https://albert-li-sz.github.io/HCB/) · [插件安装教程](https://albert-li-sz.github.io/HCB/install/) · [仓库内的完整手册](../README.md)

## 本地预览

在仓库根目录使用 Node.js 24 和项目指定的 pnpm。

```bash
pnpm install --frozen-lockfile --ignore-scripts
node scripts/build-pages.mjs
python3 -m http.server 8080 --bind 127.0.0.1 --directory dist/pages
```

打开 [本地文档](http://127.0.0.1:8080/)。更改源文件后重新构建并刷新。全文搜索按需加载同源索引，使用本地 HTTP 服务即可。

## 带进不通外网的机房

在已装好依赖的仓库根目录运行 `node scripts/build-pages.mjs --offline`，把生成的 `dist/pages-offline/` 整个文件夹复制到工作人员电脑。双击 `index.html` 查阅全套手册，或直接打开 `rc2/index.html` 彩排。目录、全文搜索、图片放大和章节跳转均可离线使用。下载发行包和访问 GitHub 仍需网络。

## 更新内容

- 正文放在 [pages](pages/) 中，第一行写一级标题，空一行写简介。二级标题会生成右侧目录和可直达的搜索结果。
- 用 `[安装插件](install.md)` 交叉引用。配图沿用 `../../images/manual/文件名.png` 并写明替代文本。示例使用虚构域名，不放真实令牌和密码。
- 新页面要登记到 [构建脚本](../../scripts/build-pages.mjs) 的 `groups`。更新发行版时，同时核对脚本的 `version`、正文版本、文件名和发行包链接，按已发布的版本描述操作。
- 构建会检查页面清单、标题、站内链接、锚点和配图。提交前在宽屏和窄屏检查搜索、命令复制、图片及上下篇导航。

[HCB Pages 工作流](../../.github/workflows/pages.yml) 在拉取请求中只构建检查。主分支上的站点内容或部署配置更新后自动发布，也可以在 Actions 中选择主分支手动运行。公开目录仅为 `dist/pages/`，不包含插件、桌面安装包、运行配置或整份仓库。

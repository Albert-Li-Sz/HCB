<p align="center">
  <img src="docs/images/hcb.png" width="76" height="76" alt="">
</p>
<h1 align="center">HCB</h1>
<p align="center">面向 Hydro OJ 的程序设计竞赛办赛系统</p>

<p align="center">
  <a href="https://github.com/Albert-Li-Sz/HCB/releases/latest"><img src="https://img.shields.io/github/v/release/Albert-Li-Sz/HCB?label=HCB" alt="HCB 最新版"></a>
  <a href="https://github.com/Albert-Li-Sz/HCB/actions/workflows/ci.yml"><img src="https://github.com/Albert-Li-Sz/HCB/actions/workflows/ci.yml/badge.svg?branch=main" alt="持续集成"></a>
</p>

<p align="center">
  <a href="https://github.com/Albert-Li-Sz/HCB/releases/latest">下载安装包</a> ·
  <a href="#快速安装">快速安装</a> ·
  <a href="docs/README.md">办赛手册</a> ·
  <a href="https://github.com/Albert-Li-Sz/HCB/releases">更新日志</a>
</p>

HCB 让工作人员在同一场 Hydro 比赛里管理榜单、打印、气球、导播和颁奖。选手照常使用 Hydro。工作人员可以在桌面端检查现场设备、切换大屏、处理答疑，赛后用同一份成绩滚榜和颁奖。

[![HCB Desktop 的赛事总览，展示队伍、提交、评测和设备状态，使用演示数据](docs/images/hcb-desktop.png)](desktop/README.md)

## 需要安装哪些组件

| 组件 | 装在哪里 | 什么时候需要 |
| --- | --- | --- |
| [HCB 插件](docs/usage.md) | Hydro 服务器 | 每场比赛都需要。网页和服务端一起安装，负责比赛数据、权限和规则。 |
| [HCB Desktop](desktop/README.md) | 工作人员的 Windows 或 macOS 电脑 | 需要现场操作台、本机投屏、文档打印或气球小票时安装。 |
| [HCB Relay](docs/relay.md) | 独立 Linux 服务器 | 需要视频中转、集中录像或远端备份时部署。已有节点可继续使用。 |

## 快速安装

**HCB v0.2.1 配套 Hydro 插件 2.2.1。** 已有站点请先备份数据库和原插件。使用过获奖证书功能的站点还需[备份证书数据](docs/usage.md#升级前备份证书数据)，升级会清理这些记录。

### 1. 安装 Hydro 插件

在运行 Hydro 5.x 的 Linux 服务器上，使用 Hydro 的系统账号和 Node.js 22 及以上版本。下载[插件包][plugin]和[校验文件][sum]，放到同一目录。

```bash
sha256sum -c hydro-scoreboard-xcpcio-plus-2.2.1.tgz.sha256 &&
  mkdir -p hcb-2.2.1 &&
  tar -xzf hydro-scoreboard-xcpcio-plus-2.2.1.tgz -C hcb-2.2.1
```

校验通过后，首次安装运行 `bash hcb-2.2.1/package/install.sh install`。已有插件运行 `bash hcb-2.2.1/package/install.sh upgrade`。默认由 PM2 重启 `hydrooj`，其他部署方式见[安装与升级](docs/usage.md#脚本安装与升级)。

### 2. 连接桌面端

下载 [Windows x64 安装版][win]、[macOS 14+ Apple 芯片安装版][mac]或[其他格式][release]。打开「连接比赛」，填写站点和域，在浏览器登录 Hydro，输入桌面端显示的八位数字并确认授权。

- **只想试用打印**　选「进入演练」，无需连接服务器，也不会出纸。
- **接入真实打印机**　在 Hydro 打印管理页生成配对码。打印配对和赛事授权相互独立。
- **从旧版升级**　先升级插件，再暂停接单、核对待处理任务，在「设置 → 版本与更新」检查更新。

### 3. 开始办赛

用比赛管理账号打开一场 ACM 比赛，在「比赛配置与工作台」选择训练赛、线上赛或线下赛。按需启用功能，在「各榜奖项」为每个手动分榜设置规则。赛前检查设备和观众视角，赛后核对成绩，再进行滚榜彩排。

[办一场校赛](docs/contest.md) · [桌面端操作](desktop/README.md#一场线下赛如何操作) · [视频中转和监考](docs/relay.md) · [常见问题与验证](docs/README.md#排查问题)

## 开发与贡献

```bash
git clone https://github.com/Albert-Li-Sz/HCB.git
cd HCB
pnpm install --frozen-lockfile
pnpm preview
```

打开[本地演示比赛](http://127.0.0.1:18900/contest/demo/control)。[开发与测试](docs/README.md#开发与测试)列出了各组件的构建命令。反馈问题请在 [HCB Issues](https://github.com/Albert-Li-Sz/HCB/issues) 附上组件版本和复现步骤，隐去选手资料、令牌和未公开的成绩。

## 许可与致谢

HCB 自研代码采用 [MIT 许可证](LICENSE)。感谢 [Hydro](https://github.com/hydro-dev/Hydro)、[XCPCIO](https://github.com/xcpcio/xcpcio)、[Resolver-Web](resolver/CHANGES.md)、[ICPC Live](https://github.com/icpc/live-v3) 和 [XCPC Workstation](https://github.com/lihaoze123/xcpc-workstation)。

移植代码、字体和标识的来源见 [NOTICE](NOTICE) 和 [licenses](licenses/)。滚榜与大屏中的 ICPC Tools 移植部分适用 [ICPC Software License](licenses/ICPC-Software-License.txt)，商业或创收用途需获 ICPC Foundation 书面许可，基金会可书面撤销授权。使用者须公开源码，分发时附上该许可。

[release]: https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.2.1
[plugin]: https://github.com/Albert-Li-Sz/HCB/releases/download/v0.2.1/hydro-scoreboard-xcpcio-plus-2.2.1.tgz
[sum]: https://github.com/Albert-Li-Sz/HCB/releases/download/v0.2.1/hydro-scoreboard-xcpcio-plus-2.2.1.tgz.sha256
[win]: https://github.com/Albert-Li-Sz/HCB/releases/download/v0.2.1/HCB-Desktop-0.2.1-windows-x86_64-Setup.exe
[mac]: https://github.com/Albert-Li-Sz/HCB/releases/download/v0.2.1/HCB-Desktop-0.2.1-macos-aarch64.pkg

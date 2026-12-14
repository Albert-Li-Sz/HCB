<p align="center">
  <img src="docs/images/hcb.png" width="76" height="76" alt="">
</p>
<h1 align="center">HCB</h1>
<p align="center">在 Hydro 上办一场程序设计竞赛，从赛前检查到滚榜颁奖。</p>

<p align="center">
  <a href="https://github.com/Albert-Li-Sz/HCB/releases/latest"><img src="https://img.shields.io/github/v/release/Albert-Li-Sz/HCB?label=HCB" alt="HCB 最新版"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Albert-Li-Sz/HCB" alt="许可证"></a>
  <a href="https://github.com/Albert-Li-Sz/HCB/actions/workflows/ci.yml"><img src="https://github.com/Albert-Li-Sz/HCB/actions/workflows/ci.yml/badge.svg?branch=main" alt="持续集成"></a>
</p>

<p align="center">
  <a href="https://github.com/Albert-Li-Sz/HCB/releases/latest">下载安装包</a> ·
  <a href="#快速安装">快速安装</a> ·
  <a href="docs/contest.md">办一场校赛</a> ·
  <a href="docs/README.md">办赛手册</a> ·
  <a href="https://github.com/Albert-Li-Sz/HCB/releases">更新日志</a>
</p>

**HCB 是 Hydro 的赛事工作台。** 选手继续在 Hydro 报名、交题和查看榜单。赛务可以在网页配置规则，也可以用 HCB Desktop 管理现场设备、控制大屏、处理打印和气球配送。比赛结束后，用同一份成绩滚榜、颁奖、导出分榜奖项和归档代码。

[![HCB Desktop 赛事总览，显示队伍、提交、评测和设备状态。点击打开桌面端手册。](docs/images/hcb-desktop.png)](desktop/README.md)

## 我需要装什么

**从 Hydro 插件开始。** 网页和服务端随插件一起安装。按现场需求添加 Desktop 和 Relay。

| 你要做的事 | Hydro 插件 | [Desktop](desktop/README.md) | [Relay](docs/relay.md) |
| --- | :---: | :---: | :---: |
| 训练赛、实时榜单、滚榜颁奖、导出成绩 | 必需 | 可选 | — |
| 本机多屏投放、A4 文档打印、气球小票 | 必需 | 推荐 | — |
| 直播导播、OBS 浏览器源、仅监考 | 必需 | 可选 | 可选 |
| 全程录像、Reaction 片段、设备试录 | 必需 | 可选 | 必需 |

> [!IMPORTANT]
> 站点接入 Relay 后，所有比赛的实时画面都经它转发。中断时等待重连。未接入时可以直连观看。公开直播和录制仍要分别授权。

## 快速安装

> 首次安装请使用[最新稳定版](https://github.com/Albert-Li-Sz/HCB/releases/latest)。从旧版升级前，请先查看[兼容性变更](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.3.0)，尤其是录像和 macOS 安装方式的变化。

### 1. 在 Hydro 服务器安装插件

适用于官方方式原生安装的 Hydro 5.x。用运行 Hydro 的账号执行，需 Node.js 22+、PM2、curl 和 tar。独立安装脚本会从 GitHub 下载最新稳定版并校验安装包。

```bash
curl -fsSL https://raw.githubusercontent.com/Albert-Li-Sz/HCB/main/install.sh -o hcb.sh
bash hcb.sh
```

再次执行 `bash hcb.sh` 可升级、回滚、卸载或查看状态。**升级会立即重启 Hydro，即使比赛正在进行。** 先阅读[备份与回滚说明](docs/usage.md#安装)。仅安装插件无需 Docker。

### 2. 打开第一场比赛

在 Hydro 创建 ACM 比赛，进入 **比赛配置与工作台**。新比赛默认训练赛。根据需要套用线上赛、线下赛或域内共享预设，逐榜填写奖项。未设奖项的分榜可以导出，默认不发奖。

| 按比赛阶段查找 | 建议先完成 |
| --- | --- |
| 赛前 | [设置赛制与分榜](docs/contest.md) · [导入名单](docs/usage.md#onsite-名单管理) · [检查观众视角](docs/usage.md#管理员检查观众视角) |
| 赛中 | [大屏与远程切换](docs/usage.md#连接并远程管理大屏) · [气球配送](docs/usage.md#气球配送) · [答疑与公告](docs/usage.md#答疑台) |
| 赛后 | [滚榜与颁奖](docs/usage.md#resolver-滚榜) · [成绩与 CDP](docs/usage.md#成绩与导出) · [按队伍归档代码](docs/contest.md#下载按队伍整理的代码) |

### 3. 按需连接现场设备

**[HCB Desktop](desktop/README.md)**　下载 [Windows x64 安装程序](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.3.0/HCB-Desktop-0.3.0-windows-x86_64-Setup.exe)或 [macOS Apple 芯片版 DMG](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.3.0/HCB-Desktop-0.3.0-macos-aarch64.dmg)。打开「连接比赛」，在浏览器登录 Hydro 并授权。打印使用独立配对码，也可以先进入演练，试走打印流程。

**[HCB Relay](docs/relay.md)**　在已有 Docker 和 Compose 的服务器执行下面的命令。同机安装后自动连接。分机部署时，把生成的 Token 粘贴到 Hydro 的 **系统管理 → HCB 视频中转**。

```bash
curl -fsSL https://raw.githubusercontent.com/Albert-Li-Sz/HCB/main/install-relay.sh -o install-relay.sh
bash install-relay.sh
```

## 如何升级

- **插件**　运行 `bash hcb.sh upgrade`，备份后自动切换版本并检查每个 PM2 实例。回滚只恢复插件和注册，保留新提交与成绩。
- **桌面端**　「设置 → 版本与更新」可检查稳定版或开启预览版。旧 Mac 客户端先用 DMG 重装一次。[安装与更新](desktop/README.md#日常操作与更新)
- **中转**　保留安装目录、录像卷和密钥，按[部署与恢复说明](docs/relay.md)更新。首次接入后先用测试赛核对实时画面和录像回放。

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

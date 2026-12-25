<p align="center">
  <a href="docs/images/hcb-capybara.png"><img src="docs/images/hcb.png" width="76" height="76" alt="HCB 水豚，戴着带有终端符号的橙色耳机"></a>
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
  <a href="https://albert-li-sz.github.io/HCB/install/">安装教程</a> ·
  <a href="https://albert-li-sz.github.io/HCB/first-contest/">办第一场比赛</a> ·
  <a href="https://albert-li-sz.github.io/HCB/">在线文档</a> ·
  <a href="docs/README.md">仓库手册</a> ·
  <a href="https://github.com/Albert-Li-Sz/HCB/releases">更新日志</a>
</p>

**HCB 是 Hydro 的赛事工作台。** 选手继续在 Hydro 报名、交题和查看榜单。赛务可以在网页配置规则，也可以用 HCB Desktop 管理现场设备、控制大屏、处理打印和气球配送。比赛结束后，用同一份成绩滚榜、颁奖、导出分榜奖项和归档代码。

[![HCB Desktop 赛事总览，显示队伍、提交、评测和设备状态。点击打开桌面端手册。](docs/images/hcb-desktop.png)](desktop/README.md)

**[V0.8.1 发行说明](docs/releases/v0.8.1.md)**　修复部分浏览器确认或撤销 Desktop 设备授权时出现的 `CsrfTokenError`。同时加快 Relay 重启后的监看画面恢复。请先更新 Hydro 服务器上的插件，再从 Desktop 重新打开授权页。

本版配套 HCB Plugin 2.7.1。[下载 V0.8.1 稳定版](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.8.1) · [升级步骤](docs/workstations.md#从旧版升级) · [本地验收与待验证项目](docs/verification.md)

CC 可找回已入库提交的回执。中控、滚榜和直播统一奖牌名额。重要公告可按队核对，封榜时可暂停积压气球和小票。[办赛工作台](docs/operations.md) · [设置分屏](docs/site/pages/screens.md#给一台大屏分区)

主办方按场选择「网页 + Agent」或「HCB CC」。选手可在 CC 内阅读 Hydro 题面或 PDF、在线编程、查提交和榜单、问裁判、申请打印。使用 CC 的场次无需另装 Agent。

[选手速查](docs/site/pages/cc.md) · [下载与机房部署](docs/site/pages/cc-setup.md) · [现场处置](docs/site/pages/cc-incident.md) · [独立媒体工作站方案](docs/next-generation/HCB-独立媒体工作站.md) · [V0.6.0-rc.1 验收记录](docs/next-generation/HCB-CC-V0.6.0-rc.1-验收.md)

**[V0.9.0-rc.4 预览版](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.9.0-rc.4)**　先在测试站安装 HCB Plugin 2.8.0-rc.4，按场景选用同版 Desktop、CC 和 Relay。[在当前页面开启和配置功能](docs/site/pages/rc4.md) · [用两支队伍试办](docs/site/pages/rc1.md) · [彩排监考赛与赛后核对](docs/site/pages/rc2.md) · [断线、换机与交接](docs/site/pages/rc3.md) · [下载离线手册](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0-rc.4/HCB-Handbook-0.9.0-rc.4.zip)

## 我需要装什么

**从 Hydro 插件开始。** 网页和服务端随插件一起安装。每场比赛选择网页参赛或 HCB CC 参赛。现场工作站按需要安装 Desktop，详见[多工作站办赛指南](docs/workstations.md)。

| 现场需求 | HCB Plugin | HCB Desktop | HCB Agent | HCB Relay |
| --- | :---: | :---: | :---: | :---: |
| 网页参赛、榜单、滚榜、成绩与代码导出 | 必需 | 可选 | 可选 | — |
| 赛务人员多地登录、本机多屏、打印和小票 | 必需 | 必需 | — | — |
| 机位表、按比赛设置登录方式 | 必需 | 可选 | 可选 | — |
| Submit 命令行交题、查询和申请打印 | 必需 | 打印时需要 | 必需 | — |
| 导播、OBS 源、实时监考与多路轮巡 | 必需 | 必需 | 可选 | 可选 |
| 试录、全程录像或提交片段采集 | 必需 | 可选 | 可选 | 必需 |
| 选手原片回放、Reaction 渲染 | 必需 | 必需 | 可选 | 新录制必需 |

> [!IMPORTANT]
> 站点接入 Relay 后，所有比赛的实时画面都经它转发。中断时等待重连。未接入时可以直连观看。公开直播和录制仍要分别授权。

## 快速安装

> 从旧版升级时，先看 [升级步骤](docs/workstations.md#从旧版升级)。打印机管理、导播、监考和录像回放需要 Desktop，选手使用 Submit 请安装 HCB Agent。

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

**参赛资格**　域 root 和本场比赛管理员可在「参与者管理」填写原因并取消资格，也可恢复。选手仍能提交，内外榜在末尾标记 DQ。操作前请阅读[计分和滚榜同步说明](docs/contest.md#取消和恢复参赛资格)。

### 3. 按需连接现场设备

**[HCB Desktop](desktop/README.md)**　从[发行页](https://github.com/Albert-Li-Sz/HCB/releases)选择与插件配套的版本。工作站岗位由域 root 或域比赛管理员逐场分配。同一账号可以登录多台电脑。示例见[两个打印室、一间裁判室和一台导播机](docs/workstations.md)。

Linux 图形版正在测试。x86_64 和 ARM64 均提供 DEB、RPM、AppImage 和 tar.gz。Ubuntu / Debian 推荐 DEB，Fedora 推荐 RPM，临时工作站可使用便携版。实体屏幕、打印机和视频设备仍需在 Linux 工作站上验收。详见 [Linux 安装和验证](desktop/README.md#linux-图形版开发测试)。

**HCB Agent**　选手从本场题目页下载 Windows、Linux 或 macOS 安装包，执行一次安装即可使用采集程序和 Submit。只通过网页参赛时无需安装。

**[HCB Relay](docs/relay.md)**　在已有 Docker 和 Compose 的服务器执行下面的命令。同一站点可接入多台中转。每台安装完成后，系统管理员把一次性 Token 粘贴到 Hydro 的 **系统管理 → HCB 视频中转**，比赛管理员再为本场选择一台。使用发行版时请查阅对应版本的安装说明。

```bash
curl -fsSL https://raw.githubusercontent.com/Albert-Li-Sz/HCB/main/install-relay.sh -o install-relay.sh
bash install-relay.sh
```

## 如何升级

- **插件**　运行 `bash hcb.sh upgrade`，备份后自动切换版本并检查每个 PM2 实例。回滚只恢复插件和注册，保留新提交与成绩。
- **桌面端**　「设置 → 版本与更新」可检查稳定版或开启预览版。Mac 上的 V0.1.0 和 V0.2.1 先用 DMG 重装一次。[安装与更新](desktop/README.md#日常操作与更新)
- **选手端**　启用命令行交题的比赛，请从本场题目页下载 HCB Agent 并重新安装，执行 `submit info` 核对比赛和题目。
- **中转**　保留安装目录、录像卷和密钥，按[部署与恢复说明](docs/relay.md)更新。首次接入后先用测试赛核对实时画面和录像回放。

## 开发与贡献

[RC4 验收记录](docs/verification.md) · [RC3 验收记录](docs/next-generation/v0.9/rc3.md) · [版本路线图](docs/next-generation/HCB-版本路线图.md)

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

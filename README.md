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

**第一次试办，先用两支队伍各交一题。** 用其中一队看提交回执，另一队看榜。裁判核对评测结果和封榜范围，赛务走一遍打印、颁奖和归档。等这轮跑通，再接入现场设备。[两队彩排指南](docs/site/pages/intro.md)

[![在 Desktop 总览核对比赛和时间，运行一键检查，找到需要人工处理的机位和大屏](docs/images/manual/guide-start-dashboard.png)](desktop/README.md)

**V0.10.0-rc.1 开发中**　[办赛中心](docs/site/pages/center.md)可按考点、座位和队伍查入场、打印与录像异常。系统管理员可查看 CPU、内存、磁盘、显卡及网络趋势。[开发版改动](docs/releases/v0.10.0-rc.1.md)。下方安装步骤对应 V0.9.0 正式版。

## 我需要装什么

| 比赛 | 选手 | 组织者 |
| --- | --- | --- |
| 日常周赛 | Hydro 网页 | 在 Hydro 选择「普通周赛」，保留原来的报名入口 |
| 机房或场馆赛 | Windows 或 Linux 上的 [Agent](docs/site/pages/agent.md) 和浏览器 | 用 [Desktop](desktop/README.md) 核对机位、放行，按考点或机房分配打印机 |
| 监考预选赛 | [HCB CC](docs/site/pages/cc.md) | 赛前完成[入场演练](docs/site/pages/cc-setup.md)，按需启用监看、录像 |
| 混合比赛 | 报名时选考点，按该考点使用网页、Agent 或 CC | [分别设置各考点](docs/contest-sites.md)，统一评测和计分 |

实时监看支持按网络条件直连。需要试录、全程录像或提交片段时接入 [Relay](docs/relay.md)。可单独启用 [Reaction 合成](media-worker/README.md)。公开直播、监看和存档各有独立设置。

## 快速安装

### 1. 在 Hydro 服务器安装插件

官方方式原生安装的 Hydro 5.x 可使用以下脚本。需要 Node.js 22+、PM2、curl 和 tar。以运行 Hydro 的账号下载并检查脚本，执行后选择安装。默认下载并校验稳定版。

```bash
curl -fsSL https://raw.githubusercontent.com/Albert-Li-Sz/HCB/main/install.sh -o hcb.sh
bash hcb.sh
```

**安装和升级会重启 Hydro。** 先备份，在维护窗口执行。[服务器安装](docs/site/pages/install.md) · [离线安装与恢复](docs/site/pages/maintenance.md)

### 2. 打开第一场比赛

创建 ACM 或 IOI 比赛，在「比赛配置与工作台 → 比赛场景与功能」核对场景和题单。需要提前准备桌签时，先设报名截止时间，处理完补邀再发布座位表。未配置奖项的分榜可以导出，默认不发奖。

- **赛前**　[报名和资料审核](docs/registration.md) · [考点与排座](docs/site/pages/seats.md) · [各榜奖项和资格](docs/contest.md)
- **赛中**　[打印与气球](docs/site/pages/printing.md) · [评测和答疑](docs/site/pages/judging.md) · [大屏](docs/site/pages/screens.md) · [导播](docs/site/pages/broadcast.md)
- **赛后**　[滚榜颁奖](docs/site/pages/ceremony.md) · [成绩和源码归档](docs/site/pages/exports.md) · [交接与复盘](docs/operations.md)

### 3. 按需连接现场设备

由域 root 或域比赛管理员为每场比赛分配工作站岗位。用同版 Desktop 登录，先接入一台打印机和一台选手机。完成试打、换机和撤销后，再扩大范围。[多岗位配置](docs/workstations.md) · [Linux 工作站](docs/site/pages/linux.md)

使用 Relay 时，先在已安装 Docker 和 Compose 的专用主机上执行以下命令。把一次性令牌填入 Hydro 的「系统管理 → HCB 视频中转」，再为比赛选择节点并试录。

```bash
curl -fsSL https://raw.githubusercontent.com/Albert-Li-Sz/HCB/main/install-relay.sh -o install-relay.sh
bash install-relay.sh
```

## 场馆批量装机

[HCB Deploy](deploy/README.md) 支持 PXE 登记、Ubuntu 竞赛 ISO 或同规格母盘、单播和多播。可以按**控制器收到登记的顺序**分配 IP，也可以按座位分配。Desktop 下发配机邀请，写盘授权留在 Deploy。首次启动验收后，未绑定机器显示黑底座位框。Agent 的终端命令为 `submit` 和 `printfile`。

[![装机登记、Desktop 配机邀请、授权写盘、座位绑定和开赛放行的先后顺序](docs/images/manual/guide-start-installation.png)](docs/site/pages/deploy-handoff.md)

[Linux x86-64 装机工具](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0/HCB-Deploy-0.9.0-linux-amd64.tar.gz) · [Apple 芯片 Mac 演练包](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0/HCB-Deploy-0.9.0-macos-arm64-demo.zip) · [SHA256SUMS](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0/SHA256SUMS)

也可以用 Go 1.23+ 从源码模拟 800 台机器。启动后用终端显示的临时密钥打开 [演示控制台](http://127.0.0.1:8090/)。演示不会启动 DHCP 或写盘，退出进程即清空数据。

```bash
cd deploy
go run ./cmd/hcb-deploy demo --count 800
```

[准备引导](docs/site/pages/deploy.md) · [分发与地址规划](docs/site/pages/deploy-batch.md) · [首启验收与恢复](docs/site/pages/deploy-handoff.md) · [Ubuntu 镜像制作](docs/contest-image.md)

## V0.9.0 正式版

| 下载与使用 | 配套版本 | 上线前先核对 |
| --- | --- | --- |
| [Hydro 插件](docs/site/pages/install.md)和 [Agent](docs/site/pages/agent.md) | 2.8.0 | 备份站点，核对注册资料与旧插件迁移。从本场比赛下载 Agent，试用 `submit` 和 `printfile` |
| [Desktop](docs/site/pages/desktop.md) 和 [CC](docs/site/pages/cc-setup.md) | 0.9.0，分别为构建 30、23 | 按考点演练报名截止、例外邀请、入场和换机。预览用户先选稳定版通道 |
| [Relay](docs/site/pages/relay.md) 和 [Deploy](docs/site/pages/deploy.md) | 0.9.0 | 试录和回放。在隔离网先装一台样机。主办方另备 Ubuntu 竞赛 ISO |

[下载正式版](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.9.0) · [升级注意事项](docs/releases/v0.9.0.md) · [多考点指南](docs/site/pages/venues.md) · [离线手册](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0/HCB-Handbook-0.9.0.zip)

## 如何升级

1. [保存插件、配置和重要数据](docs/site/pages/maintenance.md)。在维护窗口执行 `bash hcb.sh upgrade`，核对每个 PM2 实例。插件回滚保留新提交与成绩。
2. 在 Desktop 的「设置 → 版本与更新」检查版本。按[工作站升级顺序](docs/workstations.md)更新，保留 Relay 录像卷和密钥。
3. 按比赛入口验证 Agent 的 `submit info` 或 CC 入场，再用测试队伍提交一题、试打一页、回放一段录像。

## 开发与贡献

```bash
git clone https://github.com/Albert-Li-Sz/HCB.git
cd HCB
pnpm install --frozen-lockfile
pnpm preview
```

打开[本地演示比赛](http://127.0.0.1:18900/contest/demo/control)。[开发与测试](docs/README.md#开发与测试) · [性能测量](docs/performance.md) · [验收记录](docs/verification.md)。向 [HCB Issues](https://github.com/Albert-Li-Sz/HCB/issues) 反馈时，请附上组件版本和复现步骤，隐去选手资料、令牌和未公开的成绩。

## 许可与致谢

HCB 自研代码采用 [MIT 许可证](LICENSE)。感谢 [Hydro](https://github.com/hydro-dev/Hydro)、[XCPCIO](https://github.com/xcpcio/xcpcio)、[Resolver-Web](resolver/CHANGES.md)、[ICPC Live](https://github.com/icpc/live-v3) 和 [XCPC Workstation](https://github.com/lihaoze123/xcpc-workstation)。

移植代码、字体和标识的来源见 [NOTICE](NOTICE) 和 [licenses](licenses/)。滚榜与大屏中的 ICPC Tools 移植部分适用 [ICPC Software License](licenses/ICPC-Software-License.txt)，商业或创收用途需获 ICPC Foundation 书面许可，基金会可书面撤销授权。使用者须公开源码，分发时附上该许可。

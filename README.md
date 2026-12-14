<p align="center">
  <img src="docs/favicon.svg" width="64" height="64" alt="">
</p>

<h1 align="center">Hydro Contest Better</h1>

<p align="center">
  面向 <a href="https://github.com/hydro-dev/Hydro">Hydro OJ</a> 的办赛系统，包含 Hydro 插件、现场桌面端和视频中转服务。
</p>

<p align="center">
  <a href="https://github.com/Albert-Li-Sz/HCB/releases/latest"><img src="https://img.shields.io/github/v/release/Albert-Li-Sz/HCB?label=HCB" alt="HCB 最新版"></a>
  <a href="https://github.com/Albert-Li-Sz/HCB/actions/workflows/ci.yml"><img src="https://github.com/Albert-Li-Sz/HCB/actions/workflows/ci.yml/badge.svg?branch=main" alt="持续集成"></a>
</p>

<p align="center">
  <a href="#快速安装">快速安装</a> ·
  <a href="#校赛示例">校赛示例</a> ·
  <a href="https://albert-li-sz.github.io/Hydro-Contest-Better/">原版图文手册</a> ·
  <a href="https://github.com/Albert-Li-Sz/Hydro-Contest-Better/releases">历史版本</a>
</p>

<p align="center">
  <a href="docs/images/resolver-ccpcoj2.png"><img src="docs/images/resolver-ccpcoj2.png" width="720" alt="滚榜揭晓东南大学队伍的 B 题，榜上同时显示各队奖牌、过题数、罚时和首解"></a>
  <br>
  <sub>Resolver 观众屏 · CCPCOJ 二代样式 · 演示数据</sub>
</p>

插件直接读取 Hydro 的参赛名单和提交记录。你可以只为一场比赛开启公开榜单，也可以在工作台分配答疑任务、安排气球配送、管理场馆大屏，赛后再用同一份成绩滚榜和颁奖。

## HCB v0.2.1 · 赛事工作台

工作人员可以在系统浏览器登录 Hydro 并单独授权桌面端，选择比赛后使用十个原生工作区。打印配对与赛事授权各自独立。大屏、直播成片和视频复用现有渲染器。

[下载安装包与校验文件][release] · [桌面端安装与更新](desktop/README.md) · [部署中转服务](docs/releases/v2.2.0.md)

| 组件 | 运行位置 | 负责的工作 |
| --- | --- | --- |
| [HCB 插件](index.ts) | Hydro 站点，Web 和 Server 一起安装 | 管理比赛、队伍、权限、榜单、颁奖、打印队列和气球配送 |
| [HCB Desktop](desktop/README.md) | 工作人员电脑 | 赛前检查、榜单与颁奖、大屏、导播、监考、裁判、打印和气球配送 |
| [HCB Relay](video-relay/) | 使用中转时独立部署 | 分发视频、接收录像、本地回放和远端备份 |

**升级顺序**　先将 Hydro 插件更新到 **2.2.1**，再安装 HCB Desktop **0.2.1**，打开「连接比赛」。旧插件 2.2.0 不提供桌面赛事授权接口。已部署的 Relay 可以继续使用。

只想体验打印时，打开 **HCB Desktop → 进入演练** 即可。连接真实打印队列时，请在 Hydro 打印服务器管理页生成一次性配对码。

[桌面端构建、配对与故障处理](desktop/README.md) · [下一代系统设计](docs/next-generation/HCB-下一代办赛系统设计.md) · [API 与岗位分工思维导图](docs/next-generation/HCB-下一代办赛系统设计.xmind)

## Hydro 插件 v2.2.1 与 Relay

选手机可以把屏幕和摄像头各发一路到独立中转服务，再由中转分发给监考员、导播台和 OBS。训练赛可以只开实时监考，按座位分组轮巡。选手停止共享或管理员收回授权后，对应画面会断开。

录像分片可以直接上传中转，本地落盘后异步复制到 S3、FTP 或 SMB。回放优先读取本地副本。已采用中转的比赛在缺少配置时停止传输。旧站未配置中转时沿用直连。

[部署中转、设置监考和演练恢复](docs/releases/v2.2.0.md) · [500 队双路与 20 路监看的测试范围](docs/verification.md#v220-视频中转与监考)

### v2.1 比赛工作台

新建 ACM 比赛默认使用训练赛功能。到 **比赛配置与工作台 → 比赛类型与功能** 选择线上赛、线下赛或训练赛，逐项调整并确认应用。旧比赛保留原有功能。域比赛管理员可以把类型和开关保存为本域预设，供其他比赛复用。每场比赛仍单独设置赛制、名单和奖项。

这一版还支持分榜独立评奖、全场 CDP 汇总奖项、按成绩版本滚榜，以及按学校和队伍整理代码。详见 [v2.1 使用说明与升级事项](docs/releases/v2.1.0.md)。

## 快速安装

服务器需要 **Hydro 5.x** 和 **Node.js 22+**。用运行 Hydro 的系统账号登录，确认可以调用 `hydrooj`，然后下载并校验 [Hydro 插件 2.2.1 安装包][release]。想先体验界面，可以直接[在本地运行演示比赛](#开发与贡献)。

```bash
version=2.2.1
repo=https://github.com/Albert-Li-Sz/HCB
url="$repo/releases/download/v0.2.1"
pkg="hydro-scoreboard-xcpcio-plus-$version.tgz"

dir=$(mktemp -d) && cd "$dir" &&
  curl -fLO "$url/$pkg" &&
  curl -fLO "$url/$pkg.sha256" &&
  sha256sum -c "$pkg.sha256" &&
  tar -xzf "$pkg"
```

> **从带获奖证书功能的旧版升级前，请先[备份证书数据](docs/usage.md#升级前备份证书数据)。** 升级后首次启动 Hydro 时，插件会永久删除所有比赛的证书配置、签发记录和上传素材，原领取链接和验真二维码也会失效。

校验显示 `OK` 且解压成功后，在同一终端选择一条命令。脚本会备份插件目录和注册信息，默认重启名为 `hydrooj` 的 PM2 进程。

| 操作 | 命令 |
| --- | --- |
| 首次安装 | `bash package/install.sh install` |
| 升级已有插件 | `bash package/install.sh upgrade` |

使用容器或其他服务管理器时，加上 `--no-restart`，再用原有方式重启 Hydro。自定义部署请核对 `HYDRO_PROFILE`，用 `--dir` 指定安装目录，用 `--service` 指定 PM2 进程名。

重启后，用比赛所有者或有「编辑比赛」权限的账号打开一场 ACM 比赛，从侧栏进入 **比赛配置与工作台**。

[安装图解][install] · [脚本参数](docs/usage.md#脚本安装与升级) · [卸载与恢复](docs/usage.md#卸载与恢复) · [常见问题][troubleshoot]

## 校赛示例

一场校赛要同时排出全校名次和新生名次，可以直接给总榜加一个「新生榜」。两张榜共用同一份提交记录，分别排名和评奖。

1. 在工作台的 **比赛类型与功能** 选择「线下赛」并确认应用，再到 **赛制与计分** 选择 Hydro、ICPC 区域赛或 CCPC，确认同分规则和解封时间。
2. 打开 **榜单与奖项 → 编辑手动分榜**，点击「添加手动分榜」，命名为「新生榜」，勾选参赛队伍并保存。
3. 切到 **各榜奖项**，在「新生榜」一行点「配置奖项」。新分榜默认不发奖。填写金、银、铜奖名额，按需开启榜内「一血奖」。点击「保存设置」。
4. 返回工作台，在 **赛事总览 → 观众视角** 切换「所有队伍」和「新生榜」，核对名单。确认无误后，可在 **公开与访问** 开启「公开榜单」，让观众免登录看榜。
5. 赛后打开 **成绩与颁奖 → 成绩比较与 CSV**，选择「新生榜」和成绩来源，点击「应用」。确认导出提示中出现「新生榜」后，下载该榜的成绩 CSV、获奖名单 CSV 或 CDP 滚榜包。

直接点工作台的 **下载 CDP 滚榜包（ZIP）** 会导出全场当前成绩，保留正式参赛、非正式参赛和全部手动分榜。一支队伍可以属于多个分榜。全场包还会汇总主榜和各分榜的奖项。颁奖台本始终只列所选榜的获奖队伍。[导出历史快照](docs/usage.md#cdp-滚榜包)时，使用当时的分榜名称和成员名单。

> **CDP 含封榜后的真实判定，请仅交给滚榜工作人员。** 给观众分享比赛进度时，请使用公开榜单链接。

## 办赛指南

| 场景 | 操作手册 |
| --- | --- |
| 准备赛场 | [导入 Onsite 名单][onsite] · [维护学校校徽][logos] · [分配座位与 IP](docs/usage.md#座位与-ip) · [机位签到][presence] |
| 配置榜单 | [排名与奖项](docs/usage.md#规则) · [CCPC 隐藏题号](docs/usage.md#ccpc-新榜单模式) · [检查观众与选手视角][audience] |
| 选手与志愿者 | [命令行交题][submit] · [打印代码和小票][print] · [配送气球][balloons] |
| 裁判工作 | [答疑与公告][clarifications] · [监控评测队列][judging] · [暂缓公布与人工改判][jury] |
| 现场转播 | [配对大屏][screens] · [导播台与 OBS][broadcast] · [配置 STUN][stun] · [录制屏幕和摄像头][capture] |
| 成绩与颁奖 | [比较快照与导出名单][results] · [滚榜与颁奖台本][resolver] · [对接 CCS Contest API][ccs] |

制作选手反应视频时，可另外部署[媒体机][worker]。插件 v2.0.0 沿用媒体机 v1.4.3，已有连接码可继续使用。[Docker Compose 配置](docs/media-worker.compose.yaml) · [生成第一条视频][render]

## 开发与贡献

准备 Node.js 22+ 和 [pnpm 11.25.0](package.json)。演示比赛使用模拟数据和权限，无需安装 Hydro。

```bash
git clone https://github.com/Albert-Li-Sz/HCB.git
cd HCB
pnpm install --frozen-lockfile
pnpm preview
```

打开[演示榜单](http://127.0.0.1:18900/)或[比赛工作台](http://127.0.0.1:18900/contest/demo/control)，即可试用上面的校赛示例。预览服务仅监听本机地址。

- 修改前端资源后，用 `pnpm build` 重新构建。`pnpm typecheck` 检查 Hydro 接口类型，`pnpm test` 运行单元测试。
- 构建打印和交题客户端需要 Go 1.22+。依次运行 `pnpm build:print-client`、`pnpm build:submit-client` 和 `pnpm build`。
- 完成客户端构建后，安装 Chrome 和 FFmpeg，运行 `pnpm test:ui` 检查桌面和移动端交互。更多场景见[验证记录](docs/verification.md)。

欢迎提交 [Issue][issues] 或 [Pull Request][pulls]。报告问题时请附上插件版本、Hydro 版本、复现步骤和预期结果。请隐去选手资料、访问令牌和未公开的比赛数据。

## 致谢与许可

感谢 [Hydro](https://github.com/hydro-dev/Hydro)、[XCPCIO](https://github.com/xcpcio/xcpcio)、[ICPC Live](https://github.com/icpc/live-v3) 和 [Resolver-Web](resolver/CHANGES.md) 等项目。

本项目自研代码采用 [MIT 许可证](LICENSE)，迁入的代码保留[原项目许可声明](licenses/Hydro-Contest-Better.txt)。第三方代码、字体和标识各自的许可与来源见 [NOTICE](NOTICE) 和 [licenses](licenses/)。

滚榜与大屏中源自 ICPC Tools 的部分适用 [ICPC Software License](licenses/ICPC-Software-License.txt)。商业或创收用途需获 ICPC Foundation 书面许可，基金会可书面撤销授权。使用者须公开源码，并在分发版本中附上该许可。

[release]: https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.2.1
[install]: https://albert-li-sz.github.io/Hydro-Contest-Better/#install
[troubleshoot]: https://albert-li-sz.github.io/Hydro-Contest-Better/#troubleshoot
[onsite]: https://albert-li-sz.github.io/Hydro-Contest-Better/#onsite
[logos]: https://albert-li-sz.github.io/Hydro-Contest-Better/#school-logos
[presence]: https://albert-li-sz.github.io/Hydro-Contest-Better/#presence
[audience]: https://albert-li-sz.github.io/Hydro-Contest-Better/#audience
[submit]: https://albert-li-sz.github.io/Hydro-Contest-Better/#submit-client
[print]: https://albert-li-sz.github.io/Hydro-Contest-Better/#print
[balloons]: https://albert-li-sz.github.io/Hydro-Contest-Better/#balloons
[clarifications]: https://albert-li-sz.github.io/Hydro-Contest-Better/#clarifications
[judging]: https://albert-li-sz.github.io/Hydro-Contest-Better/#judging
[jury]: https://albert-li-sz.github.io/Hydro-Contest-Better/#jury
[screens]: https://albert-li-sz.github.io/Hydro-Contest-Better/#screens
[broadcast]: https://albert-li-sz.github.io/Hydro-Contest-Better/#broadcast
[stun]: https://albert-li-sz.github.io/Hydro-Contest-Better/#stun
[capture]: https://albert-li-sz.github.io/Hydro-Contest-Better/media-worker.html#screen-archive
[results]: https://albert-li-sz.github.io/Hydro-Contest-Better/#results
[resolver]: https://albert-li-sz.github.io/Hydro-Contest-Better/#resolver
[ccs]: https://albert-li-sz.github.io/Hydro-Contest-Better/#integration
[worker]: https://albert-li-sz.github.io/Hydro-Contest-Better/media-worker.html#install
[render]: https://albert-li-sz.github.io/Hydro-Contest-Better/media-worker.html#render
[issues]: https://github.com/Albert-Li-Sz/HCB/issues
[pulls]: https://github.com/Albert-Li-Sz/HCB/pulls

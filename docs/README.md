# HCB 办赛手册

**[V0.9.0-rc.8 预览版](releases/v0.9.0-rc.8.md)**　[RC8 试办指南](site/pages/rc8.md) · [Ubuntu 选手机](contest-image.md) · [注册、资料审核和独立插件迁移](registration.md) · [配置多考点、团队报名、混合赛和 IOI](contest-sites.md)

预览版先安装 HCB Plugin 2.8.0-rc.8，Desktop、CC 和 Relay 按需使用 0.9.0-rc.8。稳定版 V0.8.1 配套插件 2.7.1。

[在线文档](https://albert-li-sz.github.io/HCB/) · [安装教程](https://albert-li-sz.github.io/HCB/install/) · [返回首页](../README.md) · [下载稳定版](https://github.com/Albert-Li-Sz/HCB/releases/latest) · [更新日志](https://github.com/Albert-Li-Sz/HCB/releases)

[V0.8.1 发行说明](releases/v0.8.1.md) · [从旧版升级](workstations.md#从旧版升级) · [多工作站办赛与选手端安装](workstations.md) · [分配岗位和连接设备](../desktop/README.md)

**[办赛工作台](operations.md)**　[复制比赛](operations.md#复制比赛) · [分配岗位](operations.md#分工和权限) · [布置机房](operations.md#机房图) · [一键检查](operations.md#一键检查) · [主备中转](operations.md#主备中转) · [操作审计和归档](operations.md#审计与归档)

第一次办赛，按顺序完成[安装插件](../README.md#快速安装)、[选择办赛场景](site/pages/first-contest.md#选择办赛场景)和[两队试办](site/pages/rc1.md)。启用分区后，选手报名时只选考点，按考点使用网页、网页加 Agent 或 HCB CC。需要工作站的场次再[连接 Desktop](../desktop/README.md#第一次连接比赛)。看榜、打印和现场颁奖无需 Relay。只看实时视频可按网络条件直连，需要保存新录像时先[接入 Relay](relay.md)。

[取消和恢复参赛资格](contest.md#取消和恢复参赛资格) · [Linux 工作站安装与更新](../desktop/README.md#linux-图形版开发测试)

## 按工作查找

| 工作 | 操作说明 |
| --- | --- |
| 站点管理员 | [安装与升级](usage.md#安装) · [升级备份](usage.md#升级前备份证书数据) · [卸载与恢复](usage.md#卸载与恢复) |
| HCB CC 选手端 | [页面入场和答题](site/pages/cc.md) · [部署与演练](site/pages/cc-setup.md) · [现场处置](site/pages/cc-incident.md) |
| 赛务 | [场景预设](contest.md#办一场比赛) · [参赛通知模板](site/pages/first-contest.md#发参赛通知) · [机房管理与名单导入](site/pages/seats.md#机房管理) · [Agent 候赛](site/pages/agent.md#技术组按座位号配机) · [学校标志](usage.md#学校-logo) · [座位与 IP](usage.md#座位与-ip) |
| 榜单 | [手动分榜与奖项](contest.md#设置分榜和奖项) · [计分规则](usage.md#规则) · [核对观众视角](usage.md#管理员检查观众视角) |
| 现场服务 | [桌面端打印管理](../desktop/README.md#连接打印工作站) · [服务器队列](usage.md#打印服务器管理) · [气球配送](usage.md#气球配送) · [机位监控](usage.md#机位监控) |
| 裁判 | [答疑](usage.md#答疑台) · [评测监控](usage.md#评测监控) · [裁判操作](usage.md#裁判操作) · [网页场次的 Agent 命令](usage.md#选手命令行-submit) |
| 现场画面 | [配对大屏](usage.md#连接并远程管理大屏) · [导播与 OBS](usage.md#直播) · [监考与录像](relay.md) · [反应视频](../media-worker/README.md) |
| 赛后 | [成绩与 CDP](usage.md#成绩与导出) · [滚榜与颁奖](usage.md#resolver-滚榜) · [代码归档](contest.md#下载按队伍整理的代码) |

## 排查问题

- **桌面端无法连接**　先核对 Hydro 插件与桌面端是否配套。反向代理须透传桌面端请求头和 WebSocket。[登录与连接](../desktop/README.md#第一次连接比赛)
- **打印任务卡住**　核对本机接单状态和打印机分区。已有出纸但缺少回执的任务，请先查纸张和队列，避免重复打印。[工作站故障处理](../desktop/README.md#发生故障时)
- **某个分榜没有获奖者**　新建分榜默认不发奖。先在「各榜奖项」填写规则，再核对成绩来源和所选榜单。[分榜与颁奖](contest.md#设置分榜和奖项)
- **监看或回放中断**　已选中转的比赛会等待中转恢复。请检查节点、网络和存储。[Relay 部署与恢复](relay.md)

## 开发与测试

在仓库根目录安装 Node.js 22+ 和项目指定的 pnpm 版本，执行 `pnpm install --frozen-lockfile`。构建打印与交题客户端需要 Go，完整页面测试需要 Chrome 和 FFmpeg。

| 范围 | 命令与资料 |
| --- | --- |
| Hydro 插件 | `pnpm lint`、`pnpm build`、`pnpm typecheck`、`pnpm test`、`pnpm test:clients`、`pnpm test:ui` |
| 桌面端 | [原生构建和检查](../desktop/README.md#本地构建和检查) · [桌面端接口](../desktop/README.md#接口与数据) · [并行准备发行包](../desktop/README.md#并行准备发行包) |
| 中转与录像 | `pnpm test:relay` · `python3 -B scripts/check-relay-install.py`（先构建 `hcb-relay:ci` 测试镜像） · [验证记录与容量边界](verification.md) |
| API | [CCS Contest API](usage.md#ccs-api2026-01) · [HCB 设计文档](next-generation/HCB-下一代办赛系统设计.md) · [早期接口规划图](next-generation/HCB-下一代办赛系统设计.xmind) |

需要图文版时，可打开本仓库的 [HCB 图文手册](index.html)，或按[本地离线手册说明](site/README.md#带进不通外网的机房)生成与源码配套的手册。旧插件的版本与验收记录存放在[历史档案](archive/README.md)。

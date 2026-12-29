# HCB 办赛手册

[在线手册](https://albert-li-sz.github.io/HCB/) · [本地离线版](site/README.md#带进不通外网的机房) · [图文速查](index.html) · [项目首页](../README.md) · [发行记录](https://github.com/Albert-Li-Sz/HCB/releases)

第一次办赛，先完成[服务器安装](site/pages/install.md)，再建一场只有一道样题的[测试赛](site/pages/first-contest.md)。请两支队分别用正确解和错误解提交。选手记下回执号，裁判对照结果，赛务确认观众能看到哪些成绩。

![两队彩排从建赛和入场到提交、复核、现场设备、归档的顺序](images/manual/guide-start-trial.png)

**按版本查阅。** [V0.9.0 正式版](releases/v0.9.0.md)使用插件和 Agent 2.8.0、Desktop 构建 30、CC 构建 23、Relay 和 Deploy 0.9.0。[按考点办赛](site/pages/venues.md) · [升级与回滚](site/pages/maintenance.md) · [旧版本档案](archive/README.md)

**v0.10.0-rc.1 开发中。** 用配套源码演练[办赛中心](site/pages/center.md)，按队伍查入场、设备和回执。现场操作见[补录与预留](site/pages/venues.md#临时补录与预留名额)、[CC 断外网换机](site/pages/cc-setup.md#冻结版本与断外网换机)和[升级前检查](site/pages/maintenance.md#升级前只读检查)。

## 按工作查找

| 我在负责 | 开始前 | 现场与赛后 |
| --- | --- | --- |
| 服务和权限 | [安装](site/pages/install.md) · [岗位](workstations.md) · [配置参考](usage.md) | [备份、升级与回滚](site/pages/maintenance.md) · [验收记录](verification.md) |
| 赛务 | [选择赛制与分榜](contest.md) · [报名、截止和补邀](registration.md) · [混合赛](contest-sites.md) | [工位检查](operations.md) · [座位变更](site/pages/seats.md) · [导出与归档](site/pages/exports.md) |
| 机房技术 | [制作 Ubuntu 介质](contest-image.md) · [PXE 引导](site/pages/deploy.md) · [镜像分发与地址规划](site/pages/deploy-batch.md) | [首启验收](site/pages/deploy-handoff.md) · [Agent 进场](site/pages/agent.md) · [系统放行与恢复](site/pages/agent-lab-platforms.md) |
| 监考和选手支持 | [CC 部署](site/pages/cc-setup.md) · [选手速查](site/pages/cc.md) | [入场异常](site/pages/cc-incident.md) · [监看和录像](site/pages/recording.md) |
| 现场服务 | [连接 Desktop](../desktop/README.md) · [Linux 工作站](site/pages/linux.md) | [分区打印与气球](site/pages/printing.md) · [值班工作台](site/pages/operations.md) |
| 裁判 | [计分、分榜和封榜](site/pages/ranking.md) · [赛事接口](site/pages/ccs.md) | [评测、答疑和公告](site/pages/judging.md) · [滚榜和颁奖](site/pages/ceremony.md) |
| 导播与媒体 | [配对大屏](site/pages/screens.md) · [部署 Relay](relay.md) | [OBS 直播](site/pages/broadcast.md) · [Reaction 工作站](../media-worker/README.md) |

### 场馆装机与放行

装机管理员把备份过的样机编入草稿，在 Deploy 复核网卡、磁盘序列号和目标地址。赛务在 Desktop 为匹配的分区签发 Agent 邀请。**只有 Deploy 的写盘授权允许清空目标盘。** 首启后还需核验网络、座位和队伍，最后放行。

[![技术组和赛务按顺序确认批次、邀请、安装、机位和放行](images/manual/guide-start-installation.png)](../deploy/README.md)

## 排查问题

- **桌面端连不上**　比对组件版本，核对反向代理是否透传桌面端请求头和 WebSocket。[首次连接](../desktop/README.md#第一次连接比赛)
- **IP 与预览不同**　先分清临时 DHCP 租约和比赛地址，核对 MAC、装机批次、分区及首启报告。按座位切换的批次要等待选座确认。[首启排障](site/pages/deploy-handoff.md)
- **打印已出纸却未完成**　先核对纸张、任务编号和系统队列，确认实际结果再接管，避免重复出纸。[打印故障接管](site/pages/printing.md#故障接管)
- **某分榜没有获奖者**　核对奖项规则和成绩来源。新建分榜默认不发奖。[设置分榜和奖项](contest.md#设置分榜和奖项)
- **视频中断**　检查已选节点、网络和存储。等待恢复或手动切换已配对节点，再验证录像。[中转恢复](relay.md)

更多情况见[常见问题](site/pages/faq.md)。交接时记下时间、比赛、考点、组件版本和可复现步骤。截图请遮住令牌、选手资料和未解封成绩。

## 开发与测试

在仓库根目录使用 Node.js 22+ 和 `package.json` 指定的 pnpm，执行 `pnpm install --frozen-lockfile`。Go 用于客户端与部署工具。浏览器回归需 Chrome，音视频检查还需要 FFmpeg。原生工作站依照各端手册准备工具链。

执行 `pnpm preview` 后可打开[办赛中心](http://127.0.0.1:18900/d/system/hcb/center)、[服务器状态](http://127.0.0.1:18900/d/system/hcb/center#host)或[比赛管理员视角](http://127.0.0.1:18900/d/system/hcb/center?role=manager)。本地演练使用模拟数据。真实采样需要在 Hydro 中用系统管理员账号打开办赛中心。

| 范围 | 复跑命令或入口 |
| --- | --- |
| 插件与前端 | `pnpm lint`、`pnpm typecheck`、`pnpm build:submit-client`、`pnpm build:print-client`、`pnpm build`、`pnpm test`、`pnpm test:clients`、`pnpm test:ui`。改动 ICPC Live 后加跑 `pnpm check:live` |
| Deploy | `pnpm test:deploy`、`pnpm test:deploy:ui`、[构建与 800 台模拟演练](../deploy/README.md)。用 `HCB_DEPLOY_TEST_BIN` 指定已解压的本机控制器可执行文件后，可直接验收打包版本 |
| 跨组件配机 | `pnpm test:deploy:chain`。需 Python 3 和本机 `mongod`，可用 `HCB_MONGOD` 指定路径。测试使用临时数据库和回环监听，模拟 PXE 请求 |
| Desktop 与 CC | [Desktop 构建](../desktop/README.md) · [CC 构建](../cc/README.md)。运行 `pnpm test:desktop`、`pnpm test:desktop:native`、`pnpm cc:check`、`pnpm test:cc`、`pnpm test:cc:native` |
| 交题与打印 | `pnpm test:submit-client`、`pnpm test:print-client`。实体打印机和现场网段需另做验收 |
| 现场画面 | `pnpm test:relay` · [媒体机测试](../media-worker/README.md) · [性能数据与复跑](performance.md) |
| 文档 | [配图源数据与箭头标注](../scripts/manual-figures/data/README.md) · [在线、离线构建和回归](site/README.md) |

[接口参考](usage.md#ccs-api2026-01) · [系统设计](next-generation/HCB-下一代办赛系统设计.md) · [早期接口规划图](next-generation/HCB-下一代办赛系统设计.xmind)

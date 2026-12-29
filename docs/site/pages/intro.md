# HCB 办赛手册

从两支队伍的彩排开始。日常比赛直接用 Hydro 网页，现场赛可以接入机房、打印和大屏，网络预选赛可以按考点启用监考。

[办第一场比赛](first-contest.md) · [选手入场](cc.md) · [现场排障](faq.md) · [批量装机](deploy.md)

## 从哪里开始

1. 在 Hydro 服务器上[安装插件](install.md)。进入测试赛，打开「比赛配置与工作台」，确认能看到本场的配置和名单。
2. [选办赛场景](first-contest.md#选择办赛场景)。周赛沿用原生报名即可。需要报名截止、例外邀请或线上线下同赛时，再开[考点与分区](venues.md)。新建比赛可选 ACM 或普通 IOI，已有严格 IOI 比赛可以继续使用。
3. 准备两个独立的选手账号，分别验证入场、提交、查榜和导出。现场赛还要实际走一次[配机、候赛和放行](seats.md)。遇到掉线或换机，用[交班演练](rc3.md)核对处理顺序。

![两支测试队从入场、交题和核对封榜一直走到赛后归档](../../images/manual/guide-start-trial.png)

**V0.9.0 正式版**　[下载发行包](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.9.0) · [离线手册](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0/HCB-Handbook-0.9.0.zip) · [校验文件](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0/SHA256SUMS)

先安装 Plugin 2.8.0，再按需选用 Agent 2.8.0、Desktop 0.9.0 构建 30、CC 0.9.0 构建 23，以及 Relay 和 Deploy 0.9.0。从旧版迁移时，先查[注册设置与升级顺序](maintenance.md#升级到正式版前的演练)。

> [!NOTE]
> **v0.10.0-rc.1 开发中。** 试用配套源码时，从[办赛中心](center.md)按队伍排查问题，演练[临时补录](venues.md#临时补录与预留名额)、[断外网换机](cc-setup.md#冻结版本与断外网换机)和[升级前检查](maintenance.md#升级前只读检查)。本手册中标注开发中的步骤不适用于上面的正式版安装包。

## 我需要安装什么

| 场景 | 选手电脑 | 工作人员与服务器 |
| --- | --- | --- |
| 周赛、练习或自由报名 | 浏览器 | Hydro 网页。使用 HCB 榜单、滚榜或导出时装插件 |
| 现场赛，机房已有系统 | 浏览器、本地 IDE，可加 [Agent](agent.md) | [Desktop](desktop.md) 管理机位、放行、打印和气球 |
| 现场赛，重装整批电脑 | Ubuntu、Firefox、Agent | [Deploy](deploy.md) 负责引导和安装，Desktop 负责配机 |
| 网络预选赛 | 按要求安装 [CC](cc-setup.md) 并授权采集 | Desktop 监看，需要留存录像时接 [Relay](relay.md) |
| 线上线下同场 | 各考点按本地规则入场 | 同一场比赛共用赛程和成绩，分别设置考点权限与录像 |

只看实时画面时，网络条件允许的场次可直连。已选 Relay 的场次中断后等待重连，或由管理员手动切换到已配对的节点。试录、通过片段和全程录像都需要 Relay。公开直播另行授权。

**准备线下大场馆。** 先在隔离网用一台已备份的样机走通[网络引导](deploy.md)、[地址预览与磁盘核对](deploy-batch.md)、[配机邀请和首次启动](deploy-handoff.md)，再扩大批次。已有可用系统的机房可直接用 [Windows 与 Ubuntu 配机指南](agent-lab-platforms.md)。

操作图使用演练数据。部分配图保留开发阶段或早期预览版的界面，部署时请按发行页的文件名和应用内构建号核对。

## 工作台预览

在 Desktop 的「首页 → 赛事总览」先比对比赛和时间。下图 11 项中有 2 项待核对。进入「设备状态」查找缺少的一块大屏和两台采集设备，恢复后重新检查。

![赛事总览中比赛名、一键检查和现场状态的具体位置](../../images/manual/guide-start-dashboard.png)

## 按岗位查文档

- 站点管理员可查[账号资料与审核](registration.md)、[升级和回滚](maintenance.md)、[Linux 工作站](linux.md)。
- 赛务可查[名单与机位](seats.md)、[分榜与奖项](ranking.md)、[工作台交班](operations.md)。裁判可查[答疑与判罚](judging.md)。
- 现场工作人员可查[打印和气球](printing.md)、[大屏分区](screens.md)、[导播与监考](broadcast.md)、[录像与 Reaction](recording.md)。
- 选手可查 [CC 答题与提交](cc.md)、[掉线与换机](cc-incident.md)或 [Agent 终端命令](agent.md)。
- 赛后可查[滚榜与颁奖](ceremony.md)、[成绩、CDP 与代码归档](exports.md)、[对接 CCS](ccs.md)。

按 `Ctrl K`、`⌘ K` 或 `/` 搜索页面和命令。点击配图可放大、拖动，按 `Esc` 返回原位置。

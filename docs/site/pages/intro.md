# HCB 办赛手册

HCB 把榜单、赛务和现场设备接入 Hydro。选手仍用原来的账号参赛，工作人员按比赛分配权限，用同一份成绩完成滚榜、颁奖和归档。

[办一场训练赛](first-contest.md) · [准备机房](agent.md) · [准备线上赛](cc-setup.md) · [我是选手](cc.md)

## 从哪里开始

先在运行 Hydro 的服务器上[安装 HCB Plugin](install.md)。网页和服务端随插件一起部署。只需要网页榜单、滚榜和成绩导出时，装到这里就够了。

已经装好了？跟着[办第一场比赛](first-contest.md)走一遍，从创建训练赛到检查观众看到的榜单。

[V0.8.1 稳定版](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.8.1) 配套 HCB Plugin 2.7.1，修复 [Desktop 授权](desktop.md)时可能出现的 `CsrfTokenError`，加快 [Relay](relay.md) 重启后的监看画面恢复。提交回执、重要公告、封榜和奖牌的核对方法见[办赛工作台](operations.md#赛中核对)。需要同屏显示多个页面时，请看[大屏分区](screens.md#给一台大屏分区)。

想试用 V0.9.0-rc.4？先[用两支队伍试办](rc1.md)。已经在用预览版的老师，可以看[如何在当前页面开启和配置功能](rc4.md)，或演练[断线后查回执、换机和交班](rc3.md)。

正在准备监考赛？[按监考赛图解彩排](rc2.md)，看看 180 名选手共用 60 台机位时怎样估算带宽，断线后怎样查回打印任务，赛后在哪里核对成绩和录像。机房不方便联网时，提前[下载离线手册](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0-rc.4/HCB-Handbook-0.9.0-rc.4.zip)，解压后打开 `index.html`。

## 我需要安装什么

| 想做的事 | 需要的组件 | 装在哪里 |
| --- | --- | --- |
| 管理比赛、榜单、滚榜和成绩 | [Plugin](install.md) | Hydro 服务器 |
| 接打印机、小票机，控制本机多屏 | Plugin ＋ [Desktop](desktop.md) | 工作人员电脑 |
| 使用 CC 选手端参赛 | 配套 Plugin ＋ [HCB CC](cc.md) | [选手电脑](cc-setup.md) |
| 命令行交题、查询和申请打印 | Plugin ＋ [Agent](agent.md)（网页机房赛）或[预览版 CC](rc1.md#cc-可以直接从终端交代码吗) | 选手电脑 |
| 直播导播、OBS、实时监考 | Plugin ＋ Desktop | 导播机、监考机 |
| 留存录像、制作 Reaction | Plugin ＋ [Relay](relay.md) ＋ Desktop | 中转服务器和渲染工作站 |

选手可在浏览器中授权采集。只看实时画面时，未接入 Relay 的站点可直连。接入后每场比赛使用一台 Relay，掉线时等待重连，比赛管理员可手动切换到其他已配对的节点。**试录、提交片段和全程录像都需要 Relay。**

## 工作台预览

![HCB Desktop 的赛事总览、现场设备和待处理事项](../../images/hcb-desktop.png)

## 按岗位查文档

- **站点管理员**　[安装与检查](install.md) · [升级与回滚](maintenance.md) · [部署视频中转](relay.md)
- **赛务与裁判**　[账号与机位](seats.md) · [分榜和奖项](ranking.md) · [答疑与判罚](judging.md)
- **现场工作人员**　[打印与气球](printing.md) · [大屏](screens.md) · [导播与监考](broadcast.md)
- **赛后工作人员**　[滚榜与颁奖](ceremony.md) · [成绩、CDP 和代码归档](exports.md)

点击搜索图标，或按 `Ctrl K` / `⌘ K`，可以查找页面、章节和命令。

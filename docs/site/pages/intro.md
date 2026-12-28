# HCB 办赛手册

HCB 把榜单、赛务和现场设备接入 Hydro。选手仍用原来的账号参赛，工作人员按比赛分配权限，用同一份成绩完成滚榜、颁奖和归档。

[办第一场比赛](first-contest.md) · [注册与报名](registration.md) · [RC8 按考点办赛](rc8.md) · [Ubuntu 选手机](contest-image.md) · [准备 XCPC 现场赛](seats.md#机房管理) · [准备网络赛](cc-setup.md) · [CC 选手速查](cc.md)

## 从哪里开始

先在运行 Hydro 的服务器上[安装 HCB Plugin](install.md)。网页和服务端随插件一起部署。只需要网页榜单、滚榜和成绩导出时，装到这里就够了。

已经装好了？先[选择办赛场景](first-contest.md#选择办赛场景)，用两支测试队核对题目、提交、榜单和本场需要的设备。RC8 可在同一场比赛安排现场和网络队伍。新建比赛可选 ACM 或普通 IOI，旧的严格 IOI 比赛仍可使用。

[V0.8.1 稳定版](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.8.1) 配套 HCB Plugin 2.7.1，修复 [Desktop 授权](desktop.md)时可能出现的 `CsrfTokenError`，加快 [Relay](relay.md) 重启后的监看画面恢复。提交回执、重要公告、封榜和奖牌的核对方法见[办赛工作台](operations.md#赛中核对)。需要同屏显示多个页面时，请看[大屏分区](screens.md#给一台大屏分区)。

试用 [V0.9.0-rc.8 预览版](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.9.0-rc.8) 时，先在[测试站安装](install.md#试装预览版)，再按[多考点指南](rc8.md)让两队分别从现场和网络入场。机房赛请看[从排座到放行](rc5.md)。也可直接查看[在当前页面配置功能](rc4.md)和[断线、换机与交班](rc3.md)。

[监考赛彩排](rc2.md)涵盖带宽估算、打印回执和赛后核对。机房不方便联网时，请将与所用版本配套的离线手册保存到本地。[下载 RC8 离线手册](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0-rc.8/HCB-Handbook-0.9.0-rc.8.zip)

## 我需要安装什么

| 想做的事 | 需要的组件 | 装在哪里 |
| --- | --- | --- |
| 管理比赛、榜单、滚榜和成绩 | [Plugin](install.md) | Hydro 服务器 |
| 接打印机、小票机，控制本机多屏 | Plugin ＋ [Desktop](desktop.md) | 工作人员电脑 |
| 使用 CC 选手端参赛 | 配套 Plugin ＋ [HCB CC](cc.md) | [选手电脑](cc-setup.md) |
| 网页场次的终端交题、查询和打印 | Plugin ＋ [独立 Agent](agent.md) | 选手电脑 |
| 直播导播、OBS、实时监考 | Plugin ＋ Desktop | 导播机、监考机 |
| 留存录像、制作 Reaction | Plugin ＋ [Relay](relay.md) ＋ Desktop | 中转服务器和渲染工作站 |

网页和 CC 选手按本场要求分别授权采集。只看实时画面时，网络条件允许的场次可以直连。已选 Relay 的场次掉线时等待重连，管理员可手动切换到其他已配对的节点。**试录、提交片段和全程录像都需要 Relay。**

## 工作台预览

![HCB Desktop 的赛事总览、现场设备和待处理事项](../../images/hcb-desktop.png)

## 按岗位查文档

- **站点管理员**　[安装与检查](install.md) · [升级与回滚](maintenance.md) · [部署视频中转](relay.md)
- **赛务与裁判**　[账号与机位](seats.md) · [分榜和奖项](ranking.md) · [答疑与判罚](judging.md)
- **现场工作人员**　[打印与气球](printing.md) · [大屏](screens.md) · [导播与监考](broadcast.md)
- **赛后工作人员**　[滚榜与颁奖](ceremony.md) · [成绩、CDP 和代码归档](exports.md)

点击搜索图标，或按 `Ctrl K` / `⌘ K`，可以查找页面、章节和命令。

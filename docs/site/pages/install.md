# 安装 HCB Plugin

在 Hydro 服务器安装一次插件，网页和服务端就会随 Hydro 加载。无需为它另建数据库、部署独立 Web 服务或启动 Docker。

| 目标 | 选择 |
| --- | --- |
| 新建稳定站 | 按下文固定安装 [V0.9.0](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.9.0)，插件版本为 2.8.0 |
| 已经装过插件 | 先看[升级与回滚](maintenance.md)，记录当前版本和备份位置 |
| 从旧版升级到 0.9.0 | 先在独立站[演练升级](maintenance.md#升级到正式版前的演练)，尤其要检查旧考点和注册资料 |
| 服务器不通外网 | 携带同一版本的完整安装包和校验文件，[离线安装](install.md#离线安装) |

## 安装前检查

以下步骤适用于[按官方方式部署的 Hydro 5.x](https://docs.hydro.ac/zh/docs/Hydro/install)。用平时启动 Hydro 和 PM2 的系统账号登录，后续操作沿用这个终端和站点配置。

![先核对运行账号和站点配置，记下 PM2 服务和实例数，再决定安装还是升级](../../images/manual/guide-ops-install-route.png)

```bash
node -v
printf 'HYDRO_PROFILE=%s\n' "$HYDRO_PROFILE"
hydrooj addon list
pm2 list
command -v curl tar
```

- Node.js 需要 **22 或以上**。最后一行应分别打印 `curl` 和 `tar` 的路径。
- `HYDRO_PROFILE` 为空时选用默认配置。多站点主机先确认配置名称、插件清单和 PM2 服务属于同一站点。
- 记下 PM2 服务名和实例数，确认每个实例都为 `online`。下文使用默认服务名 `hydrooj`。自定义目录或服务请先看[参数表](install.md#指定版本与目录)。
- 插件列表里如果已有 `hydro-scoreboard-xcpcio-plus` 或指向它的路径，先查版本。发现重复加载、目录混用或实例掉线时，先[排查安装环境](faq.md#安装脚本找不到-hydro-或-pm2)。

**注册与登录。** Plugin 2.8.0 默认开启六项注册资料，CP OAuth 默认关闭。原站有独立注册插件时先[迁移配置](registration.md#迁移独立插件)。普通周赛可沿用原生报名。

## 一键安装

> [!WARNING]
> 安装和升级都会重启 Hydro。明确写出操作名会直接执行，V0.9.0 管理程序不检查是否正在比赛。请先备份数据库，选好维护时段。

在插件目录和 HCB 源码树之外准备一个工作目录。下面的命令下载独立管理脚本，随后安装指定稳定版。保留 `hcb.sh` 供下次查询和维护。

```bash
curl -fsSL https://raw.githubusercontent.com/Albert-Li-Sz/HCB/main/install.sh -o hcb.sh &&
  bash hcb.sh install --version v0.9.0
```

脚本从发行页下载插件，校验 SHA-256 和包内资源，备份并替换文件，注册插件，最后重启 Hydro。记下终端打印的**备份目录**。出现错误时保留输出，先查状态，避免重复执行。

想跟随 GitHub 最新稳定版时，下载后也可直接运行 `bash hcb.sh`，在首次安装菜单输入 `1` 回车。固定版本和交互安装只选一种。

```text
1 安装    0 退出
选择操作 [0] >
```

如果首项显示「升级」，按 `0` 退出，先走[既有站点检查](maintenance.md#检查当前版本)。单独保存的脚本每次都会联网取得管理程序，包括检查状态时。内网请改用下文的包内脚本。

## 确认安装成功

```bash
bash hcb.sh status
hydrooj addon list
pm2 list
```

1. 对照「插件」「注册」两行。按上面的版本安装应显示 **2.8.0**，`hydro-scoreboard-xcpcio-plus` 只加载一次。注册项可以是完整安装路径。
2. 核对所有相关 PM2 实例均为 `online`，数量与操作前一致。刷新 Hydro 首页，确认可以登录。
3. 用比赛管理员账号进入一场 ACM 测试赛，打开「比赛配置与工作台」。核对比赛标题和时间，查看「赛制与计分」，再到「赛事总览」查看待核对项目。尚未配置的现场设备可按实际办赛需求处理。
4. 用普通账号在另一个浏览器窗口打开同一场比赛，检查公开榜单、题目开放时间和可见范围。若管理员入口也没显示，先核对比赛、权限和插件注册。

![在比赛配置与工作台核对比赛时间、赛制与计分，并展开总览里的待核对项](../../images/manual/guide-ops-install-ui.png)

只办网页周赛时，到这里就可以[准备第一场比赛](first-contest.md)。需要值班、监考或现场配机，再按岗位部署 [Desktop](desktop.md) 等组件。

## 配套组件

检查 Plugin 和 Agent **2.8.0**、Desktop **0.9.0 构建 30** 和 CC **0.9.0 构建 23**。启用中转时[固定 Relay 版本](relay.md#固定镜像版本)为 **0.9.0**。现场考点在 Desktop 选定比赛和考点，再[下载本场 Agent](agent.md#获取本场安装包)。批量安装系统可选 [Deploy](deploy.md)，请单独准备原版 ISO。

## 试装预览版

**仅供复测历史版本。** RC8 早于 V0.9.0，缺少批量装机联动。正式部署按[一键安装](install.md#一键安装)或[版本升级](install.md#版本升级)执行。

先在独立测试站备份数据库并检查账号注册策略。[V0.9.0-rc.8 预览版](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.9.0-rc.8) 默认要求新注册用户填写全站六项资料。已使用 NianWise Tools 的站点请先[迁移独立插件设置](registration.md#迁移独立插件)。

在测试站的独立工作目录执行以下命令。已有插件时把 `install --version` 换成 `upgrade --version`，两种操作都会重启 Hydro。

```bash
curl -fsSL -o hcb.sh \
  https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0-rc.8/install.sh &&
  bash hcb.sh install --version v0.9.0-rc.8 &&
  bash hcb.sh status
```

按 [RC8 历史指南](rc8.md)核对整套预览版组件，只在独立测试站演练。

## 指定版本与目录

`--version` 使用 **HCB 发行标签**。下面两条命令展示非默认目录与 PM2 服务的写法，仅在对应站点首次安装时运行。请替换示例路径和服务名。

```bash
bash hcb.sh install --version v0.9.0 --dir /srv/hcb/plugin --service hydro-contest
bash hcb.sh status --dir /srv/hcb/plugin --service hydro-contest
```

| 参数 | 何时使用 |
| --- | --- |
| `--version v0.9.0` | 固定到指定发行版，脚本查找该版配套的插件包 |
| `--latest` | 从 GitHub 获取最新稳定版，无需同时指定 `--version` |
| `--dir /绝对路径` | 自定义插件位置，使用空目录或现有的同一插件目录 |
| `--service 名称` | 指定实际运行 Hydro 的 PM2 进程名，默认为 `hydrooj` |

默认目录为 `~/.hydro/addons/hydro-scoreboard-xcpcio-plus`。指定 `HYDRO_PROFILE` 后使用 `~/.hydro/profiles/<名称>/addons/hydro-scoreboard-xcpcio-plus`。后续查询、升级、回滚和卸载都要用同一账号、配置、目录和服务名。

## 版本升级

先按[维护步骤](maintenance.md#升级站点)暂停接单和输出、备份数据。**v0.10.0-rc.1 开发中**的独立脚本固定到旧版时，升级与覆盖安装可能提示无法确认赛程。请按[升级前只读检查](maintenance.md#升级前只读检查)使用新版完整目录。下例适用于原版稳定站脚本，在维护窗口内执行。

```bash
bash hcb.sh upgrade --version v0.9.0 &&
  bash hcb.sh status
```

确认插件为 **2.8.0** 且所有 Hydro 实例在线，再更新本场使用的组件。

| 顺序 | 实际验收 |
| --- | --- |
| 1. 中转 | 逐台更新 [Relay](relay.md#固定镜像版本)。需要录像时，先试录，再用测试赛中正式留存的分段验收回放 |
| 2. 工作站 | 用 [Desktop](desktop.md#比赛配置与录像设置) 检查授权、打印设备、录像权限和[导出空间](exports.md#桌面端导出限制) |
| 3. 选手机 | 现场网页赛试一台 [Agent](agent.md)，监考网赛试一台 [CC](cc-setup.md#批量铺机与回退)。核对入场、交题和打印后再批量更新 |
| 4. 外部系统 | 在测试赛断开并恢复[公开事件流](ccs.md#断线与资格变更)，确认榜单或滚榜工具从最后收到的事件续传 |

旧版 Linux 机房请从目标发行页重新取得安装包和脚本，校验后由管理员按 [Linux 更新说明](linux.md#更新时的系统授权)安装。

## 离线安装

![同一发行页取插件包与校验文件，在内网校验后解压并执行包内安装脚本](../../images/manual/guide-ops-offline.png)

1. 在联网电脑下载 [V0.9.0 插件包](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0/hydro-scoreboard-xcpcio-plus-2.8.0.tgz) 和[同名校验文件](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0/hydro-scoreboard-xcpcio-plus-2.8.0.tgz.sha256)。保留原文件名，把两份文件转到 Hydro 主机的同一工作目录。
2. 在该目录运行下列命令。安装目标应位于解压目录之外。已有插件的站点把第一条 `install.sh` 命令末尾的 `install` 改成 `upgrade`。

```bash
pkg=hydro-scoreboard-xcpcio-plus-2.8.0.tgz
sha256sum -c "$pkg.sha256" &&
  work=$(mktemp -d) &&
  tar -xzf "$pkg" -C "$work" &&
  bash "$work/package/install.sh" install &&
  bash "$work/package/install.sh" status
```

3. 校验失败时停止操作，重新取得同一发行版的两个文件。成功后按[安装验收](install.md#确认安装成功)核对 PM2、注册项和测试赛。
4. 留存原包和校验文件，离线维护时可再次校验并解压到新目录。运行解压出的 `package/install.sh`，不要附加 `--version` 或 `--latest`，这两个参数会触发联网下载。

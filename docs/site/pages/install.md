# 安装 HCB Plugin

在 **Hydro 服务器** 上完成安装。HCB Web 和服务端随插件一起加载，无需另外部署 Web、数据库或 Docker。

本页默认安装 V0.8.1 稳定版。试办多考点或 IOI 比赛时，请先完成安装前检查，再在独立测试站[试装预览版](install.md#试装预览版)。

## 安装前检查

本教程适用于[按官方方式部署的 Hydro 5.x](https://docs.hydro.ac/zh/docs/Hydro/install)。切换到平时运行 Hydro 和 PM2 的系统账号，在同一个终端里执行以下命令。

```bash
node -v
hydrooj addon list
pm2 list
command -v curl tar
```

确认 Node.js 至少为 22，插件列表能正常读取，PM2 中的 Hydro 进程处于 `online` 状态，最后两项都能找到路径。多配置站点先核对 `HYDRO_PROFILE`。默认 PM2 进程名为 `hydrooj`。

## 一键安装

> [!WARNING]
> 安装和升级都会重启 Hydro。脚本不会检查是否正在比赛。请先安排好维护时间。

在自己的工作目录下载独立脚本，保留 `hcb.sh` 供以后管理。下载成功后再执行脚本。

```bash
curl -fsSL https://raw.githubusercontent.com/Albert-Li-Sz/HCB/main/install.sh -o hcb.sh &&
  bash hcb.sh
```

首次运行时输入 `1` 并回车。输入 `0` 可退出。脚本下载 GitHub 最新稳定版，核对 SHA-256 和包内资源，注册插件并重启 Hydro。若看到升级菜单，说明当前配置已有安装，请先看[升级与回滚](maintenance.md)。

```text
1 安装    0 退出
选择操作 [0] >
```

## 确认安装成功

```bash
bash hcb.sh status
hydrooj addon list
pm2 list
```

1. 找到 `hydro-scoreboard-xcpcio-plus`。这是 HCB Plugin 在 Hydro 中的注册名。HCB V0.8.1 对应插件 2.7.1。
2. 确认所有相关 PM2 实例均为 `online`，刷新 Hydro 首页。
3. 用比赛管理员账号进入一场 ACM 比赛，打开 **比赛配置与工作台**。检查榜单和功能设置，再用普通账号核对公开范围。

![Hydro 比赛配置与工作台中的赛事检查](../../images/manual/control.png)

## 试装预览版

[V0.9.0-rc.7 预览版](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.9.0-rc.7) 配套 HCB Plugin 2.8.0-rc.7。先备份数据库，避开比赛时段。RC7 默认对新用户启用全站六项必填，已安装 NianWise Tools 的站点请先看[迁移独立插件](registration.md#迁移独立插件)。已有插件的测试站把下方的 `install --version` 改为 `upgrade --version`。操作会重启 Hydro。

```bash
curl -fsSL -o hcb.sh \
  https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0-rc.7/install.sh &&
  bash hcb.sh install --version v0.9.0-rc.7
bash hcb.sh status
```

确认插件版本为 **2.8.0-rc.7** 后，从同一发行页按需下载 Desktop 和 CC **0.9.0-rc.7**。按[多考点指南](rc7.md)核对报名、入场和计分。

## 指定版本与目录

需要固定到稳定版时，可用下面的命令代替交互安装。已安装的站点改用 `upgrade`。

```bash
bash hcb.sh install --version v0.8.1
```

| 参数 | 用途 |
| --- | --- |
| `--version v0.8.1` | 指定 HCB 发行标签，插件包版本由脚本匹配 |
| `--dir /绝对路径` | 指定插件目录，后续维护沿用相同参数 |
| `--service 名称` | 设置实际 PM2 进程名，默认 `hydrooj` |
| `--latest` | 获取最新稳定版 |

默认安装到 `~/.hydro/addons/hydro-scoreboard-xcpcio-plus`。使用 `HYDRO_PROFILE` 时，目录在相应的 `~/.hydro/profiles/<名称>/` 下。

## 版本升级

[V0.8.1 稳定版](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.8.1) 配套 HCB Plugin **2.7.1**。先升级插件，再更新 Relay 和客户端。升级会重启 Hydro，请安排维护时段。

已有插件的站点使用上面下载的脚本升级。首次安装时将 `upgrade` 换为 `install`。

```bash
bash hcb.sh upgrade --version v0.8.1
```

运行 `bash hcb.sh status`，确认插件显示 **2.7.1** 且 Hydro 正常运行。再按本站使用的组件完成升级。

| 使用场景 | 还需更新或检查 |
| --- | --- |
| 直播或录像经过中转 | 逐台更新 [Relay](relay.md#固定镜像版本)，在测试赛试录并回放 |
| 工作人员使用桌面端 | 更新 [Desktop](desktop.md#比赛配置与录像设置)，核查设备和[导出空间](exports.md#桌面端导出限制) |
| 选手使用答题客户端 | 更新 [CC 和机房脚本](cc-setup.md#批量铺机与回退)，先用一台电脑验证入场 |
| 接入外部榜单或滚榜工具 | 确认[公开事件流](ccs.md#断线与资格变更)断开后能从最后收到的事件续传 |

Linux 机房从旧版升级时，建议直接下载同一发行页的新版安装包和脚本，核对校验值后由管理员安装。[查看 Linux 更新说明](linux.md#更新时的系统授权)。

## 离线安装

从同一发行页下载 [插件包](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/hydro-scoreboard-xcpcio-plus-2.7.1.tgz) 和 [SHA-256 校验文件](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/hydro-scoreboard-xcpcio-plus-2.7.1.tgz.sha256)，放到服务器的同一目录。核验通过后解压到空目录，并运行包内脚本。

```bash
pkg=hydro-scoreboard-xcpcio-plus-2.7.1.tgz
sha256sum -c "$pkg.sha256" &&
  work=$(mktemp -d) &&
  tar -xzf "$pkg" -C "$work" &&
  bash "$work/package/install.sh" install
```

如果校验失败，重新下载同一发行版的两个文件。安装完成后按上文核对站点。接下来可以[办第一场比赛](first-contest.md)，或给工作人员[安装 Desktop](desktop.md)。

# 用 ICPC 2026 Ubuntu 部署 HCB 选手机

本轮只读检查了 `ubuntu-24.04.5-icpc2026-amd64.iso`，没有制作新镜像或写盘。建议先用可写的 UEFI 安装 U 盘试一台空机。每个考点共用一份配置，座位与登录凭据在装机后生成。选手机只装 Agent，浏览器使用原装 Firefox ESR，不装 CC、Desktop 或 Docker。

## 1. 准备比赛和文件

1. 在 Hydro 启用考点，线下选 **Web ＋ Agent**。开启机位服务、命令行交题和需要的打印服务。在 Desktop 排座并发布，设置桌面开放时间。在配机和放行页面下载本站 **Linux x64** 机房包。
2. 参照 [Hydro Contest OS 安装说明](https://contest.hydro.ac/zh/contest-os/install/)，将 ISO 全部内容（包括隐藏目录）解压到可写 FAT32 U 盘根目录。在根目录新建 `hcb/`，放入解压出的 `hcb-agent`、`submit-server.json` 和仓库的 [install-contest-agent.py](../scripts/install-contest-agent.py)。用项目自行构建时，将 `pnpm build:submit-client` 生成的 `submit-client/dist/hydro-submit-linux-amd64` 复制为 `hcb-agent`。
3. 核对 `hcb/submit-server.json`。尽量使用下载包内生成的真实编号。同一比赛、同一考点换服务器只改 `server`，保留 Hydro 域路径。示例中的比赛编号仅作演示。

```json
{
  "server": "http://10.10.0.8/d/system",
  "tid": "68ea00000000000000000000",
  "siteId": "main",
  "room": true
}
```

安装程序从这份配置生成 Agent 设置和 Firefox 收藏栏里的 **HCB 比赛入口**，链接为 `<server>/contest/<tid>`。已有的其他书签会保留。若希望输入 `https://hcb` 直达比赛，由赛场 DNS 把 `hcb` 指向网站，给网站配置包含 `hcb` 的证书并在系统和 Firefox 信任签发 CA。仅将站点根路径 `/` 重定向到该场比赛，保留 `/d/…` 路由。配置中相应使用 `https://hcb/d/system`。没有内网证书时可直接使用上面的内网地址和书签，不需要改选手机 IP。

## 2. 改 U 盘上的自动安装配置

**先备份并确认目标盘。** 镜像里的 Automated Install 使用整盘布局，可能清空目标盘。先在空盘虚拟机验证。不要直接发放镜像中公开密码且免密 sudo 的 `icpc` 账号。

- 实测镜像标识为 `20261019.80f5dd4`。保留 `autoinstall/default.yaml` 中的 `version: 1`、`source.id: icpc-ubuntu-desktop`（含 IDE）和原有离线安装配置。这份 ISO 的 `casper/install-sources.yaml` 只列出标准版和 `-minimal`，没有网页中提到的 `-full`。保留全部 squashfs 层，断开外网安装，不执行升级。
- 从 `packages` 去掉 `hydro-machine-tools`。本镜像只列了这一项，可删掉该两行配置。检查过这个包的文件清单，含首次开机配置向导和探测服务。没有证据表明编译器、IDE 或所有旧交题命令都属于它，不批量卸载其他包。
- 用赛站自有的维护账号替换默认账号及密码，另建非管理员 `contestant`，不要授予 sudo。若要通电直达候赛页，在安装配置里为该普通账号启用 GDM 自动登录。否则登录桌面后才会自动启动 Agent。
- 在 YAML **顶层** 追加以下内容。若已有 `late-commands`，只合并列表项。保留原有结构，无需再包一层 `autoinstall:`。第一项在安装器中向离线目标部署文件。后两项仅供使用 GDM 的专用选手机自动登录，要求目标机已包含 `/etc/gdm3/custom.conf` 和 `[daemon]` 段。若已有同名设置请修改原值，避免重复。

```yaml
late-commands:
  - [python3, /cdrom/hcb/install-contest-agent.py, --package, /cdrom/hcb, --target, /target, --user, contestant]
  - [sed, -i, '/^\[daemon\]$/a AutomaticLoginEnable=true', /target/etc/gdm3/custom.conf]
  - [sed, -i, '/^\[daemon\]$/a AutomaticLogin=contestant', /target/etc/gdm3/custom.conf]
```

安装器按 [Ubuntu 的 late-commands 约定](https://canonical-subiquity.readthedocs-hosted.com/en/latest/reference/autoinstall-reference.html#late-commands) 使用 `/target`。脚本只接受离线目录，拒绝把运行中的 `/` 当目标。它安装到 `/opt/hcb`，把 `submit`、`print`、`hcb-print` 和 `hcb-agent` 接到 `/usr/local/bin`，遇到该目录的其他同名程序会停止。Firefox 使用 [Bookmarks](https://firefox-admin-docs.mozilla.org/reference/policies/bookmarks/) 和 [DisplayBookmarksToolbar](https://firefox-admin-docs.mozilla.org/reference/policies/displaybookmarkstoolbar/) 策略。无需调整网卡、静态地址或 DNS 客户端设置。

## 3. 试装与验收

1. 在 GRUB 选择 **Automated Install**。先对比样机与原镜像的编译器、IDE、Firefox 包版本。用 `type -a submit print hcb-print` 和 `readlink -f /usr/local/bin/submit` 确认优先走 Agent。打开 Firefox 的 `about:policies` 核对书签策略。
2. Desktop 开配机窗口。新机器可先填写 `A1` 按回车，管理员批准该机后自动绑定。已经批准的机器可直接绑定。核对学校、队伍和座位。放行后，Agent 用绑定到该机来源 IP 的一次性票据打开比赛。若站点配置为手动登录，仍需登录。不要把已配机的用户目录或浏览器凭据克隆到其他机器。
3. 在演练赛执行 `submit info`、`submit A.cpp -l cpp`、`print A.cpp`，核对回执和打印目的地。共享打印机绑定考点，专用打印机勾选它服务的机房。Windows 机房只需手动启动本站包内的 `hcb-agent.exe`，使用终端命令前执行一次 `hcb-agent.exe install`。

普通全屏候赛只负责展示。要限制切换应用，须单独布置受管会话。本方案不会锁定操作系统。浏览器共享屏幕和摄像头仍需授权，并受[安全上下文限制](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia#privacy_and_security)，有视频采集需求时优先在内网部署受信任的 HTTPS。

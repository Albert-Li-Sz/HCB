# Ubuntu 竞赛系统

现场技术组为一台空机安装 Ubuntu 24.04.5 amd64，核对黑底候赛、Firefox 收藏栏和两条选手命令，再把配置用于同一考点。管理电脑单独运行 Desktop，选手机只需要 Agent 和比赛网页。

**定制 ISO 仅在本地保存，发行包不含镜像。** 向赛事技术组取得配套镜像和 SHA-256 文件。只有原版 ICPC 2026 安装盘时，先按[V0.9.0 制盘指南](https://github.com/Albert-Li-Sz/HCB/blob/v0.9.0/docs/contest-image.md) 准备安装脚本和机房包。已有 Windows 或 Linux 机房可直接[安装 Agent](agent.md)。

大型场馆如需 PXE、多播和装机后自动分配地址，请从[装机网络](deploy.md)、[批次和地址规划](deploy-batch.md)、[首次启动和配机](deploy-handoff.md)依次操作。以下是可写 U 盘流程。

## 装机前

1. 在 Hydro 选「线下 · Web + Agent」，开通机位、命令行提交和所需的打印服务。用 Desktop [发布本站座位表](seats.md#机房管理)，设置候赛和放行方式。
2. 在存放镜像的目录校验配套文件。例如技术组提供 `hcb-local.iso` 和 `hcb-local.iso.sha256` 时，在 Linux 运行 `sha256sum -c hcb-local.iso.sha256`，确认输出 `OK`。
3. 完整解压镜像到可写 FAT32 U 盘根目录。检查 `.disk`、`EFI`、`casper`、`autoinstall` 和 `hcb` 都在根目录。缺少 `hcb` 时先核对镜像来源。
4. 在 Desktop 本考点「配机和放行」点「下载本场 Agent」。选择 Ubuntu x64，将机房包解压，把其中的 `submit-server.json` 复制到 U 盘 `hcb/` 下替换模板。

![先核对考点，再取 Ubuntu x64 包，避免把其他考点的比赛配置写入 U 盘。](../../images/manual/guide-station-package.png)

下面的示例在隔离的场馆内网使用 HTTP，传输内容为明文。公网和强制候赛请用证书受信任的 HTTPS。用本站实际数据替换这三个字段。

```json
{
  "server": "http://10.20.0.3/d/system",
  "tid": "68ea00000000000000000000",
  "siteId": "east",
  "room": true
}
```

| 核对项 | 应当填写的内容 |
| --- | --- |
| `server` | Hydro 服务地址，保留 `/d/system` 等域路径。同场同考点只更换服务器时只改这一项。 |
| `tid` | 比赛 URL 中的 24 位小写十六进制编号。24 个零会让安装在分区前停止。 |
| `siteId` | 考点标识，例如 `east`。两个考点都可能有 `A1`，不要填成教室名或座位号。 |

保持 `room` 为 `true`。配置文件只放公开信息，不复制选手密码、管理密钥或已配机的用户目录。在 Linux 制作机上把 `USB` 换为实际挂载点，重新检查介质。

```bash
USB=/media/operator/ICPC
python3 "$USB/hcb/install-contest-agent.py" --package "$USB/hcb" --check --user contestant
```

无报错表示文件和格式通过本地检查。再从同网段浏览器打开 `<server>/contest/<tid>`，核对赛事名称和考点，安全弹出 U 盘。

## 先试装一台

> [!WARNING]
> **Automated Install 会重新分区并清空目标磁盘。** 使用获准重装且已备份的空机，断开其他磁盘。运维账号和恢复手段须事先安排，镜像没有通用管理员密码。

用 UEFI 从 U 盘启动。在 GRUB 菜单按方向键，选择第三项 **Automated Install**。默认的 Try or Install Ubuntu 进入常规安装。若已进常规安装，请重启并重新选项。

![GRUB 中第一项进入普通安装，已核准整盘重装的样机选择第三项 Automated Install。](../../images/manual/guide-station-grub.png)

安装完成后按提示移除介质并重启。应自动登录普通账号 `contestant`，打开黑底配机页。若只看到桌面，先在终端运行 `hcb-agent doctor`，核对浏览器、Agent 路径和考点，再由技术组检查 `/opt/hcb/start-room`。改动 U 盘不会更新已装好的电脑。

## 配机与放行

1. 在 Desktop 为本考点开放配机。现场人员将机位屏幕下方的本机编号与 Desktop 的设备、主机名和来源地址对照，核实无误再批准。
2. 按桌签填 `A1` 并按回车。尚待批准的机器可以先暂存，批准后自动尝试绑定。装机邀请带来的预填座号仍要人工确认。
3. 在黑底候赛页检查学校、队名、座号和两个时间。配机期内填错可点「更正座位」。若已经结束配机或需要换机，按[故障换机](agent.md#现场故障换机)处理。
4. 结束配机，再按预定时间或手动放行。自动登录使用与本机来源地址关联的一次性入场凭据。获准手动登录的机器使用本站分配的队伍账号。

![黑底候赛屏显示已绑定的队伍和座位，开放桌面时间可以早于正式开赛。](../../images/manual/guide-station-wait.png)

这张 U 盘使用普通全屏，现场没有修改 IP 的按钮。需要隔离比赛前的桌面时，请先部署并验证[受管候赛会话](agent-lab-platforms.md)。

## 检查入口和命令

在 Firefox 打开 `about:policies` 检查策略，再点收藏栏的「HCB 比赛入口」。页面应进入同一场比赛。若希望输入 `https://hcb` 直达比赛，让场内 DNS 解析该名称，配置受信任且匹配名称的证书，仅将站点根路径 `/` 重定向到比赛，保留其他接口。

在演练赛放行后，确认网页和 `submit info` 显示同一队伍。以下例子使用已有的 `A.cpp`，后两条会真实提交和申请打印。运行前先核对题号、语言和打印室。

```bash
type -a hcb-agent submit printfile
submit info
submit A.cpp
printfile A.cpp
```

- 查看评测记录，保留打印回执。若终端断线，用 `printfile status <完整回执号>` 查原单，再请[打印室核对出纸](printing.md)。
- 核对样机的编译器、IDE 和 Firefox ESR 与原盘版本一致。重启后确认仍能识别本站机位。
- 另取备用机演练一次换机，确认原设备失效、备用机登录正确。通过以上检查再扩大批次。

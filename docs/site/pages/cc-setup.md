# CC 部署与演练

先定参赛方式，再在备用机上走通安装、授权、自测、递交和回退。分发前保留本场指定版本的安装包，赛中换机还要用它。

- 普通周赛可以只开 Hydro 网页。场馆选手需要终端交题和打印时，用[网页加 Agent](agent.md)。开发版的 [PXE 批量装机](deploy.md)用于准备场馆机位。
- 受监考的网赛使用网络 CC。现场也可以选现场 CC。RC8 的两种 CC 都在选手端页面操作，无需在这台机上再装 Agent。工作人员用 [Desktop](desktop.md) 管理比赛。
- 向选手分发[一页速查](cc.md)，给值班人员留下[现场处置表](cc-incident.md)。下面的操作图来自开发版测试，实际部署时请按主办方选择的发行版核对。

## 准备服务器

同场演练先配套安装。**先升级插件，再部署 CC。** 旧插件可能缺少赛中自测接口。F9 自测和正式评测都需要 Hydro 评测机。

| 发行版 | Hydro 上的 HCB Plugin | 选手与工作人员 | 使用场景 |
| --- | --- | --- | --- |
| [V0.9.0-rc.8 预览版](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.9.0-rc.8) | 2.8.0-rc.8 | CC 0.9.0-rc.8 构建 22，Desktop 同版构建 29 | 独立测试站试办网络赛、按考点混合参赛 |
| [V0.8.1 稳定版](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.8.1) | 2.7.1 | CC 和 Desktop 0.8.1 | 全场统一入口，首队正式确认入场后锁定参赛方式 |

试办 RC8 时按[试装预览版](install.md#试装预览版)安装，核对插件版本和账号注册设置。只办稳定版时按[稳定版部署说明](operations.md#安装稳定版)准备原生 Hydro。安装和升级会重启 Hydro，先备份数据库，记录原版本并安排维护时间。

以下是 **V0.8.1 首次安装**命令。用 Hydro 运行账号在源码树和插件目录外执行。已有插件时改用[版本升级](install.md#版本升级)，把 `install` 换成 `upgrade` 并保留备份路径。

```bash
curl -fsSL https://raw.githubusercontent.com/Albert-Li-Sz/HCB/v0.8.1/install.sh -o hcb.sh &&
  bash hcb.sh install --version v0.8.1 &&
  bash hcb.sh status
```

只看实时画面可按网络情况直连或中转。需要试录、完整回放或过题 Reaction 时，部署同版 [Relay](relay.md)，完成节点配对、指定比赛和试录。以稳定版为例，用 Docker Compose 环境运行 `bash install-relay.sh --image ghcr.io/albert-li-sz/hcb-relay:v0.8.1`。这一选项传给 Relay 安装器。

### 竞赛场景与考点

稳定版在「比赛配置与工作台」的「选手参赛方式」选「HCB CC 选手端」。RC8 纯线上选「网络赛」，混合赛选「线上线下并行赛」。打开「考点与分区」，逐个考点确定参赛方式。每个考点的所有分区共用同一种入口。

1. 使用**网络 CC** 时，先核对线上报名资格、容量和管理员，无需排实体座位。在「全场 CC 默认设置」配置公开自测题的数字编号和录像保留说明。需要单独安排时，展开「本考点 CC 设置」覆盖，留空沿用全场。通知中的日期供选手知晓，实际清理由管理员按时执行。
2. 需要**录像**时，先在全场启用获准使用的采集和录像，再选「本考点录像范围」。例如线上只实时监看就选「不录像」，场馆只保留过题反应就选「仅通过片段」。开赛前分别试一次通过和未通过的提交，核对[保存与回放](recording.md)。

![网络考点中指定独立的赛前自测题，写明保留安排，按考点核对录像范围。](../../images/manual/guide-player-remote.png)

3. 使用**现场 CC** 时，核对考点性质为「线下」、参赛方式为「现场 CC」，设置机房或分区及名额。保存后在「管理本考点机位」排座，按[机房指引](seats.md)核对登录方式和备用机。需要打印的考点要同时开放全场服务、允许本考点打印，并[分配打印设备](printing.md)。
4. **分配队伍前**，按[RC8 报名指引](rc8.md)核对截止时间、临时邀请和名额。在网页「报名与分区」或 Desktop「报名分配」把测试队安排到分区。需要手机辅助监考时，勾选相应分区的「后置机位」。通知中写清配对要求。

![现场 CC 选择参赛方式与打印权限，按分区启用后置机位，保存后管理座位。](../../images/manual/guide-player-venue.png)

## 选对安装包

先确认是 `HCB-CC` 开头的选手端。Windows 在「设置 → 系统 → 系统信息」查系统类型，Mac 在「关于本机」查看芯片，Linux 运行 `uname -m`。x64 对应 `x86_64`，ARM64 对应 `aarch64`。只从本场指定的一列取包。

| 电脑 | RC8 预览版 | V0.8.1 稳定版 |
| --- | --- | --- |
| Windows x64 | [Setup.exe](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0-rc.8/HCB-CC-0.9.0-rc.8-windows-x86_64-Setup.exe) | [Setup.exe](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-windows-x86_64-Setup.exe) |
| Windows ARM64 | [Setup.exe](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0-rc.8/HCB-CC-0.9.0-rc.8-windows-aarch64-Setup.exe) | [Setup.exe](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-windows-aarch64-Setup.exe) |
| Mac 苹果芯片 | [DMG](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0-rc.8/HCB-CC-0.9.0-rc.8-macos-aarch64.dmg) | [DMG](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-macos-aarch64.dmg) |
| Mac Intel | [DMG](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0-rc.8/HCB-CC-0.9.0-rc.8-macos-x86_64.dmg) | [DMG](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-macos-x86_64.dmg) |
| Linux x86_64 | [DEB](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0-rc.8/HCB-CC-0.9.0-rc.8-linux-x86_64.deb) · [RPM](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0-rc.8/HCB-CC-0.9.0-rc.8-linux-x86_64.rpm) · [AppImage](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0-rc.8/HCB-CC-0.9.0-rc.8-linux-x86_64.AppImage) · [tar.gz](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0-rc.8/HCB-CC-0.9.0-rc.8-linux-x86_64.tar.gz) | [DEB](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-linux-x86_64.deb) · [RPM](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-linux-x86_64.rpm) · [AppImage](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-linux-x86_64.AppImage) · [tar.gz](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-linux-x86_64.tar.gz) |
| Linux ARM64 | [DEB](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0-rc.8/HCB-CC-0.9.0-rc.8-linux-aarch64.deb) · [RPM](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0-rc.8/HCB-CC-0.9.0-rc.8-linux-aarch64.rpm) · [AppImage](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0-rc.8/HCB-CC-0.9.0-rc.8-linux-aarch64.AppImage) · [tar.gz](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0-rc.8/HCB-CC-0.9.0-rc.8-linux-aarch64.tar.gz) | [DEB](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-linux-aarch64.deb) · [RPM](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-linux-aarch64.rpm) · [AppImage](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-linux-aarch64.AppImage) · [tar.gz](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-linux-aarch64.tar.gz) |

- **Windows** 运行 Setup.exe 选择目录。旧 CC 曾带命令行工具时，用新版安装程序更新原目录，清理旧包随附的命令。便携包解压到新目录。
- **macOS** 打开 DMG，将应用拖到「应用程序」。CC 提供两个 Mac 架构的版本。
- **Linux** 优先选择系统包管理器支持的 DEB 或 RPM。AppImage 和 tar.gz 仍需要 GTK 4.14、WebKitGTK 6.0 以及 glibc 2.39 或以上的图形环境。

更新清单有独立签名。macOS 发行包使用本地签名，未经 Apple 公证。Windows 包未附 Authenticode 发行签名。遇到系统拦截或机房要求厂商签名时，暂停这批分发，交管理员核验。

### Ubuntu 机房

优先用 DEB。部分 Ubuntu 24.04 机房里，WebKit 启动时出现 `bwrap: setting up uid map: Permission denied`。先检查 CC 是否通过 DEB 安装，随包的 AppArmor 配置是否匹配实际安装路径。保留系统的命名空间限制和 WebKit 沙箱。参阅 [Ubuntu 24.04 说明](https://documentation.ubuntu.com/release-notes/24.04/)。

受限机房确需便携版时，由管理员先核验同架构 tar.gz 的校验值，再按以下顺序部署。

1. 在全新、专用的 `/opt/hcb-cc` 中放入压缩包内 `HCB CC` 文件夹的内容。AppImage 可另放为 `/opt/hcb-cc/HCB-CC.AppImage`。
2. 确认目录和文件都归 root 所有，选手没有写权限。按机房政策把随包的 `hcb-cc-portable.apparmor` 安装至 `/etc/apparmor.d/hcb-cc-portable` 并加载。
3. 切回选手账号从该目录启动，检查授权页、题面和采集预览。应用内更新 DEB 或 RPM 还需 [Linux 桌面系统授权](linux.md#更新时的系统授权)。

## 批量铺机与回退

在同一发行页保存安装包、同架构的 `-install-lab.sh` 或 `-install-lab.ps1` 和 `-SHA256SUMS.txt`。从可信发行记录核验脚本与安装包，保存上一次演练通过的文件和对应校验值。新版本配新脚本，别混用。检查未通过就停止该批安装。

![一台备用机按留包、校验、试交、退回、恢复、分发六步演练。](../../images/manual/guide-player-rollout.png)

示例用 RC8。将脚本改名为 `install-lab.ps1` 或 `install-lab.sh`，保留安装包原名。退出 CC 后执行。把示例域名、比赛编号和路径换成实际值，按提示粘贴对应安装包的 64 位十六进制 SHA-256。

在 **Windows x64** 上，用选手登录账号运行 PowerShell，可自选安装目录。

```powershell
$Package = '.\HCB-CC-0.9.0-rc.8-windows-x86_64-Setup.exe'
$Sha256 = Read-Host '安装包的 SHA-256'
$Contest = 'https://oj.example.org/d/school/contest/0123456789abcdef01234567'
.\install-lab.ps1 -Mode Check -Package $Package -Sha256 $Sha256 -Contest $Contest
if ($?) {
    .\install-lab.ps1 -Mode Install -Package $Package -Sha256 $Sha256 -InstallDir 'D:\HCB CC' -Contest $Contest
}
```

在 **Linux x86_64** 上，先装齐依赖，在选手无写权限的管理员目录放置脚本和 DEB 或 RPM。安装及回退会在私有临时目录核验副本，结束后清理。AppImage 和 tar.gz 不交给此脚本。

```bash
package=HCB-CC-0.9.0-rc.8-linux-x86_64.deb
read -r -p '安装包的 SHA-256（小写） ' sha256
bash install-lab.sh --check "$package" "$sha256" &&
  sudo bash install-lab.sh --install "$package" "$sha256"
```

在**使用苹果芯片的 Mac** 上，用选手账号执行脚本。脚本检查 DMG 内应用的签名和标识，装到 `~/Applications/HCB CC.app`。有旧版时记录脚本输出的旧应用位置。

```bash
package=HCB-CC-0.9.0-rc.8-macos-aarch64.dmg
contest=https://oj.example.org/d/school/contest/0123456789abcdef01234567
read -r -p '安装包的 SHA-256（小写） ' sha256
bash install-lab.sh --check "$package" "$sha256" "$contest" &&
  bash install-lab.sh --install "$package" "$sha256" "$contest"
```

需要**预填比赛链接**时，把地址传给脚本。脚本会写入当前用户的预填文件。Windows 路径为 `%LOCALAPPDATA%\HCB CC\contest.txt`，macOS 和 Linux 为 `~/.config/hcb-cc/contest.txt`。Linux 用管理员装包后，请在每个选手账号下单独分发单行链接。也可使用优先级更高的环境变量 `HCB_CC_CONTEST`。只填写完整比赛链接，去掉查询参数和片段，切勿放入账号、口令或授权码。入场仍由本人确认。

默认使用 HTTPS。隔离内网可以明确填写 `http://10.20.0.3/d/school/contest/0123456789abcdef01234567` 这样的地址，登录信息和代码会明文传输。监考采集请使用 HTTPS，在目标机上演练实际设备与授权。

需要**回退**时，先关闭 CC，改用上次通过演练的旧包、旧脚本和旧包校验值，重新检查。Windows 把 `-Mode Install` 改为 `-Mode Rollback`，Linux 和 macOS 把 `--install` 改为 `--rollback`。回退不会绕过入场核验。不要在比赛期间批量升降级。

## 入场前检查更新

CC 会在启动、连接和确认入场时核验版本。检查的是本机已安装通道，切换下载通道不会改变本场要求。CC 与 Desktop 使用不同清单。

![版本与更新中核对当前版本和构建编号、下载通道，再检查更新。](../../images/manual/guide-player-updates.png)

| 时机或提示 | 应对办法 |
| --- | --- |
| 赛中重启或换机 | 先填完整比赛链接。插件分别记录稳定和预览通道的开赛版本。有记录时须与本通道开赛版本完全一致，保留该版安装包给备用机 |
| 没有开赛记录，或插件尚不支持 | 使用本通道的最新版。提示升级时，在「版本与更新」安装，或由管理员分发安装包。切回稳定版前先确认本场功能兼容 |
| 无法访问官方更新源 | 填好比赛链接重试。配套插件可提供近期已验证的官方清单，CC 再核对签名、时间和平台。比赛服务器不代发安装包 |
| 两处都无法核验 | 检查比赛地址、机房和服务器时钟、插件版本及更新源连通性。可做本机检查，入场要等核验恢复。已入场选手可继续答题 |

## 开赛前逐项核对

[发参赛通知](first-contest.md#发参赛通知)时写明完整链接、版本、时区、入场时间和离线求助方式。有监考时附上设备、用途、公开范围与清理安排。正式赛前用独立测试赛，至少两队，每个分区各试一队。

![赛前检查环境可先核对本机工具，连接比赛后再测网络和线上服务。](../../images/manual/guide-player-hardware.png)

| 由谁演练 | 操作和通过标准 |
| --- | --- |
| 赛务与机房 | 用现场出口和备用机登录，核对身份与座位。Desktop「机位监控」按版本和构建号查混装，能收到「紧急求助」并回复 |
| 管理员与测试队 | 管理员指定本域公开、非引用、未列入正赛的普通编程题。测试队连接后在「赛前自测」检查环境，提交两数求和程序。输入 `2 3` 和 `-4 8` 应分别得到 5 和 4 |
| 两支队伍 | 分别开 Hydro 题面和 PDF，填样例或按 Alt+P 手填输入，F9 后正式次数不变。修改标准输出验证差异，F10 后只增加一条记录，互相看不到对方代码 |
| 裁判 | 模拟断线后按原回执查收。演练换机，核对新机能继续、旧机权限已撤销。按[断线与换机指南](rc3.md)记录处置结果 |
| 打印员 | 先用「发送测试小票到工作台」确认通信。小票不出纸，再用专用设备试打正式申请，核对队伍、机房和配送 |
| 监考员 | 用获授权的素材，逐路核对屏幕、摄像头、音频和手机后置画面。演练新增采集时的同意、暂缓和拒绝离场。录制场次再查尾段回执、回放起止时间及缺口 |

演练失败先查[现场处置表](cc-incident.md)。恢复后重跑受影响的一项，保留可用安装包、备用机和对应处置记录。

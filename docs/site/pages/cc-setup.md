# CC 部署与演练

RC7 的网络赛默认全员使用 CC，混合赛按考点部署。现场 CC 和网络 CC 均无命令行交题或打印。需要终端时请在机房部署 [Web + Agent](agent.md)。选手用客户端页面读题、编程、自测、递交、答疑和打印，赛务用 Desktop 核对本场与授权监看。选手可阅读[一页速查](cc.md)，裁判和技术组请保留[现场处置表](cc-incident.md)。

使用稳定版时，从 [V0.8.1 稳定版](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.8.1) 下载对应架构的 CC 和机房安装脚本，先更新[配套插件](operations.md#安装稳定版)，再部署选手端。

试办 [V0.9.0-rc.7](rc7.md) 时，请按[预览版安装步骤](install.md#试装预览版)配套更新插件和客户端。使用较早预览版的电脑请先升级 CC，再按[断线与换机演练](rc3.md)核对入场、交题和共享。请勿在比赛期间批量换版。

## 准备服务器

以下版本和命令适用于 V0.8.1 稳定版。未部署 Relay 时不录像。

| 位置 | 配套版本 | 用途 |
| --- | --- | --- |
| Hydro 服务器 | HCB Plugin 2.7.1 | 开启 CC 场次、身份核对、题面、提交和回执 |
| 选手电脑 | HCB CC 0.8.1 | 使用本场 Hydro 竞赛页，CC 场次无需 Agent |
| 工作人员电脑 | HCB Desktop 0.8.1 | 打印、机位监控、录像核查和导播 |
| 录像服务器 | HCB Relay v0.8.1 | 只看实时画面可省略。试录、留档、提交片段和 Reaction 素材均需要 |

**升级时先更新 HCB Plugin，再更新 CC。** F9 通过 Hydro 评测机运行代码。旧插件缺少赛中自测接口，断网时也无法自测。

按[安装插件](install.md)准备原生 Hydro。推荐使用 HTTPS。安装脚本会重启 Hydro，请在赛前预留维护时间。

```bash
curl -fsSL https://raw.githubusercontent.com/Albert-Li-Sz/HCB/v0.8.1/install.sh -o hcb.sh
bash hcb.sh install --version v0.8.1
```

已安装插件的站点把 `install` 换成 `upgrade`，保留备份和当前版本号。需要录像时，按[部署 Relay](relay.md)准备 Docker Compose，给安装命令增加 `--image ghcr.io/albert-li-sz/hcb-relay:v0.8.1`。先完成配对和试录，再让选手入场。

## 选对安装包

新版 CC 和配套批量安装脚本支持明确填写 `http://`，例如 `http://192.168.1.5:8888/d/school/contest/0123456789abcdef01234567`。仅在可信内网使用。登录、授权和代码会明文传输，打开监考采集时请使用 HTTPS。

从预览版切回稳定版时，请在赛前确认本场功能兼容并核对版本号。预览版和稳定版各自检查更新。已入场的选手可以继续答题。升级后请在测试赛验证切题、自测和采集确认。

最新版本由新版 CC 自行核验。比赛服务器只核对客户端使用的通信协议和信息格式，不设置最低发行版本。服务器只向客户端提供已验证的版本清单，安装包由选手自行下载或管理员分发。

在 [V0.8.1 发行页](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.8.1)核对文件名。选手使用 HCB-CC 开头的文件，工作人员使用 HCB-Desktop。Windows 在「设置 → 系统 → 系统信息」查看系统类型，Mac 在「关于本机」查看芯片，Linux 运行 `uname -m`。

| 电脑 | 选手端安装包 |
| --- | --- |
| Windows x64 | [Setup.exe](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-windows-x86_64-Setup.exe) |
| Windows ARM64 | [Setup.exe](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-windows-aarch64-Setup.exe) |
| Mac 苹果芯片 | [DMG](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-macos-aarch64.dmg) |
| Mac Intel | [DMG](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-macos-x86_64.dmg) |
| Linux x86_64 | [DEB](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-linux-x86_64.deb) · [RPM](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-linux-x86_64.rpm) · [AppImage](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-linux-x86_64.AppImage) · [tar.gz](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-linux-x86_64.tar.gz) |
| Linux ARM64 | [DEB](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-linux-aarch64.deb) · [RPM](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-linux-aarch64.rpm) · [AppImage](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-linux-aarch64.AppImage) · [tar.gz](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-CC-0.8.1-linux-aarch64.tar.gz) |

Windows 运行安装程序并选择目录。Mac 打开 DMG，将应用拖到「应用程序」。Linux 优先用系统包管理器打开 DEB 或 RPM。便携格式仍需 GTK 4.14、WebKitGTK 6.0 和 glibc 2.39 以上的图形环境。使用 Hydro 自测无需在选手电脑上安装编译器。

更新清单签名用于验证版本和下载文件。macOS 包采用本地签名，未通过 Apple 公证。Windows 包未附带 Authenticode 发行签名。若机房要求厂商签名或系统拦截安装，请暂停分发，交由管理员核对。

### Ubuntu 机房

推荐安装 DEB。Ubuntu 24.04 默认限制创建用户命名空间，部分机房中 WebKit 会提示 `bwrap: setting up uid map: Permission denied`。DEB 随包提供仅匹配 CC 安装路径的 AppArmor 配置，便于 WebKit 启动自己的沙箱。[Ubuntu 说明](https://documentation.ubuntu.com/release-notes/24.04/)

受限机房选择便携包时，请由管理员核对压缩包校验值。在专用、全新的 `/opt/hcb-cc` 目录放入同架构 tar.gz 内的 `HCB CC` 文件夹内容，确保目录和文件都归 root 所有，选手无权写入。AppImage 可另外放为 `/opt/hcb-cc/HCB-CC.AppImage`。按机房政策将随包的 `hcb-cc-portable.apparmor` 安装至 `/etc/apparmor.d/hcb-cc-portable` 后加载。使用选手账号从该目录启动，核对界面和采集授权。不要关闭系统限制或 WebKit 沙箱。

## 批量铺机与回退

从 Linux 旧版升级到 V0.8.1 时，重新下载本版的安装脚本和包。请勿复用旧版机房脚本。安装和回退都会在受保护的目录中核验副本，结束后自动清理。后续在线安装 DEB、RPM 时需要[系统授权](linux.md#更新时的系统授权)。

1. 保存所选安装包、同架构的 install-lab 脚本和 SHA256SUMS.txt。通过可信的发行记录核对校验值，将脚本改名为下例中的短文件名。替换命令里的包路径、校验值和比赛地址。
2. 先在一台隔离电脑检查，再做安装、登录、自测、提交和退回演练。检查失败时不要继续。保留演练通过的安装包，按机房分批安装。
3. 安装脚本支持 Windows 安装程序、Mac DMG、Linux DEB 和 RPM。安装时退出 CC，Linux 系统包需要管理员权限。环境变量 `HCB_CC_CONTEST` 可预填完整比赛链接，禁止写入账号、口令或凭证。

```powershell
.\install-lab.ps1 -Mode Check -Package $Package -Sha256 $Sha256
.\install-lab.ps1 -Mode Install -Package $Package -Sha256 $Sha256 -InstallDir 'D:\HCB CC' -Contest $Contest
```

**Linux**　由管理员在受控目录中核验包和脚本，再安装系统包。

```bash
bash install-lab.sh --check "$package" "$sha256" &&
  sudo bash install-lab.sh --install "$package" "$sha256"
```

**macOS**　在选手自己的账号中执行。

```bash
bash install-lab.sh --check "$package" "$sha256" &&
  bash install-lab.sh --install "$package" "$sha256" "$contest"
```

退回时使用上一次演练通过的安装包和对应校验值，将 Install 换成 Rollback，或将 --install 换成 --rollback。退回到带入场核验的版本时，仍要通过版本核验。比赛中不要切换版本。

## 入场前检查更新

**赛中按开赛版本核验。** 插件在开赛前分别记录稳定和预览通道的已验证版本。赛中有记录时，填入完整比赛链接后按该通道的开赛版本核验，重启和换机也须完全一致。请提前给备用机留好对应安装包。没有开赛记录或使用旧插件时，按下方最新版流程核验。

CC 在启动、连接比赛和确认入场时核验版本。没有开赛记录时，稳定版和预览版分别按各自的最新版核验。切换下载通道不会改变已安装版本。已入场的选手可以继续答题。

1. 先看连接页的核验提示。连不上官方更新源时，填写完整比赛链接重试。配套的 HCB 插件会返回近期验证过的官方清单，CC 会再次检查签名。
2. 如果提示有新版，返回「版本与更新」安装，或让管理员统一分发最新版。清单可用时仍可能无法下载安装包，建议提前备好对应系统和架构的包。
3. 如果提示无法核验，检查比赛链接、机房与服务器时间、插件版本，以及服务器是否能访问官方更新源。两边都无法确认时会阻止入场，仍可检查本机环境。

## 开赛前逐项核对

每个考点统一一种参赛方式。在「考点与分区」填写 CC 全场默认的公开自测题号和录像保留期限说明，各考点可单独覆盖，留空沿用默认值。题目不得列入正赛。保留期限用于告知选手，到期清理由管理员安排。

- RC7 纯线上选「网络赛」。混合赛选「线上线下并行赛」，在「考点与分区」核对线上资格与报名分配。正式入场前让每种分区各试一队。V0.8.1 在「选手参赛方式」选 HCB CC，首队确认入场后参赛方式锁定。
- 赛前通知写明比赛链接、配套 CC 版本、时区和入场时间。线下另行告知断网时的求助方式，如举手或拨打值班电话。需采集时提前列出共享设备、用途、录像与保留安排。可参考[参赛通知模板](first-contest.md#发参赛通知)。
- 至少用两支测试队核对彼此的代码不可见，试交一次，再模拟断网核对回执。核对 Hydro 原生题面和 PDF，分别验证 Hydro 自测与正式提交。
- 在 Desktop 机位监控中按版本和构建编号查找混装，测试「紧急求助」及回复。使用专用设备验证打印、机位接替和本场设备权限。
- 在支持自测的题目中，点「填充到自测」或按 Alt+P 手填一组输入。按 F9，确认 Hydro 自测完成、正式提交数保持不变。修改标准输出，核对第一处差异。按 F10 正式递交，再核对本场记录。
- 演练赛时开启采集或公开直播。分别检查选手确认开启和拒绝离场两种路径，确认新要求在选手同意后才生效。
- 用明确授权的测试素材演练监看和录像。入场前启用并保存本场采集配置，逐队核对屏幕及获准使用的摄像头。要求使用后置时，逐队核对配对后的画面。需要录制时先接 Relay，结束后检查尾段回执，核对已授权来源的起止时间、声音和缺口。

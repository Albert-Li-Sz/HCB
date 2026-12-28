# 安装 HCB Desktop

工作人员在自己的电脑上安装 Desktop。打印室、裁判室和导播机可以使用同一账号登录，也可以各用只授予所需岗位的 Hydro 账号。

复制比赛、岗位工作台和一键检查见[办赛工作台](operations.md)。

右上角出现红点时，移入查看服务提醒。点击红点可重新连接或进入打印机管理，按 Esc 收起。

## 选择安装包

下表列出 [V0.8.1 稳定版](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.8.1)。请先在服务器装好[配套插件](install.md)。

工作人员请选择文件名以 `HCB-Desktop-` 开头的安装包。选手端按[办赛场景](first-contest.md#选择办赛场景)准备。现场 CC 和网络 CC 选手按[部署指南](cc-setup.md)安装 HCB CC。试办 [RC8 多考点比赛](rc8.md)请使用同版预览包。

| 电脑 | 安装方式 |
| --- | --- |
| Windows x64 | [Setup.exe](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-Desktop-0.8.1-windows-x86_64-Setup.exe) · [便携 ZIP](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-Desktop-0.8.1-windows-x86_64.zip) |
| Apple 芯片 Mac，macOS 14 及以上 | [DMG 安装包](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-Desktop-0.8.1-macos-aarch64.dmg) |
| Linux 图形桌面，x86_64 或 ARM64 | [选择 DEB、RPM、AppImage 或 tar.gz](linux.md) · 测试版 |

**Windows**　打开 Setup，在向导中选择安装目录。默认使用 `%LOCALAPPDATA%\Programs\HCB Desktop`，升级时沿用原位置。使用便携 ZIP 时请完整解压，保留同目录的打印服务和渲染器。

**macOS**　打开 DMG，把 HCB Desktop 拖入「应用程序」，推出磁盘映像后从应用程序启动。发行页的 macOS `.tar.gz` 供应用内更新使用。

## 连接 Hydro

1. 打开 **连接比赛**，输入站点地址和域 ID。例如域为 `school`，可以直接粘贴 `https://oj.example.org/d/school`。
2. 选择 **在浏览器中授权**。在系统浏览器登录 Hydro，核对站点、域和当前账号。
3. 输入这台电脑显示的八位授权码，三分钟内点击 **确认授权这台电脑**。只确认自己发起的连接。
4. 回到 Desktop，选择比赛，在 **服务管理 → Hydro 连接** 核对账号和比赛。看不到比赛时先检查[岗位授权](seats.md)。

确认或撤销设备授权时若出现 `CsrfTokenError`，请先让站点管理员[核对插件版本](install.md#版本升级)（V0.8.1 对应 2.7.1）。关闭旧授权页，从 Desktop 重新打开授权页。授权码已过期时，取消本次连接后重新获取。

推荐使用 HTTPS。Desktop 也支持显式输入 `http://`，授权凭证和比赛信息会明文传输，仅在可信内网使用。反向代理需要透传 `X-HCB-Desktop`、`X-Resolver-Control` 以及 WebSocket 升级请求。现场 IP 自动登录账号和代登状态不能确认桌面授权。

![已连接比赛的 HCB Desktop 主界面](../../images/hcb-desktop.png)

## 检查工作站

- **不连接站点试用**　启动后选「进入演练」，用虚拟打印机试打。演练不会真实出纸。
- **准备正式使用**　选定比赛，核对本机岗位。打印室先配置[打印与气球](printing.md)，再到「文档打印」或「气球小票」点「开始接单」。投屏电脑继续[连接大屏](screens.md)。
- **交接班**　授权最长八小时。登录自然过期时，已接入的打印机和小票机可继续值守。主动断开会停止本机服务。交班前先暂停接单、核对任务，再退出浏览器里的账号。

## 版本与更新

在 **设置 → 版本与更新** 选择稳定版或预览版。默认自动检查稳定版，发现新版本后由你决定下载和安装。升级前请停止投屏和渲染，处理仍在打印或等待回报的任务。

## 比赛配置与录像设置

使用稳定版时，请先将服务器上的 [HCB Plugin 升到 2.7.1](install.md#版本升级)，再从稳定通道更新 Desktop。[Linux 系统包首次升级](linux.md#更新时的系统授权)建议由管理员手动安装。

1. 用本场比赛管理员或域 root 账号登录并核对比赛名称。仅有「现场控制」岗位的账号无法修改功能开关。
2. 在 **赛事管理 → 比赛配置** 核对参赛方式、赛制、主榜奖项、打印和气球配送。[RC8 的五种场景](rc8.md)为 XCPC 现场赛、网络赛、线上线下并行赛、日常训练赛和普通周赛。混合赛先到「考点与分区」核对报名分配，再按考点[排座配机](seats.md#机房管理)。
3. 未部署 Relay 时不录像。需要录像时，到 **视频监考 → 采集与录像** 选择 Relay，先[估算容量并试录](recording.md)，再检查回放。监考岗位可按授权观看，无法修改采集或录像设置。

RC8 的 IOI 按题取最高分，旧的严格 IOI 比赛按子任务取最高分。在「成绩与导出」查看排名并导出 CSV，重判后刷新。得分制不使用 ACM 罚时、气球或滚榜。

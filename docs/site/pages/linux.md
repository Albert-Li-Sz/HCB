# Linux 图形工作站

给裁判室、导播台或打印室装 HCB Desktop 时，先看处理器和发行版。使用普通用户登录图形桌面，安装系统包时再申请管理员授权。

选手机走[机房 Agent](agent.md)、[竞赛系统镜像](contest-image.md)或[选手端 CC](cc-setup.md)。如果要从网络一次安装多台选手机，另看开发版的[批量装机与引导](deploy.md)。

## 确认架构

以下链接对应 [V0.8.1 稳定版](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.8.1)的 Linux 测试包。试办 [RC8](rc8.md) 时，改用该版发行页的安装包和同版校验文件。一个目录只放一个版本、一个架构的文件。

```bash
uname -m
```

输出 `x86_64` 选中间一列，`aarch64` 选右列。ARM64 的安装包名写 `aarch64`，校验文件名写 `arm64`。其他架构请换一台受支持的工作站。

![先查 CPU，再选安装格式，下载同版校验文件，核验后用普通账号打开桌面。](../../images/manual/guide-desk-linux-package.png)

| 工作站 | x86_64 | aarch64 |
| --- | --- | --- |
| Ubuntu 24.04、Debian 13 | [DEB](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-Desktop-0.8.1-linux-x86_64.deb) | [DEB](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-Desktop-0.8.1-linux-aarch64.deb) |
| Fedora 43 | [RPM](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-Desktop-0.8.1-linux-x86_64.rpm) | [RPM](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-Desktop-0.8.1-linux-aarch64.rpm) |
| 临时工作站，分发一个文件 | [AppImage](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-Desktop-0.8.1-linux-x86_64.AppImage) | [AppImage](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-Desktop-0.8.1-linux-aarch64.AppImage) |
| 无 FUSE 或需保留完整目录 | [tar.gz](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-Desktop-0.8.1-linux-x86_64.tar.gz) | [tar.gz](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-Desktop-0.8.1-linux-aarch64.tar.gz) |
| 同版校验文件 | [SHA256SUMS](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/SHA256SUMS-linux-x86_64.txt) | [SHA256SUMS](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/SHA256SUMS-linux-arm64.txt) |

在刚才的下载目录执行。`--ignore-missing` 会跳过清单上没有下载的其他格式。**只在实际下载的安装包显示 `OK` 后继续**。如结果为空或校验失败，重新核对版本、文件名和架构，重新下载再检查。

```bash
sha256sum --ignore-missing -c SHA256SUMS-linux-*.txt
```

## Ubuntu 和 Debian

下面四种安装方式只选一种。Ubuntu 或 Debian 使用 APT 连同依赖一起安装，完成后从应用菜单启动 HCB Desktop。

```bash
sudo apt install ./HCB-Desktop-0.8.1-linux-"$(uname -m)".deb
```

## Fedora

使用 DNF 安装 RPM。打印、视频解码和中文显示依赖相应系统软件包，先解决终端提示的缺失依赖，再从应用菜单启动。

```bash
sudo dnf install ./HCB-Desktop-0.8.1-linux-"$(uname -m)".rpm
```

## 便携版

便携版带有打印后台和 Reaction 渲染器。电脑需有 glibc 2.39、GTK 4.14 或更高版本，以及 WebKitGTK 6.0。还要按用途准备 D-Bus、桌面密钥环、xdg-utils、CUPS 客户端、GStreamer 解码插件、FFmpeg 和中文字体。无法补齐依赖时优先装系统包。

**AppImage** 默认通过 FUSE 挂载并运行。

```bash
file="./HCB-Desktop-0.8.1-linux-$(uname -m).AppImage"
chmod +x "$file"
"$file"
```

如果提示 FUSE 不可用，同一终端可用 `"$file" --appimage-extract-and-run` 临时解压运行，或者改用下方压缩包。

**tar.gz** 要保留整个解压目录。程序和随附服务需同版，在空目录执行以下命令。

```bash
name="HCB-Desktop-0.8.1-linux-$(uname -m)"
tar -xzf "$name.tar.gz"
"./$name/hcb-desktop"
```

## 更新时的系统授权

先暂停接单，核清待回报和待核对项，再停投屏、颁奖和渲染。在「设置 → 版本与更新」检查通道和版本，下载并等待校验。

![版本页可以核对当前版本、通道和检查结果。Linux 系统包校验后会显示系统安装器入口。](../../images/manual/guide-desk-update.png)

- **DEB、RPM**　首次从旧版升级建议由管理员按上面的方法手动安装。V0.8.1 的 Desktop 和 CC 通过 `pkexec` 请求在线更新授权。先运行 `command -v pkexec`，再在图形桌面点「打开系统安装器」。确认系统授权后，更新程序会复核签名、平台、大小与校验值。安装成功后从应用菜单重新启动。
- **取消或没有授权窗口**　取消时保留原版。若找不到 `pkexec` 或桌面授权服务无法弹窗，请管理员核验同版安装包后用 APT 或 DNF 安装。
- **AppImage、tar.gz**　在校验通过后点「打开下载目录」。这一步仍保留后台。在「设置 → 启动与后台」停止后台并退出，再替换 AppImage 或把新压缩包解压到新目录，避免新旧文件混用。

## 验证图形界面

先用「进入演练」检查模拟设备和试打，再[连接 Hydro](desktop.md#连接-hydro)。关窗时选「隐藏窗口」可继续值守，再点应用图标即可唤回。离岗时请在「服务管理 → Hydro 连接」断开授权。

| 岗位 | 必须在现场验证 | 失败时先看 |
| --- | --- | --- |
| 打印室 | 运行 `lpstat -p`，核对真实队列，用一张测试页检查中文、纸宽和方向 | 系统队列、桌面密钥环、本机接单状态 |
| 大屏或颁奖 | 选显示器，确认物理屏号，再投放观众画面 | 按 Esc 退出，插拔或调整显示布局后重新投放 |
| 监考与导播 | 在选手机完成授权，检查 Desktop 监看、Relay 回放、OBS 画面和本机合成 | 采集权限、解码插件、FFmpeg 和所用节点 |

![演练使用模拟设备。确认没有真实出纸后，退出演练，在正式工作站单独试打。](../../images/manual/guide-desk-demo.png)

**撤场**　核查打印记录，确认没有待处理项，选「停止后台并退出」。系统包用 `sudo apt remove hcb-desktop` 或 `sudo dnf remove hcb-desktop` 卸载，便携版退出后移除应用文件。保留工作站数据。虚拟桌面测试未覆盖场馆硬件差异，正式办赛仍需在实机验收。[Linux 构建与测试说明](https://github.com/Albert-Li-Sz/HCB/blob/v0.8.1/desktop/README.md#linux-图形版开发测试)

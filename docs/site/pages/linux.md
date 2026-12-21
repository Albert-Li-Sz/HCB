# Linux 图形工作站

V0.6.0 提供 x86_64 和 ARM64 测试包。优先在 Ubuntu 24.04 或 Debian 13 验证，Fedora 43 可以安装 RPM。请用普通用户启动图形界面。

## 确认架构

```bash
uname -m
```

下载与输出一致的一列。将所选安装包和校验文件放到同一空目录。

| 类型 | x86_64 | aarch64（ARM64） |
| --- | --- | --- |
| Ubuntu / Debian | [deb](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.6.0/HCB-Desktop-0.6.0-linux-x86_64.deb) | [deb](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.6.0/HCB-Desktop-0.6.0-linux-aarch64.deb) |
| Fedora | [rpm](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.6.0/HCB-Desktop-0.6.0-linux-x86_64.rpm) | [rpm](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.6.0/HCB-Desktop-0.6.0-linux-aarch64.rpm) |
| 便携单文件 | [AppImage](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.6.0/HCB-Desktop-0.6.0-linux-x86_64.AppImage) | [AppImage](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.6.0/HCB-Desktop-0.6.0-linux-aarch64.AppImage) |
| 便携目录 | [tar.gz](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.6.0/HCB-Desktop-0.6.0-linux-x86_64.tar.gz) | [tar.gz](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.6.0/HCB-Desktop-0.6.0-linux-aarch64.tar.gz) |
| 校验文件 | [SHA256SUMS](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.6.0/SHA256SUMS-linux-x86_64.txt) | [SHA256SUMS](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.6.0/SHA256SUMS-linux-arm64.txt) |

```bash
sha256sum --ignore-missing -c SHA256SUMS-linux-*.txt
```

确认实际下载的文件显示 `OK`。下面几种方式任选一种即可。

## Ubuntu 和 Debian

```bash
sudo apt install ./HCB-Desktop-0.6.0-linux-"$(uname -m)".deb
```

## Fedora

```bash
sudo dnf install ./HCB-Desktop-0.6.0-linux-"$(uname -m)".rpm
```

## 便携版

AppImage 需要可用的 FUSE。没有 FUSE 时请使用 tar.gz。

```bash
chmod +x HCB-Desktop-0.6.0-linux-"$(uname -m)".AppImage
./HCB-Desktop-0.6.0-linux-"$(uname -m)".AppImage
```

解压 tar.gz 时保留完整目录，打开解压目录顶层的 `hcb-desktop`。便携版依赖 glibc 2.39、GTK 4.14 和 WebKitGTK 6.0。缺少桌面依赖时优先使用系统安装包。

## 预览版的系统授权

从 [V0.7.0-rc.2](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.7.0-rc.2) 起，Desktop 和 CC 安装 DEB、RPM 在线更新时会请求系统授权。首次从旧版升级，建议管理员从发行页下载对应架构的安装包，核对 SHA-256 后用系统包管理器安装。

后续在线更新前，运行 `command -v pkexec` 并确认图形会话能显示管理员授权窗口。授权后程序会再次核验更新清单和安装包。取消授权时保留当前版本。若没有授权窗口，请由管理员按上面的方式手动安装。AppImage 和 tar.gz 仍由使用者手动替换。

## 验证图形界面

从应用菜单或便携目录启动，进入演练后检查设备列表和模拟试打。接着[连接 Hydro](desktop.md)。正式使用前，在比赛电脑上验证多屏、打印、摄像头和渲染。详见 [Linux 兼容性和升级限制](https://github.com/Albert-Li-Sz/HCB/blob/v0.6.0/desktop/README.md#linux-图形版开发测试)。

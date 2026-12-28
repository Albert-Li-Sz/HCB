# 用 ICPC 2026 Ubuntu 部署 HCB 选手机

现场技术员请看[U 盘装机、配机和放行](site/pages/contest-image.md)。本文给制作安装介质的管理员使用。RC8 的 ISO 仅在本地保存。发行包中包含安装脚本与配置，镜像由赛事方另行提供。

## 原盘和改动范围

以 `ubuntu-24.04.5-icpc2026-amd64.iso` 为底盘，SHA-256 为 `374394f68ba0fb595ed0f6277c99c70e92ed08bc6a308cc206524062466ed5ed`。先按 [Hydro Contest OS 安装说明](https://contest.hydro.ac/zh/contest-os/install/) 核对适用机型和介质。此版安装源为 `icpc-ubuntu-desktop`，包含 IDE。沿用原版引导、内核、SquashFS、编译器和 Firefox ESR。不升级软件，不安装 CC、Desktop 或 Docker，也不自动调整网卡。

- [自动安装配置](../scripts/contest-image.yaml) 只用于原盘的 Automated Install 菜单。使用原来的标准安装源和整盘布局，去掉额外安装的 `hydro-machine-tools`，不沿用公开的默认管理账号。新建无 sudo 权限的 `contestant`，每台机生成独立随机密码，启用 GDM 自动登录。按学校规定另行配置运维账号和恢复方式。
- [安装脚本](../scripts/install-contest-agent.py) 首先核对配置、比赛和考点编号格式以及 Agent 的平台。安装结束前按 [Ubuntu 的 late-commands 约定](https://canonical-subiquity.readthedocs-hosted.com/en/latest/reference/autoinstall-reference.html#late-commands) 写入离线目标 `/target`，拒绝操作运行中的系统根目录。用 SHA-256 确认本版自带的 `submit`、`printfile` 后先备份至 `/opt/hcb/original/`，再与 `hcb-agent`、`print`、`hcb-print` 一并链接到 Agent。遇到其他同名文件会停止。
- 安装时保留现有 Firefox 策略和文档书签，将原 DOMjudge 首页及比赛书签指向 `<server>/contest/<tid>`。使用 [Bookmarks](https://firefox-admin-docs.mozilla.org/reference/policies/bookmarks/) 和 [DisplayBookmarksToolbar](https://firefox-admin-docs.mozilla.org/reference/policies/displaybookmarkstoolbar/) 显示「HCB 比赛入口」。未配置内网域名时直接使用该书签。

## 制作可写 U 盘

1. 完整解压原盘到 FAT32 U 盘根目录，保留隐藏文件和 `EFI`。下一步会替换 U 盘上的自动安装配置，请先备份。无需修改原 ISO。
2. 在「考点与分区」选择线下 Web + Agent，设置本站、机房和机位服务。在 Desktop 发布座位，选择配机和放行，下载该考点的 Linux x64 机房包并解压。
3. 在仓库根目录执行以下操作，将 `USB` 和 `SITE` 改成实际目录。使用已定制介质时，只需替换 `hcb/submit-server.json`。同一比赛、同一考点只更换服务器时，只改 `server`，保留域路径。

```bash
USB=/media/operator/ICPC
SITE="$HOME/Downloads/venue-linux-amd64"
mkdir -p "$USB/hcb"
cp "$SITE/hcb-agent" "$SITE/submit-server.json" "$USB/hcb/"
cp scripts/install-contest-agent.py "$USB/hcb/"
cp scripts/contest-image.yaml "$USB/autoinstall/default.yaml"
python3 "$USB/hcb/install-contest-agent.py" --package "$USB/hcb" --check --user contestant
```

也可以用 `pnpm build:submit-client` 生成的 `submit-client/dist/hydro-submit-linux-amd64` 替代 `hcb-agent`，复制时改名。每个考点一份配置，示例如下。

```json
{
  "server": "https://hcb/d/system",
  "tid": "68ea00000000000000000000",
  "siteId": "main",
  "room": true
}
```

本地模板的比赛编号为 24 个零，会在分区前停止。预检查不会连服务器验证是否真的存在这场比赛。请确认编号、考点和 URL 完全匹配。需要输入 `https://hcb` 直达比赛时，用场内 DNS 解析 `hcb`，配置受信任且包含该名称的证书，只将根路径 `/` 重定向到比赛，保留 `/d/…` 等路径。

## 按需生成新的本地 ISO

在装有 xorriso 的 Linux 环境操作。当前目录放原 ISO 和上一步准备好的 `hcb/`、`autoinstall/default.yaml`。用新文件名输出。原盘把可编辑的自动安装配置排除在 `md5sum.txt` 之外，下面同样保留可修改的考点配置。每次替换程序或脚本后重新生成校验清单。

```bash
set -eu
base=ubuntu-24.04.5-icpc2026-amd64.iso
out=hcb-local.iso
test ! -e "$out"
work=$(mktemp -d)
xorriso -osirrox on -indev "$base" -extract /md5sum.txt "$work/base.md5" -end
grep -vE '  \./(autoinstall/default.yaml|hcb/)' "$work/base.md5" > "$work/md5sum.txt"
md5sum ./hcb/hcb-agent ./hcb/install-contest-agent.py >> "$work/md5sum.txt"
xorriso -indev "$base" -outdev "$out" -overwrite on \
  -map ./hcb /hcb -map ./autoinstall/default.yaml /autoinstall/default.yaml \
  -map "$work/md5sum.txt" /md5sum.txt -boot_image any replay -commit -end
xorriso -indev "$out" -report_el_torito plain -report_system_area plain -end
sha256sum "$out" > "$out.sha256"
```

## 上场前验收

**Automated Install 会清空目标磁盘。** 先备份并断开其他磁盘。用空白样机试装，核对 IDE、编译器及 Firefox 版本。使用 `type -a submit print printfile hcb-print` 和 `readlink -f /usr/local/bin/submit` 确认命令来源。检查 Firefox 的 `about:policies` 和收藏栏，在演练赛走一遍配机、登录、交题、打印和换机。

RC8 本地验证覆盖 BIOS / UEFI 到 GRUB、原盘安装层校验、离线目标配置、重复安装和 Linux amd64 命令启动。尚未进行实体机整盘安装。普通全屏候赛可以退出。需要限制切换应用时请单独部署[受管会话](site/pages/agent-lab-platforms.md)。浏览器采集仍受[安全上下文限制](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia#privacy_and_security)。

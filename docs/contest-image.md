# 用 ICPC 2026 Ubuntu 部署 HCB 选手机

这份手册供制作安装介质的技术员使用。保留一份校验通过的原盘，每个考点另放一份公开配置。先验收一台空机，再决定用 [U 盘逐台安装](site/pages/contest-image.md) 还是在[隔离装机网批量部署](site/pages/deploy.md)。

**定制 ISO 仅保存在本地，没有公开下载地址。** 请使用 [V0.9.0 源码](https://github.com/Albert-Li-Sz/HCB/tree/v0.9.0)和本场 Agent 2.8.0。按座位配置地址或从 Desktop 签发装机邀请时，使用 [Deploy 0.9.0](site/pages/deploy.md) 的网络安装流程。

![从校验原始 ISO 到准备本站 Agent，最后在一台样机检查候赛和终端命令。](images/manual/guide-station-media.png)

## 原盘和改动范围

准备 `ubuntu-24.04.5-icpc2026-amd64.iso` 和一台 Linux 制作机。下文从仓库根目录开始，在同一个 Bash 终端中执行。把原盘复制到当前目录，保留文件名。校验失败就停下，先核对版本和文件来源。

```bash
set -eu
BASE="$PWD/ubuntu-24.04.5-icpc2026-amd64.iso"
printf '%s  %s\n' 374394f68ba0fb595ed0f6277c99c70e92ed08bc6a308cc206524062466ed5ed "$BASE" | sha256sum -c -
```

以 [Hydro Contest OS 安装说明](https://contest.hydro.ac/zh/contest-os/install/) 核对机型和介质。使用原版引导、内核、SquashFS 和含 IDE 的标准桌面源 `icpc-ubuntu-desktop`。保留编译器、IDE、Firefox ESR 的原有版本。此方案省去额外安装的 `hydro-machine-tools`，不加装 CC、Desktop 或 Docker。

| 安装阶段 | 本版执行的操作 | 技术组要确认的事 |
| --- | --- | --- |
| 选择自动安装 | [安装配置](../scripts/contest-image.yaml) 使用整盘布局，关闭交换分区和驱动搜索，允许离线安装。键盘为美式，时区为上海。 | 核准可清空的机器，另备运维账户和恢复手段。 |
| [分区前](https://canonical-subiquity.readthedocs-hosted.com/en/latest/reference/autoinstall-reference.html#early-commands) | 读取 `hcb/`，离线检查 Agent 架构、服务器 URL、比赛与考点编号。 | 人工核对比赛页面和已发布的座位。离线检查发现不了填错的有效编号。 |
| [写入目标系统](https://canonical-subiquity.readthedocs-hosted.com/en/latest/reference/autoinstall-reference.html#late-commands) | 新建普通账户 `contestant`，逐机生成并丢弃随机密码，启用 GDM 自动登录。[安装脚本](../scripts/install-contest-agent.py) 只写入离线目标 `/target`。 | 选手没有 sudo 权限。没有通用的管理密码。不要将当前运行的系统根目录交给安装脚本。 |
| 第一次进入桌面 | `/etc/xdg/autostart/hcb-agent.desktop` 调用 `/opt/hcb/start-room`，仅在选手账户中启动普通全屏候赛。 | 在独立的工作人员电脑使用 Desktop，逐机登记。默认主机名相同，核对时需同时看本机编号和来源地址。 |

## 制作可写 U 盘

### 准备本站文件

在 Hydro 的「考点与分区」选线下 Web + Agent，启用机位和所需的提交、打印服务。用 Desktop [发布座位](site/pages/seats.md#机房管理)，进入对应考点的「配机和放行」，点「下载本场 Agent」并取 **Ubuntu x64** 包。将压缩包解压到单独目录。

![在 Desktop 核对考点并选 Ubuntu x64 机房包，留意配机开放时间。](images/manual/guide-station-package.png)

将 `SITE` 改为解压后能直接看到 `hcb-agent` 和 `submit-server.json` 的目录。用空的暂存目录整理介质，防止把其他比赛的文件一起带进镜像。只需生成新 ISO 时也先完成这一步。

```bash
SITE="$HOME/Downloads/venue-linux-amd64"
STAGE=$(mktemp -d)
mkdir "$STAGE/hcb" "$STAGE/autoinstall"
cp "$SITE/hcb-agent" "$SITE/submit-server.json" "$STAGE/hcb/"
cp scripts/install-contest-agent.py "$STAGE/hcb/"
cp scripts/contest-image.yaml "$STAGE/autoinstall/default.yaml"
python3 "$STAGE/hcb/install-contest-agent.py" --package "$STAGE/hcb" --check --user contestant
cat "$STAGE/hcb/submit-server.json"
```

若要测试源码构建，在仓库运行 `pnpm build:submit-client`，用产物 `submit-client/dist/hydro-submit-linux-amd64` 覆盖暂存目录的 `hcb/hcb-agent`，再做一次检查。确保服务端与客户端的功能匹配。

```json
{
  "server": "https://hcb/d/system",
  "tid": "68ea00000000000000000000",
  "siteId": "east",
  "room": true
}
```

- `server` 是浏览器可以打开的 Hydro 域地址。保留 `/d/system` 等域路径，不加比赛路径、用户名、密码、查询参数或片段。同一比赛、同一考点只更换服务器时，仅修改这个值。
- `tid` 是比赛 URL 中的 24 位小写十六进制编号。模板中的 24 个零会让安装器在分区前停止。`siteId` 使用考点标识，首字符为小写字母，其余可用小写字母、数字、下划线或短横线，总长 1 至 32 位。
- `room` 表示以机房模式启动。不得复制已配机的用户目录、账号密码、设备令牌或单机邀请文件。需要按装机顺序分配地址或按桌签切换网络时，另建[装机批次和地址计划](site/pages/deploy-batch.md)。这份 U 盘配置不改网卡。

### 复制到已解压的 U 盘

完整解压原 ISO 到可写 FAT32 U 盘根目录，包括 `.disk` 等隐藏文件。先在别处备份原 `autoinstall/default.yaml`。核对挂载点后再运行以下命令。脚本要求使用尚无 `hcb` 目录的原盘副本，避免覆盖另一个考点的文件。

![核对 EFI 和 casper、替换自动安装配置、加入三份 HCB 文件，最后在 U 盘上复查。](images/manual/guide-station-boot-verify.png)

```bash
USB=/media/operator/ICPC
mountpoint -q "$USB"
test -d "$USB/.disk" && test -d "$USB/EFI" && test -d "$USB/casper" || exit 1
test -f "$USB/autoinstall/default.yaml"
test ! -e "$USB/hcb"
cp -R "$STAGE/hcb" "$USB/"
cp "$STAGE/autoinstall/default.yaml" "$USB/autoinstall/default.yaml"
python3 "$USB/hcb/install-contest-agent.py" --package "$USB/hcb" --check --user contestant
sync
```

检查无报错后安全弹出 U 盘。复用同一版本的 HCB 盘时，只需用新机房包里的 `submit-server.json` 替换 `hcb/` 下同名文件，再检查一次。已装好的电脑不会随 U 盘更新。

### 设置比赛短地址

安装脚本在 `/etc/firefox/policies/policies.json` 保留原有文档书签和其他策略，将原 DOMjudge 首页和入口改到 `<server>/contest/<tid>`。通过 Firefox 的 [Bookmarks](https://firefox-admin-docs.mozilla.org/reference/policies/bookmarks/) 和 [DisplayBookmarksToolbar](https://firefox-admin-docs.mozilla.org/reference/policies/displaybookmarkstoolbar/) 策略，在收藏栏常显「HCB 比赛入口」。

直接用书签即可进场。希望在地址栏键入 `https://hcb` 时也能到比赛页面，可让赛场 DNS 将 `hcb` 解析到本站，例如 `10.20.0.3`。为该名称部署被选手机信任的证书，只将根路径 `/` 跳转至 `/d/system/contest/68ea00000000000000000000`。保留 `/d/…` 的页面和接口路径。换成实际比赛编号，在样机分别测试短地址、书签和 `submit info`。

## 按需生成新的本地 ISO

仅需要 U 盘时可跳过此节。制作机需要 `xorriso` 和 GNU 校验工具。继续使用上面的 `BASE` 与 `STAGE`，将引导信息从原盘重放到**新文件**。原盘的内部校验清单允许修改自动安装配置。这里同样允许更换考点 JSON，同时纳入 Agent 和安装脚本。每次更换程序或脚本都要重做清单。

```bash
OUT="$PWD/hcb-local.iso"
test ! -e "$OUT"
test ! -e "$OUT.sha256"
python3 "$STAGE/hcb/install-contest-agent.py" --package "$STAGE/hcb" --check --user contestant
xorriso -osirrox on -indev "$BASE" -extract /md5sum.txt "$STAGE/base.md5" -end
grep -vE '  \./(autoinstall/default.yaml|hcb/)' "$STAGE/base.md5" > "$STAGE/md5sum.txt"
(cd "$STAGE" && md5sum ./hcb/hcb-agent ./hcb/install-contest-agent.py) >> "$STAGE/md5sum.txt"
xorriso -indev "$BASE" -outdev "$OUT" -overwrite on \
  -map "$STAGE/hcb" /hcb \
  -map "$STAGE/autoinstall/default.yaml" /autoinstall/default.yaml \
  -map "$STAGE/md5sum.txt" /md5sum.txt \
  -boot_image any replay -commit -end
xorriso -indev "$OUT" -report_el_torito plain -report_system_area plain \
  -osirrox on -extract /hcb "$STAGE/verify-hcb" \
  -extract /autoinstall/default.yaml "$STAGE/verify.yaml" -end
diff -r "$STAGE/hcb" "$STAGE/verify-hcb"
cmp "$STAGE/autoinstall/default.yaml" "$STAGE/verify.yaml"
sha256sum hcb-local.iso > hcb-local.iso.sha256
sha256sum -c hcb-local.iso.sha256
```

确认报告保留 BIOS 和 UEFI 引导项，`diff` 与 `cmp` 均无差异，最后出现 `hcb-local.iso: OK`。将新 ISO 和配套 SHA-256 清单留在赛事方的本地存储。更改 ISO 内的任何文件后都须重新生成整盘 SHA-256。原盘的校验值只适用于未修改的原文件。

## 上场前验收

**Automated Install 会清空目标磁盘。** 先完成备份，断开其他磁盘，用一台获准抹盘的空机演练。用 UEFI 从 U 盘启动，在 GRUB 选第三项。第一项进入常规安装，不执行这套配置。

![在 GRUB 核对第三项 Automated Install，确认磁盘可清空后再回车。](images/manual/guide-station-grub.png)

1. 重启后检查 `contestant` 自动登录、黑底配机页和本机编号。对照原机核对 IDE、编译器与 Firefox ESR 版本。选手不能取得管理权限。
2. 在空闲终端运行下方命令。三条命令都应来自 `/usr/local/bin`，最终指向 `/opt/hcb/hcb-agent`。脚本只会替换校验值与原版一致的 `submit`、`printfile`，并在 `/opt/hcb/original/` 留备份。遇到 `Existing command needs review`，核对镜像和同名程序来源，不要直接覆盖。
3. 在 Firefox 的 `about:policies` 中检查首页和书签，实际打开本场地址。普通全屏可以退出。要求隔离桌面的考点请另行验收[受管候赛会话](site/pages/agent-lab-platforms.md)。使用摄像头和麦克风时还需满足[浏览器安全上下文要求](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia#privacy_and_security)。
4. 在演练赛完成[配机、放行、提交、打印和换机](site/pages/agent.md)，核对浏览器和终端显示的队伍一致，再扩大安装范围。

```bash
type -a submit printfile hcb-agent
readlink -f /usr/local/bin/submit /usr/local/bin/printfile /usr/local/bin/hcb-agent
hcb-agent doctor
```

此前本地验证覆盖 BIOS 和 UEFI 启动至 GRUB、原盘安装层校验、离线目标配置、重复安装和 Linux amd64 命令启动。尚未完成实体机整盘安装。换机型、版本或网段后仍需现场试装。

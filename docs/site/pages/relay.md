# 部署 HCB Relay

仅做实时监考且网络可直连时，可以只用 WebRTC。需要试录、全程录像或过题片段时，先部署 HCB Relay。一个 Hydro 站点能接入多台服务器，一场比赛同一时间只用其中一台。

本文先演练单节点，再配置备用。要在同机、分机与离线安装之间选择，先看域名、磁盘和网络。管理界面使用演练数据，安装示例默认使用稳定版镜像。升级请让插件、安装器、代理规则和镜像保持兼容。

![从检查域名和端口，到安装、配对、选择比赛节点、核对两路画面和验收回放的六步路线。](../../images/manual/guide-media-relay-setup.png)

| 场景 | 入口和准备 |
| --- | --- |
| Hydro 主机的磁盘和带宽充足 | [同机](relay.md#与-hydro-同机)复用原站点的 `/relay/`，确认 Hydro 运行账号的配置目录。 |
| 场馆独立媒体服务器 | [分机](relay.md#分机部署)使用独立媒体域名，可另外指定内网 HTTPS 管理地址。 |
| 服务器不能拉取镜像 | 提前准备匹配架构的[离线归档](relay.md#离线导入镜像)、源码和校验文件。 |
| 封闭场地只有私网 IPv4 | 先看[内网手工配置](relay.md#内网手工配置)的适用范围和浏览器限制。 |

## 内网手工配置

支持在隔离的场馆网手工填写私网 IPv4 媒体地址。此方式面向未使用配对文件的手工部署。使用管理面板和一次性 Token 的节点继续按下文 HTTPS 流程安装。

例如 Hydro 在 `10.20.0.3`，Relay 在 `10.20.0.9`。在所有 Hydro 服务进程的启动环境中设置以下两项。

```bash
HCB_RELAY_ALLOW_LAN_HTTP=1
HCB_RELAY_URL=http://10.20.0.9:8189
```

1. 在 Hydro 和 Relay 两端分别安全保存同一个随机 `HCB_RELAY_KEY`，至少 32 个字符。密钥只放在服务器。
2. 让 Relay 的 `HCB_RELAY_ORIGIN` 与浏览器访问 Hydro 的协议、主机和端口一致，不带路径。手动运行的 Relay 设置 `HCB_RELAY_ADDR=10.20.0.9:8189`，限制可访问的网段，**不要在 Relay 进程设置管理面板用的 `HCB_RELAY_URL`**。
3. 重启服务，在采集设置核对节点在线，从实际机位验证共享、上传和回放。安装器的默认 Compose 只把 TCP 8189 映射到回环地址，不能直接套用上面的私网监听示例。

HTTP 未经 TLS 加密。这个开关只额外接受直接填写的私网 IPv4 地址，范围为 `10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`。浏览器仍会检查安全上下文、混合内容和设备权限。如果采集或上传被拦截，使用客户端信任的 HTTPS 入口。管理面板、Token 配对和跨网部署保持 HTTPS。

## 安装前准备

在计划运行 Relay 的 Linux 主机准备 Python 3.9 或以上、Docker Engine、支持 `up --wait` 的 Docker Compose、持久化磁盘和 HTTPS 域名。使用实际运行安装器的账号检查下面四项。脚本会检查 Docker 环境，缺少依赖时先补齐再重试。

```bash
python3 --version
docker info
docker compose version
docker compose up --help | grep -- --wait
```

请分别从选手网、监考室和导播台确认能访问媒体 HTTPS 地址和 UDP 8190。经过 NAT 时内外 UDP 端口保持一致。默认管理端口 TCP 8189 只绑定本机回环地址，避免直接暴露到公网。按[录像容量](recording.md#规划磁盘)准备空间，再决定使用哪台机器。

## 运行安装向导

有完整源码时，在仓库根目录运行 `bash install-relay.sh`。也可以下载在线安装器，先核对文件再运行。

```bash
curl -fsSL https://raw.githubusercontent.com/Albert-Li-Sz/HCB/main/install-relay.sh -o install-relay.sh
bash install-relay.sh
```

选择部署方式，填写 Hydro 站点、媒体地址、可达 IPv4 和安装目录。自动配置会先展示代理改动。确认域名、磁盘和现有站点都正确再继续。使用自己的证书或代理时可选手动配置，按输出片段配置后用 `--https external` 验证。

自行编译时，在仓库根目录构建镜像，再交给安装器。

```bash
docker build -t hcb-relay:local video-relay
bash install-relay.sh --image hcb-relay:local
```

## 固定镜像版本

首次安装默认使用稳定版镜像。要固定到 [V0.9.0](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.9.0)，按[版本升级](install.md#版本升级)核对插件和安装器，明确指定镜像标签。已有节点请避开录制时段，先备份安装目录内的 `.env`、配置、录像卷和配对信息，沿用原安装目录和项目名。

```bash
bash install-relay.sh --image ghcr.io/albert-li-sz/hcb-relay:v0.9.0
```

**v0.10.0-rc.1 开发中。** 新版独立安装脚本从版本化的镜像标签选择同版安装程序与 Compose 文件。也可指定 `--version v0.9.0`。使用只有摘要的镜像地址时须同时指定对应版本，版本与镜像标签不一致时会停止。完整源码目录始终使用本地安装程序。

### 离线导入镜像

从 [V0.9.0 发行页](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.9.0)取得源码和 [SHA256SUMS](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0/SHA256SUMS)。在目标机运行 `uname -m`，根据输出选择 [x86_64 对应的 amd64 镜像](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0/HCB-Relay-0.9.0-linux-amd64.docker.tar.gz)或 [aarch64 对应的 arm64 镜像](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0/HCB-Relay-0.9.0-linux-arm64.docker.tar.gz)。

在解压后的源码根目录放好归档和校验文件，保留 `scripts/`、`docs/`。分机使用内置 HTTPS 时，另需提前导入 `caddy:2-alpine`。下面按 x86_64 编写，ARM64 机器首行改成 `arch=arm64`。校验失败时停止导入，重新核对版本与文件。

```bash
arch=amd64
image="HCB-Relay-0.9.0-linux-${arch}.docker.tar.gz"
awk -v file="$image" '$2 == file' SHA256SUMS | sha256sum -c - &&
  docker load -i "$image" &&
  bash install-relay.sh --image "hcb-relay:0.9.0-${arch}"
```

## 与 Hydro 同机

选择「同机」，填写 Hydro 对外 HTTPS 地址和选手机可达的 IPv4。外部入口复用 `/relay/`，代理去掉此前缀再转发。Hydro 主页应继续正常打开。

核对运行 Hydro 的账号与配置目录。即使由 root 操作 Caddy，也要用 `--profile /home/hydro/.hydro` 指向实际含 `addon.json` 的目录，多实例选相应的 `.hydro/profiles/名称`。验证通过后取安装器生成的一次性 Token。

## 分机部署

将独立媒体域名指向 Relay 主机，选择「分机」。填写 Hydro 地址、媒体 HTTPS 地址和选手能访问的 IPv4。若 Hydro 走独立内网管理通道，追加 `--management-url https://relay.intra.example.org`，替换为实际域名。确保 Hydro 能解析域名并信任证书，浏览器能访问媒体地址。

已有手动代理时，媒体入口除状态页、上传和回放外还要转发 `/admin/*`，分机管理入口要转发 `/v1/authorize`。Relay 需要访问 Hydro 的 `/hcb-relay/session`。

## 配对每台节点

1. 交互安装从可信终端获取 Token。无人值守时，凭据在安装目录的 `pairing.token`。Token 限定这一个 Hydro 站点，十分钟内只能用一次，避免写入聊天记录、截图或工单。
2. 系统管理员进入 **系统管理 → HCB 视频中转**，验证身份，填清节点位置，例如「东楼中转」，粘贴 Token，点 **配对节点**。确认节点在线，再处理下一台。
3. 凭据过期时在安装器所在目录运行下面的命令，`--dir` 指向原安装目录。重新配对同一地址会更新原节点。已有管理会话时也可进 **节点配对** 重新生成，用完清空。

```bash
bash install-relay.sh --token --dir /opt/hcb-relay
```

![已登录的系统管理员可在节点配对页核对一次性凭证限制，再生成新 Token。](../../images/manual/guide-media-relay-pair.png)

## 为比赛指定节点

第一台是默认节点。比赛管理员在本场 **采集设备与录像 → 本场节点** 点 **切换节点**，或在 Desktop **视频监考 → 采集与录像 → 中转节点** 选择。目标离线时保留原线路。赛中切换会让本场采集和观看短暂重连。

![Desktop 以东楼为主节点、西楼为备用，箭头分别标出接管和开启自动接管。](../../images/manual/guide-media-takeover.png)

需要容灾时先点 **设为备用**。默认手动 **接管**。启用自动接管后，赛中采集约每 10 秒检查一次。V0.9.0 在主节点连续三次探测失败且备用在线时切换。主节点恢复后需手动切回。之前的文件与已发出的上传凭证仍归原节点，保留两台服务器和原盘。切换后复测两路画面、读写和新分片，详见[处理节点故障](operations.md#处理节点故障)。

## 录像节点能否接管

**v0.10.0-rc.1 开发中。** 在[办赛中心](center.md)核对主备的在线和录制可写状态。仅监考或所有考点都不录像时，按在线状态判断。只要有一个考点实际启用了全程录像或提交片段，本场切换就要求目标节点在线且可写。

![主节点在线但无法写入时检查备用节点，接管后核对画面、新分片和缺段时间](../../images/manual/guide-handover-relay.png)

| 看到的情况 | 现场处理 |
| --- | --- |
| 主节点在线，录像目录不可写或空间不足 | 核对挂载点和写入权限。新节点会试写，剩余空间扣除预留和在途写入后须至少能容纳 20 MiB。这个余量只够检查单个分片，整场另做[容量估算](recording.md#规划磁盘) |
| 备用节点在线且可写 | 可手动接管。已开启自动接管时，主节点连续三次离线或不能录像才切换。短暂故障恢复后重新计数 |
| 备用也不可写 | 不能切到该节点或以它开启自动接管。保留现有线路和仍可用的实时画面，不会退回直连。记录受影响的时段，先修复存储 |
| 切换完成 | 等设备重连，重做[读写检查与试录](recording.md#试录与回放)，确认有新分片，再对照切换前后查缺段。试录文件会清理 |

旧 Relay 只能依据它实际报告的容量或在线状态判断。要验证录像目录确实能写，请先在测试环境升级主备节点，并分别试录。

## 管理单台服务器

从 Hydro 的 **系统管理 → HCB 视频中转** 点目标行的 **管理节点**，或打开同机 `/relay/`、分机 `/` 后点 **管理本机**。浏览器在绑定的 Hydro 验证系统管理员身份，随后返回该节点。管理会话最长 15 分钟。比赛管理员可选本场节点，节点配置和清理由系统管理员操作。

![中转首页可重新检查 HTTP 连通性，查看最近结果，并由系统管理员进入本机管理页。](../../images/manual/guide-media-relay-status.png)

首页在可见时每 15 秒检查一次，最近 20 次结果只保留在当前页面。在 **运行概览** 核对 CPU、内存、磁盘、实时带宽与各场录像占用。**视频流** 可按比赛或设备搜索，进一步筛选画面类型与观看状态。原始视频只能在获授权的 Desktop 观看。

![在视频流页按座位前缀、屏幕和有人观看筛选，图中 64 路里有 10 路符合条件。](../../images/manual/guide-media-relay-live.png)

**录像管理** 可查每场分片，**存储设置** 可管理[异地副本](recording.md#设置异地副本)。清理前请确认比赛已结束并完成独立留存，关联的远端副本也会被删除。

## 验证传输

进入安装目录运行以下命令。自定义管理端口时替换 8189。核对容器健康、健康检查成功，日志里没有持续的存储或网络错误。

```bash
docker compose ps
curl -fsS http://127.0.0.1:8189/healthz
docker compose logs --tail 50 relay
```

在 **网络诊断** 点 **检查连接**，确认 Hydro 授权往返、媒体 UDP 监听和磁盘读写。再点 **开始测速**，浏览器与节点各传输 2 MiB。结果包含 HTTPS 开销，实际 WebRTC 和录像仍要从选手网络验证。

![网络诊断标出授权与监听检查、双向测速入口和浏览器下载结果。](../../images/manual/guide-media-relay-network.png)

- 让测试队同意共享，在 [Desktop 监看](broadcast.md#只做实时监考)逐一核对屏幕、摄像头，再按[试录与回放](recording.md#试录与回放)验收。
- 上传返回 `409` 时先核对上次上传是否成功。同一分片同时只接受一次写入。`429` 时错开重试，按实际共用出口和代理检查上传限制。
- HCB Plugin 2.8.0 在心跳请求失败后，每隔 250 毫秒复查一次，最多连续复查 5 次。同一中转的观看端共用探测，会话确认丢失后自动重连。主备切换仍按独立的接管条件执行。

已接入的比赛断线时等待中转恢复，删除配置无法使其自动退回直连。代理路径、限额和磁盘故障恢复见 [Relay 运维手册](https://github.com/Albert-Li-Sz/HCB/blob/v0.9.0/docs/relay.md)。

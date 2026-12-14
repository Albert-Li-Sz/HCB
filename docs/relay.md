# HCB Relay 部署与运维

[下载 Linux AMD64](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.2.1/HCB-Relay-0.2.1-linux-amd64.tar.gz) · [下载 Linux ARM64](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.2.1/HCB-Relay-0.2.1-linux-arm64.tar.gz) · [SHA-256](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.2.1/SHA256SUMS)

本版沿用既有中转协议。只升级 HCB Desktop 或 Hydro 插件时，可以保留现有 Relay。首次部署时，先在服务器核对架构并校验对应文件，解压后进入同名目录。按下文设置环境变量，再以独立用户运行 `./hydro-video-relay`。启用远端备份时需要另行安装 rclone。

[比赛工作台和升级兼容性](contest.md) · [验收记录和复测命令](verification.md#中转与监考) · [Docker Compose](video-relay.compose.yaml)

## 一场比赛怎么用

1. 在比赛工作台启用「实时画面采集」。需要上屏时再开启「直播导播与 OBS」。要保存素材时分别启用「全程录制」或「Reaction」。预设只负责开放功能入口。
2. 在「采集设备与录像 → 画质与网络 → 采集设置」设置用途。训练赛只需实时监考时，**先勾选仅监考，再启用采集**。选手页会显示用途和传输方式，仍需用户同意浏览器的共享请求。
3. 有比赛管理权限的人员可按座位前缀过滤，选择屏幕或摄像头。每组可看 1、4、9、12 或 20 路，间隔可选 15、30、60、120 秒。切到后台会暂停自动翻组。「停止轮巡」保持当前画面，「全部关闭」释放预览。单页最多监看 20 路。在桌面点「全屏监看」可将 20 路排成 5 列 4 行，按 Esc 返回。
4. 正式直播前核对「允许导播台和 OBS 使用采集画面」与「比赛中直播可用屏幕」。如果选手能看直播，应关闭赛中公开屏幕。导播台选中队伍，点「上屏」，在 OBS 浏览器源中核对实际画面。关闭赛中公开屏幕后，需等到比赛结束且解封才能展示屏幕。
5. 进入仅监考时，系统撤销两路公开画面、录像自检、全程留档和提交片段授权。管理员仍能查看既有录像。退出仅监考后，公开画面与录像继续关闭，须逐项重新授权。既有比赛的原始授权在首次升级时保留。

## 画面和录像分别怎么走

| 数据 | 路径与权限 |
| --- | --- |
| 实时画面 | Hydro 校验比赛、设备、观看者和封榜状态。中转按需接收每台设备每种画面的一路 WebRTC，分发给已授权窗口。没有观看者时关闭对应的实时上传。 |
| 录像分片 | 选手页向 Hydro 申请短期凭证，直接向中转上传 MP4 或 WebM。Hydro 在确认时再检查权限、机位归属、时间、用途和配额，登记分片与 SHA-256。即使没人在看，已授权的留档也会继续。 |
| 存储和回放 | 先保留本地副本。可异步复制到一个 rclone 目标，复制后读回并校验。浏览器获得短期播放链接，支持拖动和分段读取。本地文件丢失、截断或内容损坏时尝试由远端恢复。旧录像继续使用原 Hydro 存储。 |
| 反应视频 | 已有媒体机继续负责合成。中转服务负责传输和分片存储，媒体机需能访问播放链接。 |

未配置中转的旧站继续直连。站点一旦配置中转，启用采集的比赛会在保存或首次加载采集配置时把「必须中转」记到本场数据库。已接入的比赛遇到断线会重试，重启后即使丢失环境变量也会拒绝直连。所有 Hydro 进程应使用相同的环境变量，避免滚动升级期间并存两套传输配置。中转按站点部署，域预设中不保存服务地址或密钥。

## 部署顺序

先备份 Hydro 数据库、原插件和配置。升级前核对 [旧比赛的分榜迁移](contest.md)。使用 Hydro 插件包时，在包含安装包的目录校验并解压。校验值不符时停止安装。下列示例适用于装有 Hydro 和 Node.js 22 或更高版本的测试环境。

```bash
set -e
sha256sum -c hydro-scoreboard-xcpcio-plus-2.2.1.tgz.sha256
target=$(mktemp -d)
tar -xzf hydro-scoreboard-xcpcio-plus-2.2.1.tgz -C "$target"
cd "$target/package"
# 已安装旧版时使用 upgrade，首次安装时改为 install
bash install.sh upgrade --no-restart
```

### 1. 准备中转节点

建议以独立的非特权用户运行。先准备持久化磁盘、能被两端访问的 IPv4 地址和带可信证书的域名。所有节点校时。将密钥保存在权限受限的环境文件或密钥管理器中，使用 `openssl rand -hex 32` 生成一次，双方使用相同值。

| 中转环境变量 | 取值与说明 |
| --- | --- |
| `HCB_RELAY_KEY` | 必填，至少 32 个字符。仅中转与 Hydro 服务器读取。 |
| `HCB_RELAY_ORIGIN` | 必填，例如 `https://oj.example.org`，包含非默认端口，精确到一个源，无路径。 |
| `HCB_RELAY_ADDR` | HTTP 默认 `127.0.0.1:8189`，供可信反向代理和 Hydro 内部接口使用。 |
| `HCB_RELAY_UDP` | 默认 `:8190`，IPv4 UDP。按网卡分别监听，支持指定网卡地址。 |
| `HCB_RELAY_PUBLIC_IP` | NAT 或 Docker 下填浏览器可达的映射 IPv4，外部和内部 UDP 端口需一致。直接连接局域网且无 NAT 可留空。 |
| `HCB_RELAY_DIR` | 默认 `./recordings`。生产环境改为独立持久目录，支持同步写和同文件系统原子改名。 |
| `HCB_RELAY_RESERVE_MB` | 默认预留 1024 MiB，低于预留空间会拒绝新分片。 |
| `HCB_RELAY_REMOTE` | 可选，填写下文的备份目标。留空时只有本地副本。 |
| `HCB_RELAY_RCLONE`、`RCLONE_CONFIG` | 默认从 PATH 查找 rclone，可指定可执行文件和配置文件的绝对路径。 |
| `HCB_RELAY_WORKERS` | 默认 4 个并发远端任务。根据远端吞吐、限流和积压量调整。 |
| `HCB_RELAY_MAX_PEERS` | 默认 4096 个 WebRTC 连接，发布者和观看端都占用连接。实际容量需实测。 |

**直接运行**时，选用对应架构的 `hydro-video-relay-linux-amd64`、`linux-arm64`、`darwin-arm64` 或 `darwin-amd64` 二进制。也可以在解压目录用 Go 1.24 或更高版本编译。进程管理器应在异常退出后重新拉起服务。

```bash
(cd video-relay && go build -mod=readonly -trimpath -o ../hydro-video-relay .)
# 由进程管理器加载上述环境变量
./hydro-video-relay
```

**Docker Compose** 可使用包内的 `docs/video-relay.compose.yaml`。从解压后的插件根目录运行，长期保留这份部署目录。`/etc/hcb/relay.env` 需设置 `HCB_RELAY_KEY`、`HCB_RELAY_ORIGIN`、`HCB_RELAY_PUBLIC_IP`、`HCB_RELAY_CONFIG_DIR`。最后一项指向宿主机上只放 rclone 配置的独立目录，未启用远端时可为空目录。容器使用 UID 10001，需能读取该目录中的 `rclone.conf`。Compose 使用独立的持久卷，避免删除卷或更改项目名。

```bash
docker compose -p hcb-relay --env-file /etc/hcb/relay.env -f docs/video-relay.compose.yaml up -d --build
curl -fsS http://127.0.0.1:8189/healthz
```

### 2. 设置 HTTPS 和 UDP

浏览器只需要两个 HTTPS 路径。下例放在已有证书的专用 Nginx 站点内。保留 Authorization、Range、Origin 和 OPTIONS。关闭带票据的 URL 日志，避免代理、CDN 或错误追踪服务记录播放链接。跨机器管理请求走受保护的内网或加密隧道。

```nginx
location = /v1/upload {
    client_max_body_size 21m;
    proxy_http_version 1.1;
    proxy_request_buffering off;
    proxy_read_timeout 420s;
    proxy_pass http://127.0.0.1:8189;
}
location = /v1/media {
    access_log off;
    proxy_buffering off;
    proxy_read_timeout 420s;
    proxy_pass http://127.0.0.1:8189;
}
location / { return 404; }
```

放行选手机、导播和监考电脑访问 `8190/udp`。实时画面使用 VP8，声音使用 Opus，不做实时转码。网络无法直达媒体端口时，在采集设置里提供可用的 TURN 服务并再次实测。HTTPS 可访问只说明上传和回放路径可达。

### 3. 连接 Hydro

将以下变量放到 Hydro 服务的启动环境，再统一重启所有进程。控制接口包括 `/v1/control`、`/v1/seal`、`/v1/delete`、`/v1/probe` 和 `/v1/status`，仅供服务端访问。

```dotenv
HCB_RELAY_URL=https://media.example.org
HCB_RELAY_INTERNAL_URL=http://127.0.0.1:8189
HCB_RELAY_KEY=<与中转一致的随机密钥>
HCB_RELAY_REQUIRED=1
```

浏览器地址要求 HTTPS，本机调试可用 HTTP 的 localhost 或 127.0.0.1。显式设置 `HCB_RELAY_REQUIRED=1` 后地址或密钥缺失会显示离线。若部署前希望老站继续直连，应同时保持这四个变量未设置。启用后在采集页查看中转在线状态、实时连接数、可用磁盘和备份队列。连接数及队列统计反映整个中转节点。

### 4. 选择远端存储

用运行中转服务的用户执行 `rclone config`，在独立配置文件中创建一个命名目标。密钥不进入比赛设置。示例三选一。

| 类型 | `HCB_RELAY_REMOTE` 示例 | 准备工作 |
| --- | --- | --- |
| S3 或兼容服务 | `s3contest:bucket/season` | 设置 endpoint、区域、桶和受限访问密钥。 |
| FTP | `ftpcontest:archive/season` | 先验证被动端口可达。优先选择 FTPS 或受保护网络。 |
| SMB | `smbcontest:share/season` | 配置服务地址、用户、域和共享名，确认有读写、列举和清理权限。 |

可将已挂载的目录作为备份目标。依赖系统挂载时先核对挂载点与实际卷身份，并将服务启动顺序绑定到挂载完成，防止掉盘后写入同名本地目录。每个中转实例使用独立的数据目录和备份前缀。远端配置不要在有待处理任务时切换。更换目标前需迁移既有对象和核验状态。

## 开赛验收与恢复

- **开赛前**用选手网络、监考网络和 OBS 机器分别打开一场测试赛。先测仅监考与权限撤销，再单独授权双路录制，提交一次，检查两路回放、时间轴拖动和测试报告。录制设置中运行存储测试，检查中转本地读写。远端另做复制、读回和删除测试。
- **盘算容量**时，按默认高清留档的目标码率，每队两路各 1.2 Mbps。500 队合计约需 1.2 Gbps 入口带宽和每小时 540 GB 本地空间。5 小时约 2.7 TB。还要加上传输开销、片段、重传、中转下行、远端复制和读回校验流量。按现场实际码率复算。可用空间和持续写入都需留余量。
- **中转进程中断**后拉起相同配置和数据卷。实时观看端重连，录制端在原有浏览器缓存允许的范围内重试。未确认的临时文件超过一小时会清理。实时会话依赖定期续租，长时间失联后服务端释放资源。
- **远端中断**时本地仍可保存和回放。恢复后检查待处理和失败数，必要时调整并发。队列在磁盘上保留，启动时会扫描漏排任务。复制完成仍保留本地文件，清理录像也会排队清理远端对象。审核清理范围后再确认。
- **整盘丢失**时先隔离原节点，保留或恢复 Hydro 的 MongoDB，再用原密钥、远端前缀和服务地址启动替换节点。回放时按数据库里的文件标识和 SHA-256 从远端取回。恢复后抽查不同队伍、时段和两条轨道。未复制完成的分片可能随原盘丢失。单机进程重启和人工节点切换都可能中断实时画面。
- **回退插件版本**前先保留 MongoDB、录像卷、队列和远端配置。旧插件无法解释中转录像路径。需要恢复到升级前的完整备份，或保留支持中转的插件环境供后续回放。

本地压力测试将设备在线、实时转发、录像写盘和协议恢复分项验收。现场完整验收还需在目标网络、磁盘和存储账户上按实际码率持续运行，确认待备份队列能清空。详细数据见[验收记录](verification.md#中转与监考)。

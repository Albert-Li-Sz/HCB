# HCB Relay 部署与运维

[办赛手册](README.md) · [安装脚本](../install-relay.sh) · [Compose 文件](video-relay.compose.yaml) · [验收记录](verification.md#中转与监考)

**只看实时画面可以不装 Relay。保存任何新录像都需要 Relay。** 一套 Relay 服务整个 Hydro 站点，管理员无需逐场选择线路。

| 站点状态 | 观看、导播、OBS、监考 | 全程留档、Reaction 片段、试录 |
| --- | --- | --- |
| 未接入 | WebRTC 直连 | 禁止录制 |
| 已接入且在线 | 统一经过 Relay | 按比赛授权保存 |
| 已接入但离线或配置损坏 | 等待重连，禁止自动直连 | 无法开始新录制，已有片段在浏览器缓存期限内重试 |

## 一场比赛怎么用

1. 在比赛工作台启用「实时画面采集」。需要上屏时再开启「直播导播与 OBS」。要保存素材时分别启用「全程录制」或「Reaction」。预设只负责开放功能入口。
2. 在「采集设备与录像 → 画质与网络 → 采集设置」设置用途。训练赛只需实时监考时，**先勾选仅监考，再启用采集**。选手页会显示用途和传输方式，仍需用户同意浏览器的共享请求。
3. 在获得实时监考权限的 HCB Desktop 按座位前缀筛选，选择屏幕或摄像头。每组支持 1、4、9、12 或 20 路，轮巡间隔可选 15、30、60、120 秒。网页只保留配置和状态。
4. 正式直播前核对「允许导播台和 OBS 使用采集画面」与「比赛中直播可用屏幕」。如果选手能看直播，应关闭赛中公开屏幕。导播台选中队伍，点「上屏」，在 OBS 浏览器源中核对实际画面。关闭赛中公开屏幕后，需等到比赛结束且解封才能展示屏幕。
5. 进入仅监考时，系统撤销两路公开画面、录像自检、全程留档和提交片段授权。已有录像仍只能在获得回放权限的 Desktop 查看。退出仅监考后，公开画面与录像继续关闭，须逐项重新授权。既有比赛的原始授权在首次升级时保留。

## 画面和录像分别怎么走

| 数据 | 路径与权限 |
| --- | --- |
| 实时画面 | Hydro 校验比赛、设备、观看者和封榜状态。中转按需接收每台设备每种画面的一路 WebRTC，分发给已授权窗口。没有观看者时关闭对应的实时上传。 |
| 录像分片 | 选手页向 Hydro 申请短期凭证，直接向中转上传 MP4 或 WebM。Hydro 在确认时再检查权限、机位归属、时间、用途和配额，登记分片与 SHA-256。即使没人在看，已授权的留档也会继续。 |
| 存储和回放 | 先保留本地副本。可异步复制到一个 rclone 目标，复制后读回并校验。获得回放授权的 Desktop 使用短期播放链接，支持拖动和分段读取。本地文件丢失、截断或内容损坏时尝试由远端恢复。旧录像继续使用原 Hydro 存储。 |
| 反应视频 | Relay 保存原片。Desktop 领取任务，合成并回传。仅经授权的成片可公开播放。 |

未接入时可以直连观看。站点一旦配置中转，启用采集的比赛会在保存或首次加载采集配置时把「必须中转」记到本场数据库。已接入的比赛遇到断线会重试，重启后即使丢失环境变量也会拒绝直连。同一站点的 Hydro 进程应共享同一个配置目录，文件更新后各进程会自动重新加载。中转按站点部署，域预设中不保存服务地址或密钥。

## 部署顺序

在 Relay 服务器准备 Python 3.9+、可用的 Docker Engine、支持 `up --wait` 的 Docker Compose、持久化磁盘和 HTTPS 域名。脚本只检查 Docker 和 Compose，缺少依赖时会退出。先运行 `docker info`、`docker compose version` 确认当前用户能操作 Docker。

从当前源码运行 `bash install-relay.sh`，或下载已上线的安装脚本。交互安装会先显示部署位置、端口和将修改的代理规则。确认前不会修改站点。

```bash
curl -fsSL https://raw.githubusercontent.com/Albert-Li-Sz/HCB/main/install-relay.sh -o install-relay.sh
bash install-relay.sh
```

正式版镜像为 `ghcr.io/albert-li-sz/hcb-relay:latest`，固定到本版可传 `--image ghcr.io/albert-li-sz/hcb-relay:v0.5.0`。开发版请在源码根目录先运行 `docker build -t hcb-relay:local video-relay`，再用 `bash install-relay.sh --image hcb-relay:local`。旧二进制不支持生成配对 Token。

离线部署时，将与服务器架构一致的归档传到节点，核对 SHA-256 后执行以下命令。示例是 Linux x86-64，ARM 节点请将两处 `amd64` 改为 `arm64`。脚本和 `scripts/`、`docs/` 请保留原目录结构。若分机使用内置 HTTPS，还需预先准备 `caddy:2-alpine`。

```bash
docker load -i HCB-Relay-0.5.0-linux-amd64.docker.tar.gz
bash install-relay.sh --image hcb-relay:0.5.0-amd64
```

### 同机部署

选择「同机」，填写 Hydro 对外地址和选手机可达的 IPv4 地址。脚本复用 Hydro 域名下的 `/relay`，通过本机回环地址访问管理接口。健康检查和 HTTPS 验证通过后，脚本会把连接配置写入 Hydro 运行账号的配置目录。进入 **系统管理 → HCB 视频中转** 确认在线，无需复制 Token。

```bash
bash install-relay.sh --yes --mode same --https auto \
  --hydro https://oj.example.org --ip 192.0.2.20 \
  --profile /home/hydro/.hydro --dir /opt/hcb-relay
```

示例地址和路径需替换。若用 root 操作 Caddy，务必指定实际运行账号的 `--profile`，多配置实例传入 `.hydro/profiles/<名称>`。文件 `hcb-relay.json` 只允许所属账号读写，包含长期凭据。

### 分机部署

先把媒体域名指向 Relay 主机。公网部署时，浏览器和 Hydro 均通过该域名访问。管理通信也可以单独使用内网 HTTPS 地址，需保证 Hydro 信任其证书并能解析域名。无需再填写端口和密钥。

```bash
bash install-relay.sh --yes --mode separate --https auto \
  --hydro https://oj.example.org --url https://media.example.org \
  --ip 192.0.2.30 --dir /opt/hcb-relay
bash install-relay.sh --token --dir /opt/hcb-relay
```

交互安装会直接生成 Token。无人值守安装后请在可信终端单独运行第二条命令，避免把 Token 留在部署日志。用系统管理员账号打开 **系统管理 → HCB 视频中转**，完成身份验证，粘贴 Token 并点击连接。配对码绑定 Hydro 站点，10 分钟内有效，使用一次后失效。连接成功后无需续期。失败时保留原配置，修复后生成新 Token。

内网管理可追加 `--management-url https://relay.intra.example.org`。只在内网访问的站点可直接给 `--url` 填写浏览器可达的内网域名。已有内网证书或内部 CA 时，先配置反向代理并选择 `--https external`。

### 打开节点状态页

同机部署时打开 `https://oj.example.org/relay/`，分机部署时打开 `https://media.example.org/`，将域名替换成自己的站点。页面可公开访问，展示 HTTP 检查结果和指向 Hydro 的管理入口。每 15 秒检查一次，只在当前页面保留最近 20 次结果，切到后台时暂停。

要核对实际视频与录像状态，请登录 Hydro，进入 **系统管理 → HCB 视频中转**。这里显示当前推流和观看连接数、进出流量、磁盘剩余与预留空间。已设置远端存储时，还会显示复制队列和失败次数。点击“刷新状态”可重新读取。正式比赛前仍需用测试设备验证画面和试录。

![节点状态页显示当前浏览器到中转的请求耗时及最近检查结果](images/manual/relay-status.png)

### HTTPS 和网络

| 模式 | 行为 |
| --- | --- |
| `--https auto` | 尝试识别可编辑的 Caddy 站点，预览差异，验证配置，备份后重新加载。分机未安装 Caddy 且 80、443 端口空闲时可启用 Compose 内的 Caddy |
| `--https manual` | 输出供手动配置的片段。遇到无法识别的站点也会保留现状并提供片段 |
| `--https external` | 使用已配置的 HTTPS 代理，验证通过后接入 |

无人值守需同时指定 `--yes` 和 `--https`。若要求手动处理会返回非零状态。可用 `--caddyfile` 指定现有 Caddyfile。确认系统服务加载该文件后再操作。脚本会核对容器健康、上传接口和同机 Hydro 首页。若修改后检查失败，尝试恢复原代理配置和服务。原 Caddyfile 备份位于安装目录内。

- 节点状态页需要转发 `/`、`/relay-status.js` 和 `/healthz`。旧版手动代理可单独补充这三条路径。同机时仅在 `/relay/` 下匹配，去掉前缀后转发，Hydro 首页保持原样。
- 浏览器传输视频使用 `/v1/upload` 和 `/v1/media`。同机入口在路径前加 `/relay`，转发时去掉前缀。保留 Authorization、Origin、Range 和 OPTIONS，允许至少 21 MiB 的请求。请勿记录含票据的完整播放 URL。
- 分机管理地址还应转发 `/v1/pair`、`/v1/control`、`/v1/status`、`/v1/seal`、`/v1/delete`、`/v1/probe`。仅经 HTTPS 提供，管理请求需认证。宿主机的 HTTP 端口 8189 默认绑定回环地址，勿将其直接暴露到公网。
- 向选手机、导播机和监考机放行 UDP 8190，NAT 映射保持端口一致。HTTPS 成功无法证明 WebRTC 可达，请在实际网络核对两路画面。实时画面采用 VP8，音频采用 Opus，节点不做实时转码。

### 状态检查与升级

在安装目录执行 `docker compose ps`、`docker compose logs --tail 50 relay` 和 `curl -fsS http://127.0.0.1:8189/healthz`。更新前备份 `.env`、配置目录和录像卷，保留原目录和 Compose 项目名。再次运行安装脚本，选择原模式、代理和地址。默认镜像会重新拉取。不要使用 `docker compose down -v` 删除录像卷。

### 手动运行和旧站环境变量

已有站点可以沿用原环境变量。新版优先读取配对后的配置文件。手动部署可在源码目录运行 `cd video-relay && go build -o hydro-video-relay .`。以非特权账号运行并持久化下列配置。Docker 镜像已包含 rclone。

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

生成分机 Token 还需配置 `HCB_RELAY_URL` 和可选的 `HCB_RELAY_INTERNAL_URL`，均为可信 HTTPS 地址。使用与服务相同的用户、环境及临时目录运行 `./hydro-video-relay token`。只在未使用配对文件的兼容环境中手动配置 Hydro。

将以下变量放到 Hydro 服务的启动环境，再统一重启所有进程。控制接口包括 `/v1/control`、`/v1/seal`、`/v1/delete`、`/v1/probe` 和 `/v1/status`，仅供服务端访问。

```dotenv
HCB_RELAY_URL=https://media.example.org
HCB_RELAY_INTERNAL_URL=http://127.0.0.1:8189
HCB_RELAY_KEY=<与中转一致的随机密钥>
HCB_RELAY_REQUIRED=1
```

浏览器地址要求 HTTPS，本机调试可用 HTTP 的 localhost 或 127.0.0.1。显式设置 `HCB_RELAY_REQUIRED=1` 后地址或密钥缺失会显示离线。若部署前希望老站继续直连，应同时保持这四个变量未设置。启用后在采集页查看中转在线状态、实时连接数、可用磁盘和备份队列。连接数及队列统计反映整个中转节点。

## 选择远端存储

Compose 安装时把 rclone 配置放在安装目录下的 `config/rclone.conf`，仅赋予容器用户 UID 10001 必要读取权限。在 `.env` 中设置 `HCB_RELAY_REMOTE`，再运行 `docker compose up -d`。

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

## 回放和并发写入的资源占用

- Relay 在接收录像时将零散的网络数据合并为 128 KiB 的写入。空闲写入缓冲区最多保留 64 个，约 8 MiB。并发上传中的活动缓冲区另计。录像落盘、SHA-256、封存授权和远端读回校验均保留。
- 封存、重试和复制到远端之前都会重新检查文件大小和 SHA-256。恢复时以已知摘要和授权大小为准，拒绝损坏或超长的副本。删除任务会同时清理暂存和已封存的分片。队列标记损坏或无法读取时，Relay 暂停对应分片的回放和封存，请检查录像卷的权限、磁盘状态和任务日志。
- 拖动进度条触发带摘要的 HTTP Range 请求。首次读取时，Relay 校验整个分段，再把校验通过的内容留在内存中，供后续跳转使用。每次请求仍须通过播放授权。缓存最多 64 MiB、128 份，单份最长复用 30 秒。活动读取计入预算。缓存已满且无法淘汰时，改用流式校验。完整文件请求和无摘要的历史录像不走这条缓存路径。
- 回放提速主要影响同一分段的重复跳转。第一次打开、跨分段跳转、远端恢复及公网传输都要另测。缓存容量与写入缓冲区并非整个进程的内存上限。

可用 `pnpm test:relay:load` 在隔离的场地测试机压测。默认会在临时目录写入约 9 GB 数据，另需预留校验和系统空间。单独复测重复跳转可在 `video-relay` 下运行 `go test -run '^$' -bench '^BenchmarkVerifiedRange$' -count 3`。

# 部署 HCB Relay

Relay 负责转发视频和保存录像，每台都要与 Hydro 配对。一个站点可以接入多台，每场比赛选择一台。只需实时观看时可直连。**一旦要录制，包括试录、全程录像或 Reaction 片段，就要先接入 Relay。**

> [!NOTE]
> 升级时请配套更新插件、安装器、代理规则和镜像。使用多个节点时，逐台核对比赛分配、试录和回放。

主备中转和赛中接管见[办赛工作台](operations.md#处理节点故障)。

## 内网手工配置

RC8 的封闭赛场可以手工配置私网 IPv4 媒体地址。在 Hydro 进程设置以下两项，重启后检查中转连通性。

```bash
HCB_RELAY_ALLOW_LAN_HTTP=1
HCB_RELAY_URL=http://10.10.0.9:8189
```

在 Hydro 和 Relay 分别保存同一个至少 32 字符的随机 `HCB_RELAY_KEY`。Relay 设置 `HCB_RELAY_ORIGIN` 为 Hydro 的协议、主机和端口，`HCB_RELAY_ADDR` 为内网监听地址。Relay 进程不要配置管理面板的 `HCB_RELAY_URL`。密钥仅放在服务器上。

HTTP 流量未经 TLS 加密。此开关仅允许直接填写私网 IPv4。管理面板、Token 配对和跨网部署继续使用 HTTPS。浏览器的采集权限和混合内容限制仍然适用。

## 安装前准备

准备 Python 3.9 以上、Docker Engine、支持 `up --wait` 的 Docker Compose、可持久化的磁盘和 HTTPS 域名。脚本只检查 Docker 环境。用计划运行安装器的账号检查依赖。

```bash
python3 --version
docker info
docker compose version
docker compose up --help | grep -- --wait
```

确保选手机、导播机、监考机能访问 HTTPS 地址和 UDP 8190。经过 NAT 时保持 UDP 端口一致。默认管理端口 8189 只绑定本机回环地址，不要直接对公网开放。

## 运行安装向导

在计划运行中转的 Linux 主机执行。

```bash
curl -fsSL https://raw.githubusercontent.com/Albert-Li-Sz/HCB/main/install-relay.sh -o install-relay.sh &&
  bash install-relay.sh
```

向导会检查环境，展示部署位置和代理改动。确认 Hydro 站点、媒体域名、IP、数据目录和 HTTPS 配置都正确后再继续。从源码试用新版时，在仓库根目录执行 `docker build -t hcb-relay:local video-relay` 和 `bash install-relay.sh --image hcb-relay:local`。

## 固定镜像版本

首次安装默认使用稳定版镜像。要固定使用 [V0.8.1](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.8.1)，先[更新插件](install.md#版本升级)，再用安装脚本指定镜像。已有节点请避开录制时段，保留原数据目录和配对信息。

```bash
bash install-relay.sh --image ghcr.io/albert-li-sz/hcb-relay:v0.8.1
```

同一录像分片同时只允许一次上传。遇到 409 先检查上次上传是否成功，遇到 429 请错开重试。经反向代理或多人共用公网出口时，赛前请用实际网络试录并核对[上传限额和代理配置](https://github.com/Albert-Li-Sz/HCB/blob/v0.8.1/docs/relay.md)。

### 离线导入镜像

从 [V0.8.1 发行页](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.8.1) 下载源代码、[校验文件](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/SHA256SUMS)和对应服务器的镜像。运行 `uname -m`，输出 `x86_64` 选 [amd64](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-Relay-0.8.1-linux-amd64.docker.tar.gz)，输出 `aarch64` 选 [arm64](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.8.1/HCB-Relay-0.8.1-linux-arm64.docker.tar.gz)。

把镜像和校验文件放到解压后的源码根目录，保留 `scripts/` 和 `docs/`。分机使用内置 HTTPS 时，还需提前导入 `caddy:2-alpine`。以下示例适用于 x86_64，ARM64 主机把首行改为 `arch=arm64`。

```bash
arch=amd64
image="HCB-Relay-0.8.1-linux-${arch}.docker.tar.gz"
awk -v file="$image" '$2 == file' SHA256SUMS | sha256sum -c - &&
  docker load -i "$image" &&
  bash install-relay.sh --image "hcb-relay:0.8.1-${arch}"
```

## 与 Hydro 同机

1. 选择同机。填写 Hydro 对外地址和选手网络可达的 IPv4 地址，复用站点的 `/relay/` 路径。
2. 核对 Hydro 运行账号的配置目录。若用 root 管理代理，仍需指向运行 Hydro 的账号目录，例如 `/home/hydro/.hydro`。
3. 安装器验证成功后给出一次性 Token。按下方步骤配对。

## 分机部署

将媒体域名指向 Relay 主机，选择分机。填写 Hydro 地址、媒体 HTTPS 地址和可达 IP。
## 配对每台节点

1. 在安装完成的终端取得一次性 Token。无人值守模式从安装目录的 `pairing.token` 读取。由系统管理员打开 Hydro 的 **系统管理 → HCB 视频中转**，验证身份后填写节点名称，粘贴并配对。
2. Token 限定目标 Hydro 站点，十分钟内可用一次。过期时在可信终端重新生成。下面的目录需换成实际安装路径。

```bash
bash install-relay.sh --token --dir /opt/hcb-relay
```

可通过公网连接，也可以用 `--management-url` 指定独立的内网 HTTPS 管理地址。确保 Hydro 能解析域名并信任证书，选手能访问媒体地址。不要把 Token 放在聊天记录或工单中。

## 为比赛指定节点

比赛管理员打开本场 **采集设备与录像 → 本场节点**，有多个节点时点 **切换节点**。第一台是默认节点。赛中切换会让本场设备短暂重连，目标离线时保留原线路。以前录下的文件仍在原节点，请保留它以便回放。

## 管理单台服务器

配对成功后，系统管理员在 Hydro 中点 **管理节点**，授权后浏览器回到本机中转网址。可查看 CPU、内存、上下行曲线、每场比赛的流量和录像占用，查找视频流，管理配对码和[远端副本](recording.md)。比赛管理员没有节点管理权限。

升级手动代理时，媒体入口还需转发 `/admin/*`，分机管理入口需转发 `/v1/authorize`。同机的媒体入口保留 `/relay/` 前缀并在代理转发时去掉。Relay 需能访问 Hydro 的 `/hcb-relay/session`。

## 验证传输

进入安装目录执行下列检查。使用自定义管理端口时同步替换 8189。

```bash
docker compose ps
curl -fsS http://127.0.0.1:8189/healthz
docker compose logs --tail 50 relay
```

![Relay 状态页上的连接检查和最近响应时间](../../images/manual/relay-status.png)

**网络诊断** 可检查 Hydro 的响应、UDP 监听、磁盘和当前浏览器的双向传输速度。视频传输还要在比赛网络测试。用测试队授权共享，打开 Desktop 同时检查摄像头和屏幕，再按需[验证试录和回放](recording.md)。

> [!NOTE]
HCB Plugin 2.7.1 会在心跳请求失败后，每隔 250 毫秒复查一次，最多连续复查 5 次。中转确认会话已丢失后，监看页会自动重连。同一中转的观众共用探测，原有主备接管条件保持不变。

> 已接入的比赛在中转断线时等待恢复。不要通过删除配置尝试回退直连。详细反向代理、离线镜像和恢复步骤见 [Relay 运维手册](https://github.com/Albert-Li-Sz/HCB/blob/v0.8.1/docs/relay.md)。

# 部署 HCB Relay

Relay 负责转发视频和保存录像，按 Hydro 站点接入一次。只需实时观看时可直连。**一旦要录制，包括试录、全程录像或 Reaction 片段，就要先接入 Relay。**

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

向导会检查环境，展示部署位置和代理改动。确认 Hydro 站点、媒体域名、IP、数据目录和 HTTPS 配置都正确后再继续。需要锁定本版时，用 `bash install-relay.sh --image ghcr.io/albert-li-sz/hcb-relay:v0.5.0` 启动向导。

## 与 Hydro 同机

1. 选择同机。填写 Hydro 对外地址和选手网络可达的 IPv4 地址，复用站点的 `/relay/` 路径。
2. 核对 Hydro 运行账号的配置目录。若用 root 管理代理，仍需指向运行 Hydro 的账号目录，例如 `/home/hydro/.hydro`。
3. 验证成功后安装器自动写入连接信息。进入 **系统管理 → HCB 视频中转** 确认在线，无需手动输入 Token。

## 分机部署与 Token

1. 将媒体域名指向 Relay 主机，选择分机。填写 Hydro 地址、媒体 HTTPS 地址和可达 IP。
2. 在安装完成的终端取得一次性 Token。由系统管理员打开 Hydro 的 **系统管理 → HCB 视频中转**，验证身份后粘贴并连接。
3. Token 限定目标 Hydro 站点，十分钟内可用一次。过期时在可信终端重新生成。下面的目录需换成实际安装路径。

```bash
bash install-relay.sh --token --dir /opt/hcb-relay
```

可通过公网连接，也可以用 `--management-url` 指定独立的内网 HTTPS 管理地址。确保 Hydro 能解析域名并信任证书，选手能访问媒体地址。不要把 Token 放在聊天记录或工单中。

## 验证传输

进入安装目录执行下列检查。使用自定义管理端口时同步替换 8189。

```bash
docker compose ps
curl -fsS http://127.0.0.1:8189/healthz
docker compose logs --tail 50 relay
```

![Relay 状态页上的连接检查和最近响应时间](../../images/manual/relay-status.png)

节点页可验证 HTTP 响应，视频传输还要在比赛网络测试。用测试队授权共享，打开 Desktop 同时检查摄像头和屏幕，再按需[验证试录和回放](recording.md)。

> [!NOTE]
> 已接入的比赛在中转断线时等待恢复。不要通过删除配置尝试回退直连。详细反向代理、离线镜像和恢复步骤见 [Relay 运维手册](https://github.com/Albert-Li-Sz/HCB/blob/v0.5.0/docs/relay.md)。

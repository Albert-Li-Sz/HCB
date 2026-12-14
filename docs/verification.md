# HCB 验证记录

[办赛手册](README.md) · [GitHub Actions](https://github.com/Albert-Li-Sz/HCB/actions/workflows/ci.yml) · [旧插件验收记录](archive/plugin/verification.md)

## 当前开发版

| 检查项 | 覆盖范围 |
| --- | --- |
| 安装与恢复 | 在隔离的 Hydro 5.1.0 中从插件 2.2.1 升级至 2.2.2，加载插件后回滚并卸载，核对新增数据库记录仍在。用独立 PM2 管理两条测试进程，验证自动重启和逐实例检查 |
| 备份和异常 | 校验发行包被替换、备份失败、注册失败和重启失败。用 MongoDB 核对集合前缀、集合映射、旧设置筛选和二进制素材 |
| 录像与监考 | 无中转时拒绝试录。中转模式下强制结束进程后恢复播放，断网后补传。仅监考时禁止公开画面和录像 |
| 同机与分机 | 隔离 Compose 项目验证容器健康、TLS 上传与回放入口、Token 单次使用、同机自动注册和密钥保持。Caddy 配置用真实解析器验证，代理回滚用模拟故障验证 |
| 桌面更新 | 用临时 Ed25519 密钥检查双通道清单、旧 Mac 提示、Windows 归档和篡改拒绝。在 macOS 上检查原生窗口、任务限制、DMG 签名及内置打印服务 |
| 发布格式 | `pnpm check:releases` 检查发行说明。发布工作流还会核对 GitHub 标题和正文 |

本地测试使用合成画面、隔离数据库和测试证书。生产站点的 HTTPS 签发、真实设备、跨网段传输、Windows 安装以及正式签名更新仍需在发布环境复核。不同版本的容量数据不能直接作为新站点的承载承诺。

```bash
pnpm lint && pnpm build && pnpm typecheck
pnpm test && pnpm test:clients && pnpm test:ui
pnpm test:desktop
node --test desktop/scripts/manifest.test.mjs
pnpm check:releases
docker build -t hcb-relay:ci video-relay
python3 -B scripts/check-relay-install.py
```

在空闲的隔离主机执行 Compose 测试。测试需要 TCP 8189、UDP 8190 和 OpenSSL，结束后清理自己的容器及测试卷。

## V0.2.1

| 验证对象 | 结果 |
| --- | --- |
| Hydro 插件 2.2.1 | 在隔离的 Hydro 5.1.0 和 MongoDB 中，从 2.2.0 安装包升级，检查插件备份、唯一注册、授权、撤权、导出和滚榜控制。 |
| 自动化检查 | [本次功能提交的 11 项检查](https://github.com/Albert-Li-Sz/HCB/actions/runs/49291994330)通过。本地运行 626 项测试、第三方客户端回归、215 个页面视图及主要交互。 |
| HCB Desktop | macOS 通过 9 项原生测试和 1 套应用操作流程。验证 PKG 与更新包中的程序一致，校验 DMG。Windows x64 由 CI 构建并检查配套后台，另校验安装包和便携 ZIP。 |
| 现场条件 | 自动化测试不覆盖场地的真实打印机、热敏纸宽、投影设备和网络。赛前应试打、演练投放和撤权，并在目标设备上核对 OBS 成片。 |

## 中转与监考

以下是配套中转实现的分项测试。信令、视频分片和浏览器监看分别验证。500 队同时在线双路真实采集仍需在目标环境验收。

以下为 2026-12-14 在 Apple M4、macOS 本地回环网络的开发验收。Chrome 使用合成采集源，自动测试使用独立服务、临时磁盘和隔离的 MongoDB 8.0。测试账号和数据不连接正式比赛。

| 场景 | 观测结果 |
| --- | --- |
| 500 队信令 | 500 个独立 WebSocket 分批连接，均报告屏幕和摄像头。管理端连续 20 次看到全部在线设备，包含一次状态续报。连接 P95 为 7 ms，列表请求 P95 为 19 ms。预览服务使用内存数据。 |
| 双路留档和实时转发 | 500 队 × 2 路，每路一段 60 秒 720p、24 fps、目标 1.2 Mbps 的 MP4。48 并发，9,023,622,000 字节，33.17 秒写完，259.4 MiB/s，P50 1.55 秒，P95 2.08 秒，P99 2.25 秒。1,000 个分片逐个校验通过。同期 20 路 WebRTC，60 秒收到 144,000/144,000 个有效负载包。 |
| 短片高并发 | 1,000 个约 5 秒的测试视频分片，48 并发，1,266,220,000 字节。19.07 秒完成写入，63.3 MiB/s，P95 1.34 秒。同期 20 路视频 30 秒收齐 72,000 个包。 |
| 20 路全屏 | 在同一 Chrome 实例中启动 20 个不同设备的采集页，每页报告屏幕和摄像头两种来源。一个管理页同时解码 20 路合成摄像头，1920×1080 全屏下 5 列 4 行均在视口内。全部关闭后中转发布会话归零。 |
| 多路实时监看 | 独立 50 路发布、50 路接收，10 秒收到 60,000/60,000 个有效负载包。单路分发到 12 个播放端收到 14,400/14,400。通过 WebRTC 传输合成 RTP，另用 Chrome 验证画面解码。 |
| 选手上行 | 同一台 Chrome 模拟摄像头，640×360、15 fps，每轮 12 个播放端同时解码，稳定后采样约 10 秒。直连三轮视频 RTP 上行分别为 1,965、1,959、1,959 kbps，中转为 163、166、164 kbps。中位数下降约 91.6%，发布连接从 12 条变为 1 条。该指标不含音频、协议开销、录像上传或中转下行。 |
| 直播和撤权 | 从 ICPC Live 导播台上屏，Chrome 打开真实 OBS 浏览器源地址并解码。进入仅监考后，该源失去权限，管理页仍可轮巡。退出仅监考后检查摄像头和屏幕均未自动公开。 |
| 故障恢复 | 强制停止中转进程，1 秒后在原地址和原数据卷重启，两个窗口恢复并继续播放。末轮约 12.7 秒，测试上限 30 秒。另测采集端离线后补传、摄像头缺失和编码器异常。 |
| 存储 | 本机 rclone S3 兼容服务、FTP 服务及 Samba 容器分别执行备份中断、重启续传、完整读回、错误散列拒绝、空盘恢复、同长度损坏恢复和远端清理。Docker 镜像与 Compose 试运行通过，非特权容器完成 50 MiB 读写。 |
| 权限与登记 | 使用生产采集处理代码、真实 MongoDB 和 Go 中转。确认前撤销授权会拒绝请求，重复确认只存一份，Range 回放正确，删除后链接失效，移除环境变量后禁止回退直连。 |

**复测步骤**需要 Node.js 22+、pnpm、Go 1.24+、Chrome、FFmpeg 及可用的 libx264 编码器。协议测试另需 Python、rclone 和 Docker。在仓库根目录运行，先确认临时目录能容纳至少 12 GiB 数据。

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm test:relay
python3 scripts/check-relay-storage.py
pnpm test:relay:load

out=$(mktemp -d)
(cd video-relay && go build -mod=readonly -o "$out/relay" .)
export XCPCIO_PREVIEW_STUN=0
UI_SMOKE=uplink pnpm test:ui
export HCB_RELAY_TEST_BIN="$out/relay"
UI_SMOKE=uplink pnpm test:ui
UI_SMOKE=relay-obs pnpm test:ui
UI_SMOKE=relay-grid pnpm test:ui
UI_SMOKE=recording pnpm test:ui
```

负载测试可用 `HCB_RELAY_TEAMS`、`HCB_RELAY_PUBLISHERS`、`HCB_RELAY_CONCURRENCY`、`HCB_RELAY_SECONDS` 和 `HCB_LOAD_FILE` 调整。测试文件必须为 MP4 且小于等于 20 MiB。脚本先测信令，再在同一台机器的两个隔离进程里同时测实时媒体和 HTTP 分片，使用同一份录制样本、不同分片 ID。默认通过条件如下。

- 全部设备在线，连接 P95 不超过 3 秒，管理页数据请求 P95 不超过 1.5 秒。
- 20 路均建立，媒体包总送达率至少 99%，单路至少 95%，到期清理所有会话。
- 1,000 个分片在 60 秒内完成上传和落盘，P95 不超过 3 秒，每个文件的 SHA-256 与样本一致。

以上阈值只用于本地回归。正式场地仍应使用真实的 500 台双路采集设备、20 路观看、实际比赛时长和目标远端存储进行联调。检查带宽、丢帧、磁盘余量、队列下降速度、失联和补传、现场 OBS 渲染，以及原节点故障时切换到备用节点的时间。上行实测不能外推为整站性能倍数。

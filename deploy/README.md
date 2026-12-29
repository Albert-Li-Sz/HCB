# HCB Deploy 场馆批量装机

在有线装机网中，用 PXE 把赛机启动到设备队列。工作人员核对硬盘、镜像、IP 和座位，在 Deploy 审批写盘，在 Desktop 接收并管理 Agent。安装后的选手机使用 Agent 和 Firefox。

[V0.9.0 发行包](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.9.0)包含 Linux x86-64 装机工具和 Apple 芯片 Mac 本地演练包。Ubuntu 竞赛 ISO 由主办方本地保管，构建脚本不会下载或发布镜像。

![从一台样机登记开始，依次核对批次、授权、安装和首启验收](../docs/images/manual/guide-deploy-overview.png)

**V0.10.0-rc.1 开发版**　批准批次前，检查设备的可用内存缺口和[预计传输时间](../docs/site/pages/deploy-batch.md#预估带宽和授权期限)。为 HTTP 补传设置总带宽，留出比赛服务需要的余量。Desktop 的[办赛中心](../docs/site/pages/center.md)可查看刚同步的摘要，写盘仍在 Deploy 审批。

## 先在本机演练

解压 HCB-Deploy-0.9.0-macos-arm64-demo.zip 后，Apple 芯片 Mac 可双击「演练 / 启动演练.command」。在打开的浏览器中粘贴终端里的临时口令，退出时按 `Ctrl+C`。这个入口只运行管理端的演练服务。赛机 Agent 仍只支持 Linux 和 Windows。

准备 Go 1.23 或更高版本，从仓库根目录运行。演示只在回环地址监听，使用内存中的模拟数据，无需网卡启动文件、管理员权限或真实镜像。

```bash
cd deploy
go run ./cmd/hcb-deploy demo --count 800
```

1. 在本机浏览器打开 `http://127.0.0.1:8090`，用终端显示的临时管理密钥登录。投屏时可给命令追加 `--key-file` 和受保护目录下的新文件路径，让密钥写入文件。
2. 在「设备队列」找两台待编组机器，记录设备编号与硬盘序列号。在「安装批次」创建草稿，先试「按登记顺序分配」，勾选机器后点「加入批次」。
3. 选盘并预览，核对主机名与 IP 后加入草稿。在**演示环境**审核并授权，观察分发、校验和首次启动状态。按 `Ctrl+C` 退出，演练数据随进程清空。

![在模拟设备队列中使用筛选和详情核对机器，进入安装批次](../docs/images/manual/guide-deploy-queue.png)

要从源码重建上述演练包，可在仓库根目录执行以下命令。生成的程序可在 Apple 芯片 Mac 上运行。只需把整个「演练」文件夹交给操作人员，保留 `bin` 子目录。

```bash
mkdir -p dist/演练/bin
(cd deploy && GOOS=darwin GOARCH=arm64 CGO_ENABLED=0 go build -trimpath -buildvcs=false -ldflags="-s -w" -o ../dist/演练/bin/hcb-deploy ./cmd/hcb-deploy)
cp scripts/launch-deploy-demo.command dist/演练/启动演练.command
cp LICENSE dist/演练/
```

## 准备 Linux 工具包

预编译包的校验与解压见[批量装机手册](../docs/site/pages/deploy.md#在本机演练)。也可以从仓库根目录自行构建，需要 Bash、Go 和 Python 3。示例目录须为空且可写，生成的是 Linux x86-64 程序。在目标 Linux 主机上复核摘要，保留整套文件的目录结构。

```bash
./scripts/build-deploy.sh /srv/hcb
cd /srv/hcb
sha256sum -c SHA256SUMS
export PATH="$PWD/bin:$PATH"
```

| 入口 | 用途 |
| --- | --- |
| `hcb-deploy` | 演练、初始化私有数据目录、托管控制台与安装文件 |
| `hcb-boot` | 从原始 ISO 制作启动文件，在赛机的启动环境中登记并执行安装 |
| `hcb-bootnet` | 校验地址池和加载器，生成 dnsmasq 配置与 TFTP 目录，需另行启用服务 |
| `hcb-image` | 枚举磁盘，制作并检查同规格机房用的 `.hcbimg` |
| `hcb-provision` | 安装时写入逐机配置，首次启动检查，维护时封存母盘或切换比赛 |
| `hcb-agent` | 由配套的 `scripts/install-contest-agent.py` 安装，负责座位绑定、候赛和比赛入口 |

## 从样机到整场

建议先用一台已备份的样机跑完整流程，然后按机型和交换机分批。下面三篇手册共用 800 台场馆示例，控制器为 `10.20.0.2/21`，Hydro 为 `10.20.0.3`。

1. [批量装机与引导](../docs/site/pages/deploy.md)　用本地 ICPC Ubuntu 24.04.5 amd64 ISO 制作引导，启动控制器。在已有 DHCP 的机房选择 ProxyDHCP。确认赛机出现在「待编组」时再继续。
2. [镜像分发与地址分配](../docs/site/pages/deploy-batch.md)　选择 ISO 或母盘镜像、单播或多播。预览地址和目标盘后保留草稿。选择「Agent 选座后分配」时，整批都要先在 Desktop 获得邀请。
3. [配机与首次启动](../docs/site/pages/deploy-handoff.md)　核对邀请、在 Deploy 单独授权安装，再验证上报地址、队伍、Firefox、`submit` 和 `printfile`。遇到失败，按写盘许可状态决定重试、重新引导或换机。

> [!WARNING]
> 真实环境的安装授权适用于整个草稿，会允许清空所选目标盘。暂停或取消不能撤回已领取的写盘许可。操作前核对磁盘序列号和可恢复的备份，停服后妥善备份控制器私有数据目录。

## 本地检查

修改装机代码后，从仓库根目录运行控制器和浏览器测试。最后一项使用 Python 3 和本机的 `mongod` 启动临时数据库，也可以设置 `HCB_MONGOD` 指定可执行文件。真实 Hydro、Desktop 后台和 Agent 控制器在回环网络内完成授权、撤回与座位绑定。

```bash
pnpm test:deploy
pnpm test:deploy:ui
pnpm test:deploy:chain
```

![虚拟机已收到临时地址、引导脚本、内核与启动环境](../docs/images/manual/guide-boot-ipxe.png)

需要验证引导和安装时，按[隔离虚拟机脚本](boot/testdata/qemu-smoke.sh)准备本地工具和原始 ISO。先试低内存拒绝和微型安装探针。完整试装只在具备至少 20 GiB 容器可用内存和 48 GiB 剩余存储的测试机上选择 `full`。Linux x86-64 主机支持使用 `HCB_TEST_KVM=1` 加速。虚拟机只挂载新建的临时磁盘，原始 ISO 只读。

完整试装默认使用 BIOS。要验证 UEFI，在工具容器中准备 OVMF，在宿主机指定 Ubuntu 的 x86-64 iPXE 文件。示例假定已按脚本说明设置 `HCB_PXE_ISOLATED_TEST=1`、`HCB_TEST_ISO` 和 `HCB_TEST_TOOLS`。下面命令在同一台测试机依次执行，截屏目录必须尚不存在。

```bash
export HCB_TEST_KVM=1
mkdir -p test-output
HCB_TEST_SCREENSHOTS="$PWD/test-output/boot-bios" bash deploy/boot/testdata/qemu-smoke.sh full
HCB_TEST_SCREENSHOTS="$PWD/test-output/boot-uefi" HCB_TEST_UEFI=1 \
  HCB_TEST_IPXE="$(realpath /usr/lib/ipxe/ipxe.efi)" bash deploy/boot/testdata/qemu-smoke.sh full
```

脚本在虚拟机里输入 `A1` 并按回车，确认收到绑定请求后才放行。Firefox 自动启动并向隔离的测试站点提交一次性测试票。查看目录里的 `desktop.png`、`waiting.png` 和 `entry.png`，并检查记录中是否依次出现 `HCB_AGENT_CONNECTED`、`HCB_ROOM_BOUND`、`HCB_BROWSER_TICKET` 和 `HCB_QEMU_PASS full`。现场登录另用测试队伍在真实比赛站点核验。

验收时另在目标机型核对 UEFI 引导、多播、网卡切换和首启报告。[验收边界](../docs/verification.md) · [性能测量](../docs/performance.md)

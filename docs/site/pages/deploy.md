# 批量装机与引导

在隔离网内用 PXE 启动 Ubuntu 赛机，先让一台机器出现在设备队列里，再决定是否清盘安装。

**适用范围**　HCB Deploy 0.9.0 适用于 Linux x86-64 装机服务器。本页使用主办方自行保管的 ICPC Ubuntu 24.04.5 amd64 原始 ISO。选手机运行 Agent 和 Firefox，工作人员用 Desktop 管理。已有可用系统时，可以直接[安装 Agent](agent.md)。只有少数机器需要重装时，也可用 [Ubuntu 安装盘](contest-image.md)。

![赛机从网络引导到核对目标盘、安装和放行的六个步骤](../../images/manual/guide-deploy-overview.png)

## 在本机演练

从 [V0.9.0 发行页](https://github.com/Albert-Li-Sz/HCB/releases/tag/v0.9.0)下载所需套件和 [SHA256SUMS](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0/SHA256SUMS)，保存到同一空目录。只校验本次取得的文件，核对输出中的文件名和 `OK`。

**Apple 芯片 Mac**　[下载管理端演练包](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0/HCB-Deploy-0.9.0-macos-arm64-demo.zip)。该包仅供本机模拟，未经 Apple 公证。校验成功后解压，在「演练」文件夹中双击「启动演练.command」，把终端里的临时口令粘贴到本机浏览器。若电脑限制运行，交由管理员审核。

```bash
grep '  HCB-Deploy-0\.9\.0-macos-arm64-demo\.zip$' SHA256SUMS | shasum -a 256 -c -
```

**Linux x86-64**　[下载装机工具包](https://github.com/Albert-Li-Sz/HCB/releases/download/v0.9.0/HCB-Deploy-0.9.0-linux-amd64.tar.gz)。先在普通用户可写的空目录演练。下面使用 `/srv/hcb`，可由管理员预先创建并授予操作员写入权限。

```bash
grep '  HCB-Deploy-0\.9\.0-linux-amd64\.tar\.gz$' SHA256SUMS | sha256sum -c - &&
  mkdir -p /srv/hcb &&
  tar -xzf HCB-Deploy-0.9.0-linux-amd64.tar.gz --keep-old-files --strip-components=1 -C /srv/hcb &&
  cd /srv/hcb &&
  sha256sum -c SHA256SUMS &&
  export PATH="$PWD/bin:$PATH" &&
  hcb-deploy demo --count 800
```

**从源码构建**　准备 Bash、Python 3、Go 1.23 或更高版本。在仓库根目录运行以下命令，构建到同样的空目录。

```bash
./scripts/build-deploy.sh /srv/hcb
cd /srv/hcb
sha256sum -c SHA256SUMS
export PATH="$PWD/bin:$PATH"
hcb-deploy demo --count 800
```

在本机打开 `http://127.0.0.1:8090`，使用终端给出的临时管理密钥登录。试着在「设备队列」选两台虚拟机器，创建草稿、预览地址、核对磁盘，再观察安装状态。演示只用内存中的模拟设备，退出后清空。用 `Ctrl+C` 停止演示，给正式服务让出端口。

![从 800 台模拟设备中查找待编组样机，核对硬件清单后新建批次](../../images/manual/guide-deploy-queue.png)

## 划分装机网段

示例使用一块名为 `eno1` 的有线网卡。请先核对网卡名、VLAN 和现场地址规划，预留备用机容量。**同一网段只允许一个服务分配地址。** 机房已有 DHCP 时，交给原服务发租约，装机主机只补充启动信息。

![固定基础设施地址，为引导和赛时各划一段互不重叠的地址](../../images/manual/guide-deploy-network.png)

| 用途 | 800 台示例 |
| --- | --- |
| 子网与网关 | `10.20.0.0/21`，网关 `10.20.0.1` |
| 装机控制器与 Hydro | `10.20.0.2` 和 `10.20.0.3` |
| 临时 DHCP 租约 | `10.20.0.100` 至 `10.20.3.240`，共 909 个 |
| 正式静态地址 | `10.20.4.1` 至 `10.20.7.240`，共 1008 个 |

在交换机上把装机网与观众、办公和公网隔开。多播在同一二层网络内分发，先验证交换机能将流量送到加入组的端口。跨楼层有不同 VLAN 时，分别准备引导服务和多播批次，或使用 HTTP 单播。

**分时上电。** 生成的 dnsmasq 配置允许同时进行 256 个 TFTP 传输。800 台机器可先按交换机分成四组，每组约 200 台。等前一组进入「待编组」再启动下一组。TFTP 只负责加载器，后续可按分区另组安装批次。

## 制作网络启动文件

准备 `xorriso`、`dnsmasq` 和本地可信 iPXE 加载器。后续命令都在 `/srv/hcb` 运行。把核对过发布方摘要的原始 ISO 放成 `contest.iso`，使用普通文件，保留原件。以下命令读取原始系统中的内核和启动环境，向新目录写入 `vmlinuz`、`initrd` 和 `boot.json`，不会改写 ISO。

```bash
hcb-boot prepare --iso ./contest.iso --dir ./boot \
  --boot ./bin/hcb-boot --provision ./bin/hcb-provision \
  --agent ./bin/hcb-agent --installer ./scripts/install-contest-agent.py
```

输出的 SHA-256 应与原件一致。遇到来源不匹配，检查镜像安装源是否为 `icpc-ubuntu-desktop`。更换 ISO、Agent 或初始化工具时，指定另一个新目录重新制作，启动服务时同步改用该目录。启动文件可被装机网内的机器读取，切勿向其中放入私钥、管理员口令或队伍账号。

## 启动控制器

第一次使用时创建独立数据目录。已有部署记录时跳过初始化，继续使用原目录。

```bash
hcb-deploy init --data ./data
```

初始化会在终端显示管理员口令。避免投屏，保管好 `data/admin.key`。运行中的控制器会记录设备、地址和已领取的写盘许可。停服后将整个 `data` 目录做受限备份，保留原权限。不要在另一台服务器上同时使用同一批记录，也不要把旧快照当成当前授权状态。

以下示例只适用于受信、隔离的装机局域网。明文 HTTP 会暴露传输中的凭据和镜像内容。具备证书条件时优先使用 HTTPS。

```bash
hcb-deploy serve --data ./data --listen 10.20.0.2:8090 \
  --url http://10.20.0.2:8090 --trusted-lan \
  --boot ./boot --image ./contest.iso --interface eno1
```

`--url` 填写赛机可达的 IPv4 服务地址，协议和端口与实际监听一致。打开该地址，用管理密钥登录。在「镜像库」核对文件名、大小和 SHA-256。只用单播时可省略 `--interface`。指定的接口需已启用并支持多播。需要同时提供母盘时，参照[整盘克隆](deploy-batch.md#制作离线母盘)增加第二个 `--image`。

### 改用 HTTPS

控制器用 `--cert` 和 `--key` 指定匹配服务 IPv4 地址的 PEM 证书及私钥。`--url` 和下方引导命令的 `--deploy` 同步改用 HTTPS。控制器和 Hydro 全程 HTTPS 时可省去 `--trusted-lan`。

私有 CA 场景在 `hcb-boot prepare` 增加 `--ca ./public-ca.pem`，只放公开 CA 证书，用于赛机启动环境、首次启动和动态地址服务连接 Deploy。iPXE、管理浏览器和 Desktop 也要各自信任相应证书。Hydro 站点的证书需由赛机系统和浏览器另行信任。

## 为网卡选择引导方式

在另一终端进入 `/srv/hcb`，也执行 `export PATH="$PWD/bin:$PATH"`。下面两段**只选其一**。加载器路径换成本机文件，可用 `--bios-sha256` 和 `--uefi-sha256` 传入可信摘要。仅部署 UEFI 时可省略 `--bios`。先在末尾加 `--check` 验证参数和加载器，再去掉它生成文件。输出目录必须尚未创建。

### 机房已有 DHCP

在原服务上排除正式地址池和固定设备，并核实没有相互冲突的启动文件选项。选择 ProxyDHCP 补充 iPXE 引导信息。

```bash
hcb-bootnet --mode proxy --interface eno1 --server 10.20.0.2/21 \
  --deploy http://10.20.0.2:8090 \
  --bios /usr/lib/ipxe/undionly.kpxe --uefi /usr/lib/ipxe/ipxe.efi \
  --out /srv/hcb/bootnet
```

### 独立装机网络

确认这台主机是唯一 DHCP 服务器后再用本方式。生成配置的租期为两小时。`--reserved` 检查正式地址段与临时池是否重叠。正式地址仍要在安装批次里填写。例中省略了 DNS，需要域名解析时补上 `--dns` 和本地 DNS 的 IPv4 地址。

```bash
hcb-bootnet --mode isolated --interface eno1 --server 10.20.0.2/21 \
  --deploy http://10.20.0.2:8090 --router 10.20.0.1 \
  --pool 10.20.0.100-10.20.3.240 --reserved 10.20.4.1-10.20.7.240 \
  --bios /usr/lib/ipxe/undionly.kpxe --uefi /usr/lib/ipxe/ipxe.efi \
  --out /srv/hcb/bootnet
```

### 检查并启动引导服务

工具只生成配置和 TFTP 文件。先检查文件完整性、配置语法和接口。独立 DHCP 模式还需确认 dnsmasq 能在 `/var/lib/misc` 写入租约。跨主机制作时通过 `--install-dir` 指定目标主机的绝对目录，复制完整输出目录。

```bash
(cd /srv/hcb/bootnet && sha256sum -c SHA256SUMS)
dnsmasq --test --conf-file=/srv/hcb/bootnet/dnsmasq.conf
ip -4 address show dev eno1
```

> [!WARNING]
> 下面的命令会在所选网卡启动真实网络服务。先确认已获机房网络管理人员授权、网卡属于装机 VLAN、服务端口没有被占用，并再次检查所选模式。

```bash
sudo dnsmasq --keep-in-foreground --conf-file=/srv/hcb/bootnet/dnsmasq.conf
```

装机网内需允许 DHCP 的 UDP 67/68、TFTP 的 UDP 69 和 61000–62023、控制器的 TCP 8090。ProxyDHCP 还需 UDP 4011。选择多播时允许相应组地址和 UDP 端口。无需把这些服务开放到公网。

## 让第一台机器上线

在已备份的样机上用一次性启动菜单选择有线网卡的 PXE IPv4。核对固件架构与 iPXE 文件，启用安全启动的机器还需确认固件信任所用加载器。进入等待界面后，在「设备队列」找到对应 MAC，核对设备编号、网卡、内存、硬盘序列号和容量。设备处于「待编组」时尚未授权清盘。

启动时先看临时租约，再看 `boot.ipxe` 的地址。内核 `vmlinuz` 和启动环境 `initrd` 都显示 `ok` 才表示下载成功。图中是隔离虚拟机的 `10.0.2.0/24` 测试网，现场使用自己的网段。

![iPXE 实测画面，箭头依次指向 DHCP 临时地址、引导脚本、内核和启动环境的下载结果](../../images/manual/guide-boot-ipxe.png)

![按租约、加载器、控制器、设备队列四个环节排查 PXE 引导](../../images/manual/guide-deploy-pxe.png)

- **拿不到租约**　检查网线、VLAN、地址池余量和现场唯一发租约的服务。代理模式仍需要原 DHCP 在线。
- **反复下载加载器**　核对 BIOS 与 x86-64 UEFI 对应的文件，确认 iPXE 第二次请求指向 `/pxe/boot.ipxe`。
- **脚本返回本地启动**　先查设备是否已登记或已有写盘记录。不要为重试清空整个数据目录。按[重装或换机](deploy-handoff.md#重装或换机)处理单台设备。
- **已登记但没有可用磁盘**　检查是否使用移动盘、挂载中的磁盘、序列号缺失或重复的设备。停止编组，现场核对实际硬件。

继续[选择分发方式和正式地址](deploy-batch.md)。首次测试请保持单台批次，直到完成[首次启动验收](deploy-handoff.md#首次启动验收)。

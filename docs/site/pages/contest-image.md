# Ubuntu 竞赛系统

供现场技术组使用。Ubuntu 24.04.5 amd64 选手机运行 Agent 和 Firefox ESR，工作人员在另一台电脑用 Desktop 管理。

**镜像由赛事方单独提供。** RC8 发布包只提供插件、Agent 和安装配置等文件。已有 Ubuntu 或 Windows 机房可以直接[安装 Agent](agent.md)。需要从原版 ICPC 2026 制作安装盘时，请看[装机文件与制作步骤](https://github.com/Albert-Li-Sz/HCB/blob/v0.9.0-rc.8/docs/contest-image.md)。

## 装机前

1. 在 Hydro 启用线下考点，选「Web + Agent」。开通本场需要的机位、命令行提交和打印服务。在 Desktop [发布座位](seats.md#机房管理)并设置放行方式。
2. 取得与镜像配套的校验文件，核对 SHA-256。把镜像完整解压到可写的 FAT32 U 盘根目录，包括隐藏的 `.disk`。使用 UEFI 启动。根目录应有 `EFI`、`casper`、`autoinstall`、`hcb`。
3. 在本考点「配机和放行」下载 Linux x64 机房包。将包内的 `submit-server.json` 复制到 U 盘 `hcb/` 目录，覆盖示例。打开文件，核对 `server`、`tid` 和 `siteId`。同一场比赛、同一考点只换服务器时，改 `server` 即可。

```json
{
  "server": "http://10.10.0.8/d/system",
  "tid": "68ea00000000000000000000",
  "siteId": "main",
  "room": true
}
```

上面是格式示例。安装器会拒绝未配置的全零比赛编号。不要把选手密码、管理密钥或已配机的用户目录写入 U 盘。

## 先试装一台

> [!WARNING]
> **Automated Install 会重新分区并清空目标磁盘。** 请使用已备份的空机，断开其他数据盘。仅修改装机 U 盘不会更新已经装好的电脑。

从 U 盘启动，在 GRUB 选择 **Automated Install**。默认的 Try or Install Ubuntu 不会执行 HCB 自动化配置。安装完成后按提示移除介质，重启。系统自动登录普通账号 `contestant`，启动 Agent。镜像不附带通用管理员密码。运维账号请由学校在装机前另行配置。

## 配机与放行

1. 在 Desktop 开放配机。技术员在未绑定的机器上输入桌签号，例如 `A1`，按回车。若电脑尚未批准，座位号会暂存。
2. 核对屏幕设备号与 Desktop 的主机名、来源地址，批准这台电脑。机位绑定后检查中英文队名、学校和座位。填错时在配机窗口内使用「更正座位」。
3. 结束配机，按既定时间或手动放行。启用自动登录时，Agent 使用与该机来源地址关联的一次性票据打开比赛。选择手动登录时请使用对应队伍的账号。

![技术员在未绑定的电脑输入 A1](../../images/manual/rc8-seat.png)

![绑定成功后的中英文队伍和座位展示](../../images/manual/rc8-waiting.png)

## 检查入口和命令

Firefox 收藏栏有「HCB 比赛入口」。如果需要地址栏输入 `https://hcb`，请让赛场 DNS 解析 `hcb`，使 Firefox 信任该域名的证书，再把站点根路径跳转至本场比赛。也可以直接使用配置生成的书签。Agent 不修改电脑的 IP 设置。

在演练赛打开终端，选择一份允许提交的源文件，依次检查题目、评测回执和打印队列。

```bash
submit info
submit A.cpp -l cpp
hcb-print A.cpp
```

`print` 和原来的 `printfile` 也可打印。Shell 有同名命令时用 `hcb-print`。核对 `about:policies` 中的书签和首页，并比较样机与原机的编译器、IDE 和 Firefox 包版本。

普通全屏候赛可以退出。需要限制桌面切换的机房，请单独部署[受管会话](agent-lab-platforms.md)。换机时先在 Desktop 撤销原设备，再批准备用机，不能复用旧机登录信息。

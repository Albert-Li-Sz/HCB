# 安装 HCB Agent

Agent 安装在选手电脑上，包含 `submit` 命令、机位心跳和可选的视频采集。只用 Hydro 网页交题的选手可以跳过本页。

## 获取本场安装包

1. 请管理员在比赛工作台启用「命令行 Submit」，并确认[机位和登录方式](seats.md)。
2. 用参赛账号进入本场比赛的题目页，下载对应系统和架构的 HCB Agent。支持 Windows、Linux、macOS 的 x64 和 ARM64。
3. 解压到本机目录，保留程序旁的 `submit-server.json`。它提供本场站点信息，换比赛时请重新核对。

## 安装两个命令

在解压目录打开终端。Windows 使用 PowerShell。

```powershell
.\hcb-agent.exe install
```

Linux 和 macOS 使用终端。

```bash
./hcb-agent install
```

安装后重新打开终端。需要报告在线状态或使用采集程序时执行下一条命令，并在系统浏览器中确认账号。

```bash
hcb-agent start
```

只想在命令行交题时，使用 `submit login`。已经通过 Agent 授权的电脑可复用本机授权。共享屏幕和摄像头仍须选手确认。

## 核对比赛并交题

```bash
submit info
```

确认比赛名称、题目和账号正确。以 A 题的 `A.cpp` 为例，在源文件所在目录按需执行。

| 命令 | 作用 |
| --- | --- |
| `submit A.cpp` | 向当前比赛提交代码，会产生真实提交 |
| `submit status` | 查询提交状态 |
| `submit print A.cpp` | 申请打印，需启用打印服务 |
| `submit logout` | 结束授权并清除本机凭据 |

## 换机或离场

停止共享时先关闭采集窗口，按 `Ctrl C` 停止心跳。离场时执行 `submit logout` 并退出浏览器账号。组队赛一队一机，新电脑确认接替后，原机的比赛访问和 Submit 授权失效。

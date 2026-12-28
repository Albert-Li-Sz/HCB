# HCB Desktop 渲染组件

该目录构建随 Desktop 安装的私有渲染器。工作人员在 Desktop 的「直播导播 → Reaction」启停本机渲染。旧的独立媒体机镜像、环境变量连接码和单独部署流程已经退役。部署与操作见[多工作站办赛](../docs/workstations.md)。

## 数据流

1. Desktop 确认本场渲染权限，启动随应用提供的 `hcb-renderer`。本场地址与临时授权经标准输入传入，凭据不写入进程参数。
2. 渲染器探测 Apple VideoToolbox、NVIDIA NVENC、Intel Quick Sync 或 AMD AMF。没有可用硬件时选 CPU。硬件编码出错时清理未完成文件，用同一任务的原始片段重试。
3. 插件向获授权的 Desktop 分发任务。每次领取都带有期限与版本，旧任务不能覆盖新结果。原始视频由 Relay 存储，下载经过插件鉴权。
4. 渲染器把 MP4 回传给插件。Desktop 通过输出管道获取进度。审核和公开播放在 Hydro 管理。

## 分考点渲染

默认领取所有考点的任务，包括旧版没有考点标记的片段。只想让某台媒体机处理一个考点时，在启动 Desktop 前设置环境变量 `HCB_RENDER_SITE=main`，值取考点编号。重启渲染后按片段产生时的考点筛选，再按首解、通过和其他提交排序。保留一台未设置筛选的机器可以处理旧任务。这是工作分配选项，权限仍由 Hydro 控制。

## 本地验证

在仓库根目录安装 Python 3.12、FFmpeg、FFprobe 和构建依赖。上游 ICPC reactions-generator 版本固定在 `package.py`。可通过 `--checkout` 指向已包含该提交的本地仓库。

```sh
python3 -m venv desktop/.tooling/renderer
desktop/.tooling/renderer/bin/python -m pip install -r media-worker/requirements.txt
desktop/.tooling/renderer/bin/python media-worker/package.py --output desktop/build/worker
node desktop/scripts/check-renderer.mjs
```

Windows 使用虚拟环境的 `Scripts/python.exe`。构建会验证两种版式、双路合成、字体和成绩卡。最后一条命令使用临时 HTTP 队列和两路合成输入，直接运行打包后的程序，检查授权、任务领取、结果上传和输出视频参数。测试不访问真实比赛。

保留上游 [MIT 许可](LICENSE-upstream-MIT.txt) 和 [Noto Sans SC 许可](../licenses/Noto-Sans-SC-OFL.txt)。发布前请核查所用 FFmpeg 构建与动态库的分发许可。

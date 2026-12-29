# HCB Desktop 渲染组件

现场媒体机只需安装 HCB Desktop。拿到本场渲染权限后，到 **直播导播 → Reaction** 点 **启用本机渲染**。这个目录构建随 Desktop 分发的私有程序 `hcb-renderer`。旧的独立媒体机镜像、环境变量连接码和单独部署流程已经退役。

赛前先按[多工作站办赛](../docs/workstations.md)授权，在[录像设置](../docs/site/pages/recording.md)开启本场、相应考点的提交片段。只要过题短片时选择「仅通过」，可以关闭全程录制。让一台测试机位共享屏幕和摄像头，提交一次正确答案，等到成片回传，再检查观众端。

## 数据流

![从机位上传两路片段、Hydro 分配任务、渲染器下载合成，到回传 MP4 并独立审核的流程。](../docs/images/manual/guide-media-render-job.png)

1. **领取。** Desktop 校验比赛与渲染权限，通过标准输入交给子进程本场地址和临时授权。凭据不写入命令行。Hydro 为本次领取签发有期限的凭证，校验提交、版式和任务版本，防止过期结果覆盖新成片。
2. **取材。** 原始片段由 [Relay](../docs/relay.md) 保存。渲染器通过比赛服务鉴权后取得素材，按录制时间窗对齐。只有启用了相应采集，画面与摄像头声音才有来源。
3. **编码。** 本机探测 Apple VideoToolbox、NVIDIA NVENC、Intel Quick Sync 或 AMD AMF，缺少可用设备时使用 CPU。遇到可识别的硬件编码错误时，会删除未完成的输出，复用本次领取的素材并用 CPU 重试。
4. **交付。** 成片以 H.264 MP4 回传。Desktop 通过本地进程管道读取状态。公开范围、版式、解封时间和下载权限在 Hydro 单独控制，详见[审核与公开](../docs/site/pages/recording.md#审核与公开)。

![开发版 Desktop 展示编码器与当前提交，并区分下载素材、合成画面、回传成片和单条失败。](../docs/images/manual/guide-media-reaction.png)

渲染面板可见且本机渲染运行时，约每秒读取一次本机状态。进度条显示实际阶段，任务列表仍按页面刷新节奏更新。连续待办可接着处理。点 **停止本机渲染** 只操作这台工作站，已回传成片的可见性由发布设置决定。

| 现象 | 先检查什么 |
| --- | --- |
| 一直等待新任务 | 确认选对比赛和考点，检查提交是否符合「仅通过」或「仅一血」、片段是否到齐、任务是否被其他工作站领取。 |
| 等待同步、连接中断 | 先查本机组件和比赛连接。网络恢复后检查队列，避免对同一提交连续点重试。 |
| 已切换至 CPU | 等待当前任务完成。核对编码器、驱动和硬件负载，再用一条测试提交确认恢复情况。 |
| 合成失败 | 保留提交编号、时间和错误摘要。核对两路原片、下载权限、临时磁盘与编码器，修复后点该行的 **重试**。 |
| 已回传，观众看不到 | 在 Desktop 点 **播放** 核对成片，再查单片隐藏标记、公开版式、范围、学校信息、选手屏幕和封榜限制。 |

**V0.10.0-rc.1 开发版**　Desktop 按考点和优先级每次请求最多 8 条候选任务，领取成功后才开始处理。待办中有任务、可领取数为零时，检查其他工作站是否在处理，再核对退避和待人工重试的数量。见[录像手册](../docs/site/pages/recording.md)。

![从渲染面板定位队列中的待处理和失败任务](../docs/images/manual/guide-handover-render.png)

## 分考点渲染

默认领取所有考点的任务，包括没有考点标记的历史片段。只处理体育馆时，先退出 Desktop，在启动该应用的环境中设置 `HCB_RENDER_SITE=main`，用真实的考点编号替换 `main`。重新启动应用并开启本机渲染。只改终端变量不会改变已运行的进程。

| 工作站 | 进程环境 | 验收方法 |
| --- | --- | --- |
| 体育馆媒体机 | `HCB_RENDER_SITE=main` | 在两个考点各提交一次，确认本机领取的都是 `main` 的任务。 |
| 网络考点媒体机 | `HCB_RENDER_SITE=online` | 用对应的实际编号，检查网络考点的任务是否推进。 |
| 机动工作站 | 移除 `HCB_RENDER_SITE` 后重新启动 | 可领取所有考点和历史任务。测试分工时先暂停此机，避免它先领走新任务。 |

筛选依据是片段产生时的考点。匹配任务按一血、其他通过、其他结果排队。此设置用于分配工作，访问权限仍由 Hydro 判定。

## 验收横竖屏成片

以下是渲染器生成的演示帧。摄像头区域使用模拟机位图，屏幕来自 CC 演练。核对座位 A-17、云帆队、A 题通过和第 9 名是否一致，再看提交前后与评测时刻的衔接。授权采集了声音时，检查音画同步。

![横屏样片中，左上角是成绩卡，右上角是选手屏幕，摄像头机位标为 A-17。](../docs/images/manual/guide-media-layout-landscape.png)

- **横屏 1920 × 1080** 以摄像头铺底。成绩卡左上角为 `(16, 16)`，宽高 1000 × 306。屏幕左上角为 `(1264, 16)`，宽高 640 × 360。
- **竖屏 1080 × 1920** 的摄像头、成绩卡和屏幕左边距均为 40 像素，顶边分别在 194、806 和 1162 像素处。两路画面各为 1000 × 562，成绩卡为 1000 × 306。

![竖屏样片从上到下依次标出摄像头、成绩卡、解题屏幕与可更换的底部图样。](../docs/images/manual/guide-media-layout-portrait.png)

当前两种 ICPC 版式的图层位置固定。可在 Hydro 的 **反应视频与渲染 → 版式** 更换竖屏最下方的图样，建议使用 1080 × 192 的 PNG 或 JPEG。点 **保存图样**，在「赛事样片」选择提交录像并点 **生成样片**，按[样片流程](../docs/site/pages/recording.md#换竖屏图样并生成样片)复查效果。两种版式都含选手屏幕，赛中公开前必须核对屏幕授权。已合成的成绩卡若含校名或校徽，隐藏学校会使对应成片整体隐藏。

## 本地验证

以下仅供组件开发和打包。准备 Git、Node.js、Python 3.12，以及带 `libx264` 的 FFmpeg 和 FFprobe。从 HCB 仓库根目录运行。首次运行需要获取 Python 依赖和 [ICPC reactions-generator 固定提交](https://github.com/icpc/reactions-generator/tree/5d42acb846870b032605d161cf26f26ca556e77e)，版本见 [package.py](package.py)。

```sh
python3.12 -m venv desktop/.tooling/renderer
desktop/.tooling/renderer/bin/python -m pip install -r media-worker/requirements.txt
desktop/.tooling/renderer/bin/python media-worker/package.py --output desktop/build/worker
node desktop/scripts/check-renderer.mjs
```

Windows 使用虚拟环境的 `Scripts/python.exe`。已有包含固定提交的本地仓库时，给打包命令加 `--checkout desktop/.tooling/reactions-upstream`，按实际位置替换。构建会验证字体、成绩卡、两种版式和真实双路编码。最后一条命令使用本机回环地址上的临时 HTTP 队列和两路测试输入，直接启动打包成品，检查临时授权、领取、结果回传、时长与输出视频参数。无需连接真实比赛。

### 复测渲染耗时

保留包含基线提交的本地 HCB 仓库与上述上游仓库。在相同硬件、编码器、Python 和 FFmpeg 环境下运行[基准脚本](benchmark_render.py)。

```sh
desktop/.tooling/renderer/bin/python media-worker/benchmark_render.py \
  --checkout desktop/.tooling/reactions-upstream \
  --baseline 7c178fe --runs 3 --seconds 60 --segment-seconds 10
```

脚本用同一对合成输入交替执行基线与当前实现，默认测 CPU 和两种版式。可用 `--encoder apple`、`nvidia`、`qsv` 或 `amd` 单测已安装的硬件编码器。对照 `medians` 的合成秒数、成绩卡时间和 800 项队列处理时间，分别看 `timeReductionPercent`，同时检查屏幕区域的 `screenSSIM`。合成计时排除准备输入、网络收发和结果校验，不能据此估算整场比赛从提交到公开的等待时间。

上例按实录节奏每路切成 6 个十秒片段，保留完整素材用于画面校验。省略 `--segment-seconds` 可比较每路单文件输入。参见[分段与单文件实测](../docs/performance.md#反应视频)。

保留上游 [MIT 许可](LICENSE-upstream-MIT.txt) 和 [Noto Sans SC 许可](../licenses/Noto-Sans-SC-OFL.txt)。发布前核对所用 FFmpeg 构建和动态库的分发许可。

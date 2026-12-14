# HCB 反应视频媒体机

媒体机按需部署，负责在评测结束后合成 Reaction。HCB Relay 负责转发和存储录像。只使用监考或实时导播时，无需部署媒体机。

在 Hydro 比赛侧边栏打开 **反应视频与渲染 → 媒体机**，为这台机器创建连接，复制完整连接码。每个节点使用自己的连接码，管理员可以单独轮换或撤销。新录像需先[接入 HCB Relay](../docs/relay.md)，媒体机须能访问 Hydro 和 Relay 两个地址。配套媒体机镜像沿用 1.4.3。升级后继续使用现有连接码。下面的命令都在负责合成视频的电脑上执行。

## 配置连接

![HCB 媒体机连接与运行状态](https://raw.githubusercontent.com/Albert-Li-Sz/HCB/main/docs/images/media-worker/media-worker.png)

进入部署目录，用文本编辑器创建 `.env`。将下面等号右侧替换成管理页复制的完整连接码，然后保存。Linux 和 macOS 上执行 `chmod 600 .env`。

```dotenv
HYDRO_MEDIA_CONNECTION=hydro-reactions:在这里粘贴完整连接码
```

## 使用公共镜像

Linux amd64 和 arm64 可以使用同一版本标签。在含 `.env` 的目录运行：

```sh
curl -fL https://raw.githubusercontent.com/Albert-Li-Sz/HCB/main/docs/media-worker.compose.yaml -o compose.yaml
docker compose pull
docker compose up -d
```

回到比赛管理页刷新「媒体机心跳」即可确认上线。[录制与回放](https://github.com/Albert-Li-Sz/HCB/blob/main/docs/usage.md#录制与反应视频) · [Compose 配置](https://github.com/Albert-Li-Sz/HCB/blob/main/docs/media-worker.compose.yaml)

## 离线部署

在联网的 Linux 电脑上选择目标架构。以下示例为 AMD64，ARM64 请在两处将 `arch=amd64` 改为 `arch=arm64`。

```bash
arch=amd64
image=ghcr.io/albert-li-sz/reactions-generator-hydro:1.4.3
docker pull --platform "linux/$arch" "$image" &&
  docker save -o "hcb-media-$arch.tar" "$image" &&
  sha256sum "hcb-media-$arch.tar" > "hcb-media-$arch.tar.sha256"
```

将镜像、校验文件和 `compose.yaml` 一起复制到比赛网络。在媒体机上配置 `.env` 后执行以下命令。

```bash
arch=amd64
sha256sum -c "hcb-media-$arch.tar.sha256" &&
  docker load -i "hcb-media-$arch.tar" &&
  docker compose up -d --pull never
```

## 从源码构建或本机运行

在 [HCB 源码](https://github.com/Albert-Li-Sz/HCB/tree/main/media-worker) 的仓库根目录运行下列命令。打包脚本需要 Git、Python 3.12 和网络，用于拉取指定版本的上游源码。准备好 `.env` 后在解压目录运行 `docker compose up -d --build`。

```bash
python3 media-worker/package.py hcb-media-source.tar.gz
tar -xzf hcb-media-source.tar.gz
cd reactions-generator-hydro
```

本机运行需要 Python 3.12、Poetry 及系统 FFmpeg/FFprobe。运行 `poetry install` 后在同一目录执行 `poetry run main all --hydro-upload`。Apple 芯片可使用 `poetry run main all --hydro-upload --hardware apple`。已有 Pillow、requests 和 FFmpeg 的环境可以运行 `python3 reactions_generator/hydro_worker.py all --hydro-upload`。NVIDIA 编码为 `--hardware nvidia`，Intel QSV 为 `--hardware qsv`。Linux VAAPI 可用 `--hardware vaapi` 并为容器映射 /dev/dri。NVIDIA Container Toolkit 可用 `--gpus all`；`--hardware nvidia_full` 使用 CUDA 叠加画面。

轮换连接码后，更新本机 `.env`，运行 `docker compose up -d --force-recreate`，使连接文件重新挂载。

已有部署的 `HYDRO_REACTIONS_API` 和旧 URL 命令仍然支持。切换至每台设备独立连接时，将 `.env` 中的地址替换为 `HYDRO_MEDIA_CONNECTION` 并用新版 Compose 配置重新创建容器。

两台独立机器分别使用 `--total-workers 2 --worker-id 0` 和 `--total-workers 2 --worker-id 1`。省略分区号时在同一台机器上执行所有分区。每 15 秒更新心跳。输出按比赛、提交、版式和任务代次隔离，上传中断可复用已编码文件并按单任务指数退避，常驻模式在上传完成后自动清理本地成片以防占满磁盘。渲染失败后在管理页选择重新渲染；本地保留该代的 `.err` 记录，服务端确认后写入 `.err.sent`。断网期间未上报成功的错误会在重新领到该代任务后重试上报。默认使用 CPU；赛场启用硬件编码前可用上游的 `main benchmark` 测量机器性能。

源程序基于 icpc/reactions-generator 的 5d42acb846870b032605d161cf26f26ca556e77e，原有命令、字体和音效随打包脚本生成的源码包提供。包中的 LICENSE 对应上游 pyproject.toml 声明的 MIT 许可，素材出处见 example/README.md 和 fonts 目录。项目新增的 Hydro 适配遵循插件根目录的 MIT 许可（附件中随附 `LICENSE-Hydro-MIT.txt` 与 `NOTICE`），中文字体授权见 reactions_generator/fonts/Noto-Sans-SC-OFL.txt。

## 成片版式

竖屏为 1080 × 1920，横屏为 1920 × 1080，均使用 ICPC reactions-generator 的位置、图层顺序与成绩卡动画。成绩卡在队名前显示学校校徽，未匹配校徽时留空。管理员可替换竖屏底部的 1080 × 192 像素图样。赛中录制的帧率和留档编码独立于成片编码。

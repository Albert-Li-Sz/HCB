# 升级、回滚与卸载

使用运行 Hydro 的账号和安装时相同的 `HYDRO_PROFILE`。如果安装时自定义了 `--dir` 或 `--service`，维护时也带上对应参数。

## 检查当前版本

进入保存了独立脚本的目录。找不到脚本时可以重新下载。

```bash
curl -fsSL https://raw.githubusercontent.com/Albert-Li-Sz/HCB/main/install.sh -o hcb.sh &&
  bash hcb.sh status
```

再次执行 `bash hcb.sh` 打开菜单，已安装站点会列出升级、回滚、卸载和状态检查。只读检查不会重启服务。

## 升级站点

> [!WARNING]
> 脚本不检查比赛状态，执行升级随即进入备份、替换和自动重启流程。请避开比赛时段，并另行保存完整数据库备份。

1. 暂停打印接单，核对已出纸及待回报任务。结束渲染和正在使用的输出。
2. 已部署 Relay 时先保存 `.env`、中转配置与录像卷，按[中转升级说明](https://github.com/Albert-Li-Sz/HCB/blob/v0.5.0/docs/relay.md#状态检查与升级)更新。
3. 在 Hydro 主机执行以下命令，检查安装日志和所有 PM2 实例。
4. 更新各工作站的 Desktop。登录测试比赛，核对岗位、打印分区、公开榜单和录像权限。需要命令行的选手从本场题目页重新获取 Agent。

```bash
bash hcb.sh upgrade
bash hcb.sh status
```

升级会备份插件文件、`addon.json` 及计划清理或迁移的数据。保存终端给出的备份路径。固定到指定版本可执行 `bash hcb.sh upgrade --version v0.5.0`。

## 回滚

若替换或重启失败，安装器会尝试恢复旧目录与注册。先查状态，确认仍需人工恢复后再执行回滚。

```bash
bash hcb.sh rollback
```

回滚恢复插件文件及其注册，保留比赛期间新增的提交和成绩。需要恢复被迁移的数据时，先在隔离数据库核验备份及影响范围，再按记录合并。

## 卸载

确认不再使用插件后，用服务器上单独保存的 `hcb.sh` 卸载。操作会解除注册、归档插件文件并重启 Hydro。

```bash
bash hcb.sh uninstall
```

MongoDB 中的比赛设置、会话及直播资料仍保留。单独部署的 Relay 和录像卷也会保留。

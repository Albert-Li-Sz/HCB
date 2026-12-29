# 接入 CCS API

给现场滚榜机一次性交付数据，直接下载 [CDP 滚榜包](exports.md#导出-cdp)。比赛期间要持续同步提交、判定或榜单，再为本场 ACM 比赛开启 HCB Plugin 的 [ICPC CCS Contest API 2026-01](https://ccs-specs.icpc.io/2026-01/contest_api)。

## 启用接口

1. 比赛所有者或有编辑比赛权限的工作人员进入 **榜单规则与奖项 → 公开与访问**。勾选默认关闭的「开放 CCS API」，点「保存设置」。
2. 看到「已保存」后，在 **接口地址** 这一行点「复制链接」。上方「公开地址」是给浏览器打开的[观众榜单](ranking.md#检查公开范围)。
3. 按用途准备账号。若只给内部裁判系统同步，不必开放匿名访问。若要允许未登录观众读取，还需启用「公开榜单」，并用未登录窗口核对封榜期间的可见范围。

![在公开与访问中开放 CCS API，先保存，再复制下方接口地址。](../../images/manual/guide-score-ccs.png)

| 调用身份 | 适用场景和边界 |
| --- | --- |
| 公开观众 | 读取公开数据，受封榜和暂缓公布限制。不能读取 `accounts`、`runs` 或提交源文件 |
| 本场参赛队 | 查看本队可见记录、发送答疑。是否允许提交以 `access` 为准 |
| 有查看隐藏榜权限的裁判 | 同步隐藏判定和裁判数据。不要把这种连接的输出投给观众 |
| 比赛所有者或有编辑比赛权限的管理员 | 管理比赛、奖项和最终结果。只读客户端优先使用权限更小的账号 |

## 读取数据

把示例中的域名、域 ID、24 位比赛 ID 换成刚复制的实际地址，把 `service` 换成接入账号。示例用 HTTPS，`curl` 会逐次提示输入密码。密码不写进命令、脚本或共享日志。启用了双因素认证的个人账号应使用 Hydro 登录会话，自动同步可另配专用账号。

```bash
contest='https://oj.example.org/d/school/ccsapi/contests/0123456789abcdef01234567'
curl -u service "$contest/access"
curl -u service "$contest/state"
curl -u service "$contest/scoreboard"
curl -N -u service "$contest/event-feed"
```

先看 `access.endpoints` 里是否列出客户端需要的端点和字段，再查 `capabilities`。对照 `state` 的封榜状态，抽查榜单 `rows` 中一支队伍的过题数、罚时和名次。最后一条命令会持续读取，可按 `Ctrl+C` 停止。

要核对单独的一张分榜，先取 `groups`，再用返回的 `id` 查询。下面以正式队组 `official` 为例。

```bash
curl -u service "$contest/groups"
curl -u service -G --data-urlencode 'group_id=official' "$contest/scoreboard"
```

## 断线与资格变更

事件流按 NDJSON 逐行传输。每条完整事件有 `type`、`id`、`data` 和 `token`。空行只保活。先应用事件，再原样保存它的 `token`。遇到残缺行，保留上一条成功处理的进度。不要用对象 ID 或 `since_id` 续读。

![逐行读取、成功处理后记录 token，只有最终状态才停止续读。](../../images/manual/guide-score-feed.png)

连接结束时，若还没收到 `type` 为 `state` 且 `data.end_of_updates` 非空的事件，用同一比赛和身份续接。首次连接尚未处理任何完整事件时，重新请求原地址即可。

```bash
last_token='替换为上一条成功处理的token'
curl -N -u service -G --data-urlencode "since_token=$last_token" "$contest/event-feed"
```

从 HCB Plugin 2.6.0 起，公开事件流同一来源最多同时连 4 路，单场 32 路，全站 128 路。同一来源每分钟最多尝试 24 次。每条公开连接最多扫描 10,000 条事件，连续 5 分钟没有可见事件或连接满 30 分钟时会关闭。扫描数包括当前身份看不见的事件。

| 现象 | 处理 |
| --- | --- |
| `400` 提示 `since_token` 无效 | 核对比赛、账号和权限是否变化。无法匹配时清空该视图旧数据与进度，全量重读 |
| `401` 或 `403` | 核对登录状态、账号权限。匿名读取还要检查「公开榜单」 |
| `404` | 核对域、比赛 ID、ACM 赛制和本场开关。检查复制的是接口地址 |
| `429` | 合并重复连接，遵照响应头 `Retry-After` 等待，再带上原进度重连 |

**取消或恢复比赛资格后**，外部系统要清空这场比赛的旧数据和进度，再全量同步。取消资格的队伍及其提交、评测从滚榜事件流中排除。恢复后按全部历史提交复核。操作见[裁判、答疑与 DQ](judging.md#恢复资格)。

## 确认最终结果

主裁先核对重判、资格和奖项。待比赛已结束、已解封、无待评测且所有暂缓都已解除，再由管理员在「公开与访问」点「确认 CCS 最终结果」。若勾选「自动确认 CCS 最终结果」，满足条件且数据稳定至少 30 秒后系统可自动封存。仍在复核时请保留手动确认。

通过接口确认时，在本场地址后加 `/finalize`，用管理员身份发 `POST` 请求，设置 `Content-Type: application/json`，请求体可填 `{}`。返回 `409` 表示条件未满足，`202` 仅表示已受理。最后请求 `GET /state`，确认 `finalized` 和 `end_of_updates` 都有时间值。若封存前又出现待判或暂缓，请处理后重新确认。

> [!WARNING]
> 封存后的 CCS 数据固定，后续成绩修改不会自动写入已封存的数据集。请在确认前完成所有复核。

完整端点、角色与写入示例可查[稳定版 CCS 接口参考](https://github.com/Albert-Li-Sz/HCB/blob/v0.9.0/docs/usage.md#ccs-api2026-01)。本场实际开放的能力以 `access` 响应为准。

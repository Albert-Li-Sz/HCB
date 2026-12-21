# 接入 CCS API

HCB Plugin 提供 [ICPC CCS Contest API 2026-01](https://ccs-specs.icpc.io/2026-01/contest_api)。离线滚榜可直接使用 [CDP](exports.md)，实时同步再开启 API。

## 启用接口

在 ACM 比赛的 **榜单规则与奖项** 勾选「开放 CCS API」并保存，复制本场地址。接口默认关闭。匿名读取还受到公开榜单设置和封榜状态限制。

![开启 CCS API 并复制比赛接口地址](../../images/manual/ccs-access.jpg)

## 读取数据

以下示例用站点 HTTPS 地址。将示例域名、域 ID、比赛 ID 和服务账号替换为你的实际值。`curl` 会提示输入密码，不要将密码写进脚本。

```bash
contest='https://oj.example.org/d/school/ccsapi/contests/替换为比赛ID'
curl -u service "$contest/access"
curl -u service "$contest/scoreboard"
curl -N -u service "$contest/event-feed"
```

先检查 `access` 返回的能力。事件流是持续连接，按 `Ctrl C` 可停止读取。请按用途授予最小权限，勿将含隐藏判定的管理端数据给观众使用。

## 断线与资格变更

从 HCB Plugin 2.6.0-rc.2 起，公开事件流允许同一来源同时打开 4 路、单场 32 路、全站 128 路。同一来源每分钟最多尝试 24 次。收到 HTTP 429 时按 `Retry-After` 等待后重试。

每个连接最多扫描 10,000 条事件。5 分钟无可见事件或连接满 30 分钟时会关闭，空行仅用于保活。遇到断开或读取结束，若尚未收到 `end_of_updates`，请用最后一条完整事件的 `token` 作为 `since_token` 继续读取。

正常重连时保留最近收到的完整 token，用 `since_token` 续传。取消或恢复比赛资格后需要丢弃旧 token 和旧数据，重新同步本场。DQ 队伍及相关提交、评测不会进入滚榜事件流。

完整端点、角色与写入能力见 [CCS 接口参考](https://github.com/Albert-Li-Sz/HCB/blob/v0.6.0/docs/usage.md#ccs-api2026-01)。

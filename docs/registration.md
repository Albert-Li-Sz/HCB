# 注册资料和比赛报名

自 HCB Plugin 2.8.0-rc.7 起，注册增强默认全站开启。下文说明默认行为和站点配置。

## 选手第一次报名

注册 Hydro 账号时填写姓名、性别、学校、专业、年级和学号。学校可以输入「南大」等简称搜索，找不到时可以手填。专业支持名称、简称和代码，也可选「其他」或「未分专业」。年级填入学年份，学号开头的零会保留。

老用户仍可直接登录。点击头像菜单的 **我的注册资料**，或在比赛所在域打开 `/register-profile` 补齐缺项。姓名保存在当前域，其他五项跟随账号。报名另一域的比赛时，请核对该域的姓名。

- 个人报名检查本人，团队报名检查整队。队友未填完时，队长只会看到提醒。请队员各自打开资料页，保存后再报名。
- 已经报名的队伍继续参赛。退出再报或报名另一场时重新检查。
- HCB 为本场创建的比赛账号、域内已标记的现场专用账号免填。导入名单时关联的普通账号仍要补齐。改用户名或使用特定邮箱后缀不能获得豁免。
- 缺资料时不占用名额。考点满额时请联系主办方，没有候补。

## 工作人员在哪里看

| 要做的事 | 入口和范围 |
| --- | --- |
| 查看某队的成员资料 | Web 或 Desktop 的「考点与分区」打开报名名单，点该队「队员资料」。比赛管理员可看本场，考点管理员可看自己负责的考点。 |
| 修正、锁定一名用户的资料 | 全站管理员打开「用户、队伍与座位」，在用户行内编辑，检查修改记录。锁定后如需代改，应先解锁。 |
| 审批更正、批量补录、查重和导出 | 从用户管理打开「注册资料与审批」，也可访问 `/manage/registration-profiles`。按 UID 预览差异后写入，导出支持 Excel 或 CSV。 |
| 更正自己的锁定资料 | 在「我的注册资料」提出更正申请。管理员批准后继续保持锁定。早期账号缺少专业、年级时，可首次补填空缺项。 |

调区或退赛后，重新读取资料时按当前报名及授权判断。普通机位监看、打印等岗位不获得队员资料权限。资料管理和审批由拥有 Hydro 系统管理权限的用户操作。比赛或考点授权不会扩大 Hydro 的全局权限。

## 站点配置

Hydro 管理后台打开 **配置管理**，找到 `hydro-scoreboard-xcpcio-plus` 下的 `registration`。以下是常用默认值。

```yaml
hydro-scoreboard-xcpcio-plus:
  registration:
    enabled: true
    profileCompletion: profile
    studentIdUniqueness: 'off'
    showPrivacyNotice: true
    privacyNotice: ''
    cpoauth:
      enabled: false
      clientId: ''
      clientSecret: ''
      promptAfterRegister: true
      syncCompetitiveData: true
```

- `enabled` 控制 HCB 的注册增强和报名资料检查。关闭后保留已填资料，独立插件另行配置。
- `profileCompletion` 默认仅在资料页提示。可选 `remind` 在登录后提醒，或 `required` 对普通网页强制补齐。本域已标记的比赛专用账号及 HCB 在本域批量创建的比赛账号免于登录提醒和页面拦截，比赛报名时仍按本场核验。
- `studentIdUniqueness` 可选 `school` 同校查重或 `global` 全站查重。默认 `off`。启用前可以在注册资料管理页检查历史数据。
- `showPrivacyNotice` 和 `privacyNotice` 控制注册时的用途说明。请让提示与本校实际可见范围一致。

### 可选的 CP OAuth

只有明确开启 `cpoauth.enabled` 并填齐两项凭据，才注册登录、绑定和竞赛数据同步入口。仅填写凭据不会启用。使用本站管理员配置的完整 HTTPS 地址作为 `server.url`，回调为 `https://你的域名/oauth/cpoauth/callback`。已有域名路径前缀时保留前缀。凭据保存在站点配置中，不要填进代码仓库。

先用本站账号登录，在安全设置中完成绑定。此后才可以用 CP OAuth 登录，绑定不创建新的 Hydro 账号。只有本人发起同步才会获取关联平台和 Rating。关闭入口不会删除已有绑定。

## 从独立插件迁移

1. 备份 Hydro 数据库和现有配置。记下独立版 `hydro-registration-profile` 的查重范围、隐私提示和登录设置。
2. 将需要的配置复制到 HCB 的 `registration` 下。原有 CP OAuth 若需继续使用，单独开启 `cpoauth.enabled` 并在站点后台填写原凭据。
3. 停用独立插件并重载 Hydro。两个插件都在加载清单时，独立版继续负责注册页和登录，HCB 复用已有数据、查重范围和锁定记录。停用独立版后，注册页和登录才使用 HCB 配置。
4. 在测试域检查一名旧用户、一支缺项队伍和一个本场批量创建的比赛账号。确认已核验用户仍锁定，旧申请和绑定仍可见，再用于正式报名。

内置模块来自 NianWise Online Judge Tools 1.7.4。沿用 Hydro 的用户与域字段和原有 `registration.profile.*` 集合，无需导出重导。学校与专业数据来自插件原有的[全国高等学校名单](https://www.moe.gov.cn/jyb_xxgk/s5743/s5744/A03/202606/t20260618_1441074.html)和[普通高等学校本科专业目录](https://www.moe.gov.cn/srcsite/A08/moe_1034/s3882/202604/t20260427_1434931.html)，运行时使用本地目录。

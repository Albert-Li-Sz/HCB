# 第三方客户端验收

- 运行 `pnpm lint`、`pnpm build`、`pnpm test` 和 `pnpm test:clients`。完整页面回归用 `pnpm test:ui`。改动 ICPC Live 前端时加跑 `pnpm check:live`。
- 新接入、升级或适配客户端时，在桌面和窄屏对照同版本上游，人工核对组件、排版、主题和交互反馈。重点看路由、登录、汉化和外围工具栏是否改变了客户端内的菜单、弹窗和操作体验。

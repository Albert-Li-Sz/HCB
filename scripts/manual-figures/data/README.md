# HCB 手册配图源文件

每个主题在本目录建一个 UTF-8 的 `主题名.json`，顶层写数组。每张图的 `id` 在所有主题中唯一，只用小写英文字母、数字和连接号。不要加 `guide-` 前缀。示例只供参考，避免把同名演示图写入其他主题。

## 标注真实界面

下面的[源文件](figures-help.json)保留了输入值和按钮文字。两支箭头分别从左下、右下指向控件，箭尖停在外边缘。运行 `node scripts/manual-figures.mjs --topic figures-help` 即可复现。

![为 Agent 的座位号输入框和绑定按钮画出不遮挡文字的斜向箭头。](../../../docs/images/manual/guide-figures-help.png)

```json
[
  {
    "id": "figures-help",
    "title": "让箭头停在控件边缘",
    "caption": "用原图坐标标记目标，裁切后无需重新测量。",
    "src": "rc8-seat.png",
    "crop": [215, 225, 940, 475],
    "steps": [
      {
        "at": [615, 540],
        "box": [405, 498, 420, 83],
        "from": "bottom-left",
        "label": "框住整个输入框",
        "detail": "用 `box` 标出外边界，保留座位号 A1。"
      },
      {
        "at": [892, 540],
        "box": [829, 503, 127, 73],
        "from": "bottom-right",
        "label": "从右下方指向按钮",
        "detail": "把 `at` 放在按钮内，`from` 填 `bottom-right`。"
      }
    ]
  }
]
```

- `src` 填写 `docs/images/manual/` 下的 PNG 或 JPEG 文件名，也可写 `docs/images/…` 开头的仓库路径。不要以生成的图作原图。使用本版软件的演示数据，截图中勿带真实密钥、成绩或身份信息。
- 原图左上角为原点。所有坐标均使用**原始图片像素**，即使裁切也不换算。可选 `crop` 为整数 `[左, 上, 宽, 高]`。优先保留任务所在区域，在控件旁留出放编号与箭头的空间。
- 每张截图标 1–5 步，建议每图 2–3 步。每一步的 `at` 为控件内的 `[横坐标, 纵坐标]`。推荐补上 `box` 表示控件矩形，格式同 `crop`。箭头朝向 `at`，在矩形外收尾，保留按钮、输入值和标签。只有 `at` 时，箭头在该点附近收尾。框或点越界会报错。
- 通常自动放置编号。如果挡住其他内容，可在步骤中用 `from` 指定编号相对目标的位置，取 `left`、`right`、`top`、`bottom`、`top-left`、`top-right`、`bottom-left` 或 `bottom-right`。空间不足时扩大裁切范围、移动标注或把长任务拆成两张图。
- 默认宽图下方排说明，窄图右侧排说明。可用图级 `layout` 指定 `bottom` 或 `right`。正文缩小后如读不清控件，先缩小裁切范围。

## 画出没有界面的操作流程

```json
[
  {
    "id": "venue-check-example",
    "title": "先在一台机位上走通流程",
    "layout": "path",
    "steps": [
      { "icon": "server", "label": "准备服务端", "detail": "在测试网段核对地址池。" },
      { "icon": "desktop", "label": "启动测试机", "detail": "核对分配的地址和机位编号。" },
      { "icon": "check", "label": "检查候赛页", "detail": "确认队名和座位号一致。" }
    ]
  }
]
```

- 省略 `src`、`crop` 和步骤的坐标、方向。写 2–6 步，按顺序放置。默认简短流程横排，长流程竖排。可用图级 `layout` 选 `path` 横向路径或 `list` 纵向箭头。横向超过 3 步会向下折返。
- 步骤可选 `icon`，建议同图统一使用或省略。可选值为 `desktop`、`server`、`network`、`package`、`team`、`clock`、`camera`、`print`、`file`、`terminal`、`download`、`upload`、`eye`、`check`。
- 两种图都必须写 `title`、`steps` 及各步的 `label`。建议标题 6–24 字，标签 3–12 字。可选 `caption` 用一句话说明前提，可选 `detail` 建议 10–38 字，用具体数值、预期提示或下一步动作补足信息。正文用反引号标记命令和字段名。不解析 HTML。

## 生成和检查

在工作区根目录使用已安装的 Node.js、项目依赖和本机 Chrome。其他 Chromium 安装路径可由 `CHROME_PATH` 指定。以下以 `venue.json` 为例。

```sh
node scripts/manual-figures.mjs --topic venue --check
node scripts/manual-figures.mjs --topic venue
node scripts/manual-figures.mjs --tag screen --check
node scripts/manual-figures.mjs --id figures-help --out-dir test-output/manual-preview
node --test scripts/manual-figures/*.test.mjs
```

- 不指定筛选条件会扫描全部 JSON。可重复传 `--topic` 或 `--id`，同时指定时取交集。`--check` 只校验排版，不写文件。`--verify` 在相同 Chrome 和字体环境中比对生成结果与已有 PNG。
- 在完整源码目录运行最后一行测试。它会逐篇检查现行手册的相对链接、章节和配图，发现缺图、图源与成品不匹配或无人引用的配图时，按报错中的文件路径处理。
- `--tag screen` 选择截图，`--tag flow` 选择流程图。可给某张图额外加 `"tags": ["install", "venue"]`。标签命名规则同 `id`，内置的 `screen` 和 `flow` 无需填写。重复传入 `--tag` 时包含任一所选标签就会命中。
- 生成目标为 `docs/images/manual/guide-<id>.png`。检查箭头指向、旁边有无被盖住的关键内容、图中状态是否与步骤一致。在 Pages 的宽屏、窄屏和点击放大后复核。字体或浏览器版本不同可能导致排版差异。
- 在 `docs/site/pages/*.md` 里单独成段引用，例如 `![箭头分别指向座位号输入框和绑定按钮。](../../images/manual/guide-figures-help.png)`。图中操作也要在正文写清，保证窄屏和屏幕阅读器可读。

# Character Anim Forge

独立、开箱即用的 AI 角色动画生成管线。从一段文字描述（可选 + 一张角色外观参考图）生成：

- **6×5 网格 sprite sheet** — 纯绿幕背景的 walk-left / walk-down / walk-up（各 6 帧）+ idle 正面/背面/左侧 + 空白行
- **透明背景 sprite sheet** — flood-fill 绿幕抠像后的成品
- **动画元数据** — 帧尺寸 + 6 个 Phaser 动画定义（`walk-left`、`walk-down`、`walk-up`、`idle-front`、`idle-back`、`idle-left`）

每条管线都可以**单条调用**或**批量调用**，既能作为 CLI 直接跑，也能作为库 import 到你自己的项目里。

---

## 它能做什么

| 输入                                       | 输出                                            | 需要的模型                                                 |
| ------------------------------------------ | ----------------------------------------------- | ---------------------------------------------------------- |
| 角色外观描述（`--reference-image` 可选） | 6×5 sprite sheet（透明背景）+`metadata.json` | 图生图（单次调用，推荐使用gemini-3.1-flash-image-preview） |

工作流：

1. **生成** — 内置的 6×5 布局参考图 +（可选）你的角色参考图 + 文字 prompt 一起送进图生图模型
2. **抠像** — flood-fill 从边缘去除连通的绿幕，保留被角色轮廓包围的同色衣物
3. **元数据** — 测量帧尺寸，生成 Phaser 动画定义
4. **索引** — 追加到 `output/characters/characters.json`

---

## 快速开始

```bash
# 1. 克隆
git clone https://github.com/<your-username>/character-anim-forge
cd character-anim-forge

# 2. 装依赖（sharp + dotenv）
npm install

# 3. 配置环境变量
cp .env.example .env
# 编辑 .env，填好 IMAGE_GEN_* 三项（见下方"环境配置"）

# 4. 跑一条管线试试
npm run generate:character -- "20多岁青年，棕色短发，绿色斗篷，皮甲" --name 勇者
```

输出默认写到 `output/characters/` 目录下。

---

## 环境配置

绘图模型默认走 **OpenAI 兼容的 `chat/completions`** 接口，你可以用任何兼容平台。

复制 `.env.example` 为 `.env`，填入以下三项（**全部必填**）：

```bash
IMAGE_GEN_BASE_URL=https://openrouter.ai/api/v1
IMAGE_GEN_API_KEY=sk-xxxx
IMAGE_GEN_MODEL=gemini-3.1-flash-image-preview
```

详见 `.env.example`，里面列出了全部可调参数（超时、输出目录覆盖等）。

---

## 单条生成

```bash
npm run generate:character -- "<外观描述>" [--name 名字] [--role 身份] \
  [--world-visual-context 美术气质] [--ip-source IP出处] \
  [--reference-image <path>]
```

### 两种工作模式

管线默认会送一张内置的 6×5 布局参考图给模型，告诉模型网格怎么摆、行走/站立姿势是什么。

#### 模式 1：纯 prompt

```bash
npm run generate:character -- "20多岁青年，棕色短发，绿色斗篷，皮甲" \
  --name 勇者 --role 主角
```

模型根据文字描述自己发挥长相、服饰、气质。

#### 模式 2：prompt + 参考图

如果你手里有一张现成的角色外观参考图（概念图、照片、画稿都行），可以通过 `--reference-image <path>` 把它**作为第二张图一起送进模型**，让模型在长相、服饰、气质上有一个具体锚点：

```bash
npm run generate:character -- "现代都市青年女性" --name 顾遥 --role 主角 \
  --reference-image ./concept/guyao.png
```

程序化 API 里对应 `referenceImage` 字段，值可以是文件路径字符串或 `Buffer`：

```js
import { runCharacterPipeline } from "character-anim-forge";

await runCharacterPipeline({
  description: "现代都市青年女性",
  name: "顾遥",
  role: "主角",
  referenceImage: "./concept/guyao.png", // 或 Buffer
});
```

### 全部 CLI 参数

| 参数                       | 说明                                               |
| -------------------------- | -------------------------------------------------- |
| `<描述>`                 | 必填，角色外观描述（位置参数，剩余 args 拼起来）   |
| `--name`                 | 显示名（默认取 description 前 20 字符）            |
| `--role`                 | 角色身份/定位（喂给 prompt）                       |
| `--world-visual-context` | 全局美术气质参考（喂给 prompt）                    |
| `--ip-source`            | 已知 IP 出处（默认"无"），用于"忠实于经典形象"约束 |
| `--reference-image`      | 本地参考图路径，**模式 2 关键参数**          |
| `--ref-image`            | `--reference-image` 的简写                       |

### 网格布局（由 `src/character/prompts/generate-sprite.md` 约束）

| 行 | 内容                        | 帧范围 |
| -- | --------------------------- | ------ |
| 1  | walk-left（6 帧）           | 0–5   |
| 2  | walk-down（6 帧）           | 6–11  |
| 3  | walk-up（6 帧）             | 12–17 |
| 4  | idle（front / back / left） | 18–20 |
| 5  | 空白                        | —     |

输出的 `metadata.json` 直接描述了这些动画，在 Phaser 里这样用：

```js
// 假设 metadata.json 里 frameWidth=170, frameHeight=204
this.load.spritesheet("hero", "spritesheets/hero-spritesheet.png", {
  frameWidth: 170, frameHeight: 204,
});
// ...
this.anims.create({
  key: "walk-left",
  frames: this.anims.generateFrameNumbers("hero", { start: 0, end: 5 }),
  frameRate: 8,
  repeat: -1,
});
```

### 附赠工具

- **`npm run erase:bottom-row -- <input.png> [--output <output.png>]`** — 模型偶尔会在本该空白的第 5 行漏内容，这个工具检测并擦除它。
- **`npm run slice:character -- <charDir>`** — 把 sprite sheet 切回逐帧 PNG（每动画一个子目录，详见下方）。
- **`npm run web`** — 启动本地 Web UI（见下方"Web UI"小节）。

---

## 把 sprite sheet 切回逐帧 PNG

有些游戏引擎（Godot / 其它精灵帧工作流）希望一张动画一个文件夹、每帧一张独立 PNG，目录布局像：

```
frames/
├── walk-left/walk-left_1.png ... walk-left_6.png
├── walk-down/walk-down_1.png ... walk-down_6.png
├── walk-up/walk-up_1.png     ... walk-up_6.png
├── idle-front/idle-front_1.png
├── idle-back/idle-back_1.png
└── idle-left/idle-left_1.png
```

`src/character/slice-spritesheet.mjs` 读 `metadata.json` 里的 `frameWidth` / `frameHeight` / `columns` / `animations`，把 sheet 还原成这个布局：

```bash
# 默认：读 <charDir>/spritesheet.png + metadata.json，输出到 <charDir>/frames/
npm run slice:character -- output/characters/char_1234_hero

# 等价形式
node src/character/slice-spritesheet.mjs output/characters/char_1234_hero
```

常用参数：

| 参数                         | 默认                 | 说明                                                                                         |
| ---------------------------- | -------------------- | -------------------------------------------------------------------------------------------- |
| `<charDir>`                | （必填）             | 角色目录，里面要同时有`spritesheet.png` 和 `metadata.json`                               |
| `--spritesheet <file>`     | `spritesheet.png`  | 指定要切的 sheet 文件名（相对`<charDir>`），例如想切原始绿幕版就传 `spritesheet-raw.png` |
| `--output <dir>`           | `<charDir>/frames` | 输出目录                                                                                     |
| `--only <anim1,anim2,...>` | 全部                 | 只切指定的动画，例如`--only walk-left,idle-front`                                          |
| `--clean`                  | 关                   | 切之前先清空输出目录                                                                         |

举例：

```bash
# 只切走路三方向到自定义目录
npm run slice:character -- output/characters/char_1234_hero \
  --only walk-left,walk-down,walk-up --output ./extracted

# 重新切一遍（先清空 frames/）
npm run slice:character -- output/characters/char_1234_hero --clean
```

切完会打印类似这样的进度日志（col/row 是源 sheet 里的格子位置）：

```
Char dir:  output/characters/char_1234_hero
Sheet:     output/characters/char_1234_hero/spritesheet.png
Metadata:  output/characters/char_1234_hero/metadata.json
Output:    output/characters/char_1234_hero/frames
Grid:      6 cols | frame 170×204
Anims:     walk-left, walk-down, walk-up, idle-front, idle-back, idle-left (6 total)

  walk-left/walk-left_1.png  ←  frame #0  (col=0, row=0)
  ...
  idle-left/idle-left_1.png  ←  frame #20  (col=2, row=3)

✓ Sliced 21 frame(s) into output/characters/char_1234_hero/frames
```

> 这套布局跟 Godot 项目一致：把切出来的 `frames/` 整个目录拷进 Godot 工程，编辑器会自动给每张 PNG 生成 `.import` 文件。

---

## 批量生成

```bash
npm run generate:character:batch -- --config examples/characters.json
npm run generate:character:batch -- --config examples/characters.json --only hero,guard
npm run generate:character:batch -- --config examples/characters.json --skip merchant
```

每个角色除了写到 `output/characters/char_<ts>_<id>/`，还会在 `output/characters/spritesheets/` 下放一份**稳定命名**的副本（`<id>-spritesheet.png` + `<id>-metadata.json`），方便游戏直接引用。

### 配置 schema（`examples/characters.json`）

```json
{
  "worldVisualContext": "全局美术气质参考（可选）",
  "characters": [
    {
      "id": "hero",
      "name": "勇者",
      "role": "主角，年轻的冒险者",
      "description": "20多岁青年，棕色短发，绿色斗篷，皮甲，腰间佩剑。Q版比例。",
      "ipSource": "无",
      "referenceImage": "./refs/hero-concept.png"
    }
  ]
}
```

字段说明：

| 字段                   | 必填 | 说明                                               |
| ---------------------- | ---- | -------------------------------------------------- |
| `id`                 | ✓   | 唯一标识                                           |
| `name`               | ✓   | 显示名                                             |
| `description`        | ✓   | 外观描述（喂给 prompt）                            |
| `role`               | ✗   | 角色身份/定位                                      |
| `ipSource`           | ✗   | 已知 IP 出处，默认`"无"`                         |
| `worldVisualContext` | ✗   | 顶层字段，对所有角色生效                           |
| `referenceImage`     | ✗   | 本地参考图路径；设为`null` 走模式 1（纯 prompt） |

单条失败不会中断其他角色；最后会打印成功/失败清单和重试命令。

---

## 作为库调用（程序化 API）

```js
import { runCharacterPipeline } from "character-anim-forge";

// 模式 1：纯 prompt
await runCharacterPipeline({
  description: "20多岁青年，棕色短发，绿色斗篷，皮甲",
  name: "勇者",
  role: "主角",
});

// 模式 2：prompt + 参考图
await runCharacterPipeline({
  description: "现代都市青年女性",
  name: "顾遥",
  role: "主角",
  referenceImage: "./concept/guyao.png", // 或 Buffer
});
```

`runCharacterPipeline()` 接收的完整参数：

| 字段                   | 类型                | 必填 | 说明                                                                 |
| ---------------------- | ------------------- | ---- | -------------------------------------------------------------------- |
| `description`        | string              | ✓   | 角色外观描述                                                         |
| `name`               | string              | ✗   | 显示名；默认取 description 前 20 字符                                |
| `role`               | string              | ✗   | 角色身份/定位                                                        |
| `worldVisualContext` | string              | ✗   | 全局美术气质参考                                                     |
| `ipSource`           | string              | ✗   | 已知 IP 出处，默认`"无"`                                           |
| `referenceImage`     | `string \| Buffer` | ✗   | 模式 2 的参考图；字符串是本地路径，Buffer 是预加载的二进制           |
| `id`                 | string              | ✗   | 角色 id；默认`char_<timestamp>`                                    |
| `outputDir`          | string              | ✗   | 覆盖单次输出目录                                                     |
| `updateIndex`        | boolean             | ✗   | 是否追加到`characters.json`，默认 `true`（批量模式传 `false`） |

返回值：

```js
{ id: string, outputDir: string, metadata: object }
```

调用前确保 `.env` 已配置（`import "character-anim-forge"` 不会自动 `loadEnv`；如直接通过 src/ 路径调用则会）。见 `examples/quickstart.mjs`。

---

## Web UI

`npm run web` 启动一个本地网页控制台，把生成、抠像、元数据、角色库都包进浏览器里。Server 默认绑 `127.0.0.1:3000`（`WEB_HOST` / `WEB_PORT` 可改）。

```bash
npm run web
# 浏览器打开 http://127.0.0.1:3000
```

三个 Tab：

- **生成** — 填外观描述 / 名字 / 角色定位 / 世界视觉 / IP 出处 / 可选上传参考图，点"开始生成"。管线以子进程跑，stdout/stderr 实时显示在右侧日志框；跑完会显示产物链接。
- **角色库** — 列出 `output/characters/` 下所有历史生成结果（缩略图 + 帧尺寸 + 时间）。点开看 sprite sheet 单帧预览、走路/待机动画回放（按 metadata 里的 `frameRate`）、完整的 `metadata.json`。
- **配置** — 直接读写 `.env`（含 `IMAGE_GEN_*` / `CHAR_OUTPUT_DIR`）。保存后下次生成立刻生效（生成走的是子进程，会重新读 .env）。未识别的 key 会被注释掉不会丢。

> **安全提示：** `/api/config` 会改写 `.env`（含明文 API Key）。本服务默认绑 `127.0.0.1` 是 dev 工具，**不要暴露到公网**。

实现要点：

- `web/server.mjs` 是入口，依赖 `express` + `multer`。
- 进度可视化走 SSE：`POST /api/generate` 启动 `node src/character/index.mjs ...` 子进程，每行 stdout 推到 `GET /api/stream`。
- 静态资源（sprite sheet、metadata.json）通过 `/output/...` 提供给前端。
- 上传的图片落到 `output/.uploads/ref_<ts>.<ext>`（`output/` 整体被 .gitignore）。

---

## 输出结构

默认输出到 `output/characters/`（可用 `CHAR_OUTPUT_DIR` 环境变量覆盖）：

```
output/characters/
├── characters.json                          # 单条模式追加的索引
├── char_<timestamp>_<id>/                   # 每次生成一个目录
│   ├── spritesheet-raw.png                  # 原始（绿幕）
│   ├── spritesheet.png                      # 抠像后透明背景
│   └── metadata.json                        # 动画定义
└── spritesheets/                            # 批量模式的稳定命名副本
    ├── <id>-spritesheet.png
    └── <id>-metadata.json
```

`metadata.json` 长这样：

```json
{
  "id": "hero",
  "name": "勇者",
  "description": "20多岁青年，棕色短发，绿色斗篷，皮甲",
  "createdAt": "2026-06-27T10:54:00.000Z",
  "frameWidth": 170,
  "frameHeight": 204,
  "columns": 6,
  "rows": 5,
  "animations": {
    "walk-left":   { "start": 0,  "end": 5,  "frameRate": 8 },
    "walk-down":   { "start": 6,  "end": 11, "frameRate": 8 },
    "walk-up":     { "start": 12, "end": 17, "frameRate": 8 },
    "idle-front":  { "frame": 18 },
    "idle-back":   { "frame": 19 },
    "idle-left":   { "frame": 20 }
  }
}
```

---

## 目录结构

```
character-anim-forge/
├── src/
│   ├── character/                # 角色动画管线
│   │   ├── index.mjs             #   入口 + runCharacterPipeline()
│   │   ├── batch.mjs             #   批量入口
│   │   ├── slice-spritesheet.mjs #   sheet 切回逐帧 PNG
│   │   ├── erase-bottom-row.mjs  #   清理第 5 行杂质
│   │   ├── sprite-meta.mjs       #   Phaser 动画元数据生成
│   │   └── prompts/
│   │       └── generate-sprite.md#   6×5 网格的 prompt 模板
│   └── shared/                   # 管线共用的底层
│       ├── paths.mjs             #   路径 + .env 加载 + CLI 选项解析
│       ├── image-client.mjs      #   统一图像生成客户端（generateImage / editImage）
│       └── chromakey.mjs         #   绿幕抠像（flood-fill + 去溢色）
├── assets/
│   └── reference-sprite.png      # prompt 引用的 6×5 网格布局参考图
├── examples/
│   ├── characters.json           #   批量配置示例
│   └── quickstart.mjs            #   程序化 API 示例
├── output/                       # 生成产物（.gitignore）
├── index.mjs                     # 包入口（导出 runCharacterPipeline）
├── package.json
├── .env.example
├── .gitignore
├── LICENSE
└── README.md
```

---

## 配置参数（环境变量）

全部可选，留空用默认。

| 变量                     | 默认                  | 说明             |
| ------------------------ | --------------------- | ---------------- |
| `IMAGE_GEN_TIMEOUT_MS` | `180000`            | 图像生成超时     |
| `CHAR_OUTPUT_DIR`      | `output/characters` | 角色输出目录覆盖 |

---

## 常见问题

**Q: 模式 1 和模式 2 的本质区别是什么？**
模式 1 只送 1 张图（内置 6×5 布局参考图）+ 文字描述。模式 2 送 2 张图：第 1 张还是内置布局参考图，第 2 张是你的角色外观参考图。模型在长相、服饰、气质上会以第 2 张为主要锚点，但网格、动作、姿势仍以第 1 张布局参考图为准。

**Q: 参考图能传 Buffer 吗？**
能。`referenceImage` 字段接受文件路径字符串或 `Buffer`。dev server 通过 base64 data URI 接收时会在后端自动解码。

**Q: 生成的 sprite sheet 在引擎里帧对不齐？**
`metadata.json` 里的 `frameWidth`/`frameHeight` 是按实际图片尺寸 ÷ 6×5 算出来的，直接用这两个值加载就行。如果模型把第 5 行画了杂内容，用 `npm run erase:bottom-row -- <file>` 清理一下。

**Q: 可以不用 OpenRouter 吗？**
可以。任何 OpenAI 兼容的 `chat/completions` 接口都行（自建、Azure、其它聚合器）。

**Q: 怎么自定义 prompt？**

直接改 `src/character/prompts/generate-sprite.md`。它用 `{{varName}}` 占位符，由代码填充。改完不需要重新构建——脚本是直接读 `.md` 的。

---

## 致谢

本管线源自 [WorldX](https://github.com/YGYOOO/WorldX) 项目的 `generators/` 模块，经解耦独立化、并从 中进一步剥离出角色动画部分而成。

License: MIT

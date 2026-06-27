# AGENTS.md — character-anim-forge

Standalone Node.js (ESM, `>=18`) pipeline that turns a text prompt (+ optional reference image) into a transparent-background 6×5 character sprite sheet with Phaser-ready animation metadata.

The parent directory's `CLAUDE.md` describes an unrelated Python project — ignore it for work in this repo.

## Setup

```bash
npm install
cp .env.example .env   # fill in IMAGE_GEN_BASE_URL / API_KEY / MODEL (all three required)
```

`IMAGE_GEN_PROVIDER` selects the backend (blank = OpenAI-compatible / OpenRouter, default for the three values above):
- blank / `openai-compatible` → OpenAI `chat/completions` (OpenRouter, etc.)
- `google-native` → Google Generative Language API
- `one-route` (alias `1route`) → 1 Route image API
- `local` → `http://localhost:7860/v1`

No `npm test`, `npm run lint`, or typecheck — this repo has none. Verifying changes means running the relevant script against a real model.

## Commands

All scripts live under `src/character/*.mjs` and are wired into `package.json` `scripts`. Invoke with `npm run <name> -- <args>` (the `--` is required so flags reach the script).

| Script | Purpose |
|---|---|
| `generate:character` | One character. `<description>` is positional; all remaining args are joined into the description. |
| `generate:character:batch` | Many. Reads JSON config; supports `--only id1,id2` and `--skip id`. |
| `slice:character` | Cut a generated sheet back into per-frame PNGs grouped by animation. |
| `erase:bottom-row` | Clean stray content the model sometimes leaks into the blank 5th row. |

Single-pipeline CLI:
```bash
npm run generate:character -- "20多岁青年，棕色短发，绿色斗篷" \
  --name 勇者 --role 主角 \
  --reference-image ./concept/hero.png
```

Programmatic API (does **not** auto-load `.env` — call `loadEnv()` first if you went straight through `src/`):
```js
import { loadEnv } from "character-anim-forge/src/shared/paths.mjs"; // or your own dotenv
import { runCharacterPipeline } from "character-anim-forge";
loadEnv();
await runCharacterPipeline({ description, name, role, referenceImage });
```

## Architecture (the parts that aren't obvious from filenames)

- **Two images always go to the model.** `assets/reference-sprite.png` (a 6×5 layout template) is the mandatory 1st image. When the caller passes `--reference-image` / `referenceImage`, it is sent as the 2nd. The model is told to use #2 only for appearance, and #1 for grid/pose/background.
- **Grid layout is fixed and non-negotiable** because the prompt (`src/character/prompts/generate-sprite.md`) hard-codes it. Rows: 0=walk-left (6), 1=walk-down (6), 2=walk-up (6), 3=idle-front/back/left (3), 4=blank. `metadata.json` exposes these as 6 Phaser animation defs (`walk-left/down/up`, `idle-front/back/left`) using `frameWidth × frameHeight = sheet / (6 × 5)`.
- **Prompt template is a `.md` file read at runtime.** It uses `{{characterRole}}` / `{{characterAppearance}}` / `{{worldVisualContext}}` / `{{ipSource}}` / `{{characterReference}}` placeholders. Edit `src/character/prompts/generate-sprite.md` and re-run — no build step.
- **Chromakey is flood-fill from the image edges**, not a global color filter. Green clothing enclosed by the character outline is preserved; connected border regions are removed. Defaults: `hardThreshold=35`, `softThreshold=65`. Prompt asks the model for ~`#00B000` background.
- **`output/` is gitignored.** Single-mode writes a per-character dir `output/characters/char_<ts>_<id>/{spritesheet-raw.png, spritesheet.png, metadata.json}` and appends to `output/characters/characters.json`. Batch mode passes `updateIndex:false` and additionally writes stable copies to `output/characters/spritesheets/<id>-{spritesheet.png,metadata.json}` for direct game integration. Override the root with `CHAR_OUTPUT_DIR`.
- **Slicer output layout matches Godot expectations**: `<charDir>/frames/<anim>/<anim>_<i>.png`. Use `--only walk-left,idle-front` to subset, `--clean` to wipe before re-slicing, `--spritesheet spritesheet-raw.png` to slice the un-keyed version.

## Gotchas

- The README / `.env.example` are bilingual (Chinese + English); UI text in CLI output is also mixed. Keep new strings consistent with whichever language dominates the file you're editing.
- `--reference-image` requires the path to exist; the script does `readFileSync` synchronously. Relative paths resolve from `process.cwd()`, not the script dir.
- The single-pipeline description is `args.join(" ").trim()` — there is no quoting inside the description. Quoted multi-word descriptions in shell still work because the shell joins them before `argv`.
- `runCharacterPipeline` returns `{ id, outputDir, metadata }`; the `metadata.animations` keys are the only canonical animation names (`walk-left`, `walk-down`, `walk-up`, `idle-front`, `idle-back`, `idle-left`).
- Batch failures are isolated — one bad character does not abort the rest. The summary at the end prints a `--only` retry command for the failed IDs.
- `examples/quickstart.mjs` is a template — its `await` blocks are commented out. Uncomment to run, or just use the CLI.

## Editing

- Prompt tweaks: edit `src/character/prompts/generate-sprite.md`.
- New provider: extend `src/shared/image-client.mjs` (`cfg()`, `useGoogleNativeProvider`, etc.).
- New CLI flag: follow the `findOption(args, "--name")` pattern in `src/character/index.mjs` (note: it mutates `args` in place and removes the flag + value).
- Output paths/`.env` discovery: `src/shared/paths.mjs` (`PACKAGE_ROOT`, `loadEnv`, `resolveOutputDir`, `filterEntries`).

## Web UI (`web/`)

`npm run web` 启动一个本地网页控制台（`127.0.0.1:3000`，用 `WEB_HOST`/`WEB_PORT` 覆盖），把生成 / 角色库 / `.env` 配置都包进浏览器。

- **Server:** `web/server.mjs` (Express + multer)。把 `node src/character/index.mjs ...` 作为子进程跑，stdout/stderr 通过 SSE 推到 `GET /api/stream`。
- **前端:** `web/public/{index.html,app.js,style.css}` — 纯原生 JS，**没有 build step**。
- **上传图:** multer tmp 文件被 rename 成 `output/.uploads/ref_<ts>.<ext>` 再传给子进程（不要直接 unlink tmp，否则子进程读不到）。`output/` 整体被 `.gitignore` 罩住。
- **`.env` 写入:** `PUT /api/config` 只接受白名单里的 key（`IMAGE_GEN_PROVIDER` / `_BASE_URL` / `_API_KEY` / `_MODEL` / `_TIMEOUT_MS` + `CHAR_OUTPUT_DIR`），其他 key 会被注释保留不会丢。生成的 `.env` 会带 "Written by web UI" 头部。
- **安全:** Server 默认绑 localhost 是有意的——它会改 API Key。**不要暴露到非本机网络**。
- **JSDoc 坑:** 注释里写 `GET /output/*` 这种通配会因为 `*/` 提前关闭注释块导致语法错误。改用 `/output/...` 或 `GET /output/<path>` 即可。

要加新 Tab / 端点：先在 `server.mjs` 加路由，再在 `index.html` 加 panel，最后在 `app.js` 加交互。SSE 事件名复用现有 `start` / `log` / `done` / `error` 即可。

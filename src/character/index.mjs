#!/usr/bin/env node
/**
 * Character sprite-sheet generator (single character).
 *
 * A "character" here IS the animation source: the output is a 6×5 grid
 * sprite sheet where rows 1–3 are walk-left / walk-down / walk-up (6 frames
 * each) and row 4 holds idle poses. The companion metadata.json maps those
 * frames to Phaser animations (walk-left/down/up, idle-front/back/left).
 *
 * Pipeline:
 *   1. Generate raw sprite sheet via image-edit model (ref image + prompt)
 *   2. Chromakey: remove the green background → transparent PNG
 *   3. Build animation metadata.json
 *   4. Append to characters.json index
 *
 * Usage:
 *   node src/character/index.mjs "角色描述" [--name Name] [--role Role] \
 *     [--world-visual-context Ctx] [--ip-source IP]
 *
 *   npm run generate:character -- "20多岁东亚青年，黑色短发，深青蓝外套" \
 *     --name 主角 --role 玩家
 */

import { join } from "path";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "fs";

import { loadEnv, findOption, resolveOutputDir, ASSETS_DIR } from "../shared/paths.mjs";
import { editImage } from "../shared/image-client.mjs";
import { removeGreenBackground } from "../shared/chromakey.mjs";
import { buildMetadata } from "./sprite-meta.mjs";
import { fileURLToPath } from "url";
import { dirname } from "path";

loadEnv();

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROMPTS_DIR = join(__dirname, "prompts");

const CHARACTERS_DIR = resolveOutputDir("CHAR_OUTPUT_DIR", "output/characters");
const CHARACTERS_JSON = join(CHARACTERS_DIR, "characters.json");

/**
 * Run the character sprite-sheet pipeline as a library function.
 *
 * @param {object} opts
 * @param {string} opts.description - the character's appearance (required)
 * @param {string} [opts.name] - display name; defaults to a slice of description
 * @param {string} [opts.role] - character role/identity (feeds the prompt)
 * @param {string} [opts.worldVisualContext] - global art-direction reference
 * @param {string} [opts.ipSource] - known IP the character is from (default "无")
 * @param {string | Buffer} [opts.referenceImage] - optional second reference
 *   image (a concept sketch, photo, or other visual of the character) sent to
 *   the model **in addition to** the built-in layout reference. Accepted as
 *   either an absolute/relative file path or a pre-loaded Buffer.
 * @param {string} [opts.id] - char id; defaults to `char_<timestamp>`
 * @param {string} [opts.outputDir] - override the per-character output dir
 * @param {boolean} [opts.updateIndex=true] - append to characters.json
 * @returns {Promise<{ id: string, outputDir: string, metadata: object }>}
 */
export async function runCharacterPipeline({
  description,
  name = null,
  role = "",
  worldVisualContext = "",
  ipSource = "",
  referenceImage = null,
  id = null,
  outputDir = null,
  updateIndex = true,
} = {}) {
  if (!description) throw new Error("runCharacterPipeline requires a description");

  const charId = id || `char_${Date.now()}`;
  const charName = name || description.slice(0, 20);

  console.log(`\n=== Character Sprite-sheet Generator ===`);
  console.log(`ID:          ${charId}`);
  console.log(`Name:        ${charName}`);
  if (role) console.log(`Role:        ${role}`);
  if (ipSource) console.log(`IP source:   ${ipSource}`);
  if (worldVisualContext) console.log(`World ref:   ${worldVisualContext}`);
  if (referenceImage) console.log(`Char ref:    ${typeof referenceImage === "string" ? referenceImage : "<buffer>"}`);
  console.log(`Description: ${description}`);
  console.log();

  const charOutputDir = outputDir || join(CHARACTERS_DIR, charId);
  mkdirSync(charOutputDir, { recursive: true });

  // ── Step 1: Generate sprite sheet ─────────────────────────────
  console.log("[Step 1] Generating sprite sheet...");

  const layoutReferenceImg = readFileSync(join(ASSETS_DIR, "reference-sprite.png"));

  // User-supplied character reference: optional, sent as a SECOND image so the
  // model gets the built-in layout template (1st) plus the user concept (2nd).
  let userReferenceImg = null;
  let userReferenceNote = "未提供（仅依赖角色身份/外观重点描述）";
  if (referenceImage) {
    userReferenceImg = typeof referenceImage === "string"
      ? readFileSync(referenceImage)
      : referenceImage;
    userReferenceNote = "已提供：第二张图是用户给出的角色外观参考图（概念图/照片/画稿等），请把它作为长相、服装、气质的主要视觉锚点——但仍以纯绿幕背景网格、动画姿势和角色设定为准。";
  }

  const promptTemplate = readFileSync(join(PROMPTS_DIR, "generate-sprite.md"), "utf-8");

  const promptText = promptTemplate
    .replace(/\{\{characterRole\}\}/g, role || "未特别指定")
    .replace(/\{\{characterAppearance\}\}/g, description)
    .replace(/\{\{worldVisualContext\}\}/g, worldVisualContext || "未提供")
    .replace(/\{\{ipSource\}\}/g, ipSource || "无")
    .replace(/\{\{characterReference\}\}/g, userReferenceNote);

  const imageInputs = userReferenceImg
    ? [layoutReferenceImg, userReferenceImg]
    : layoutReferenceImg;
  const spriteBuffer = await editImage(promptText, imageInputs, { imageSize: "1K" });
  const rawPath = join(charOutputDir, "spritesheet-raw.png");
  writeFileSync(rawPath, spriteBuffer);
  console.log(`[Step 1] Saved raw sprite sheet: ${rawPath}`);

  // ── Step 2: Chromakey ─────────────────────────────────────────
  console.log("[Step 2] Removing green background...");
  const transparentBuffer = await removeGreenBackground(spriteBuffer);
  const spritePath = join(charOutputDir, "spritesheet.png");
  writeFileSync(spritePath, transparentBuffer);
  console.log(`[Step 2] Saved transparent sprite sheet: ${spritePath}`);

  // ── Step 3: Metadata ──────────────────────────────────────────
  console.log("[Step 3] Generating metadata...");
  const metadata = await buildMetadata(transparentBuffer, {
    id: charId,
    name: charName,
    description,
  });
  const metaPath = join(charOutputDir, "metadata.json");
  writeFileSync(metaPath, JSON.stringify(metadata, null, 2));
  console.log(`[Step 3] Saved metadata: ${metaPath}`);

  // ── Step 4: Update characters.json (optional) ─────────────────
  if (updateIndex) {
    console.log("[Step 4] Updating characters.json...");
    let characters = [];
    if (existsSync(CHARACTERS_JSON)) {
      try {
        characters = JSON.parse(readFileSync(CHARACTERS_JSON, "utf-8"));
      } catch {
        characters = [];
      }
    }
    characters.push({ id: charId, name: charName, description, createdAt: metadata.createdAt });
    mkdirSync(CHARACTERS_DIR, { recursive: true });
    writeFileSync(CHARACTERS_JSON, JSON.stringify(characters, null, 2));
    console.log(`[Step 4] Updated: ${CHARACTERS_JSON}`);
  }

  console.log(`\n=== Done! Character "${charName}" generated. ===`);
  console.log(`Output: ${charOutputDir}`);
  return { id: charId, outputDir: charOutputDir, metadata };
}

// ── CLI ────────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const charName = findOption(args, "--name");
  const charRole = findOption(args, "--role") ?? "";
  const worldVisualContext = findOption(args, "--world-visual-context") ?? "";
  const ipSource = findOption(args, "--ip-source") ?? "";
  const referenceImage = findOption(args, "--reference-image") ?? findOption(args, "--ref-image") ?? null;

  const description = args.join(" ").trim();
  if (!description) {
    console.error(
      'Usage: node src/character/index.mjs "角色描述" [--name CharName] [--role Role]\n' +
      "       [--world-visual-context Ctx] [--ip-source IP] [--reference-image <path>]\n\n" +
      "  --reference-image <path>  额外传入一张角色外观参考图（概念图/照片/画稿），\n" +
      "                            与内置的布局参考图一起送给模型。",
    );
    process.exit(1);
  }

  try {
    await runCharacterPipeline({
      description,
      name: charName,
      role: charRole,
      worldVisualContext,
      ipSource,
      referenceImage,
    });
  } catch (err) {
    console.error(`[Step 1] Generation failed: ${err.message}`);
    process.exit(1);
  }
}

// Only run as CLI when invoked directly, not when imported (e.g. by batch.mjs).
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error("Pipeline error:", err);
    process.exit(1);
  });
}

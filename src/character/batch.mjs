#!/usr/bin/env node
/**
 * Batch character sprite-sheet generator.
 *
 * Reads a list of characters from a JSON config and runs the sprite pipeline
 * (editImage → chromakey → metadata) for each. Failures are logged but do not
 * abort the rest of the run.
 *
 * Each character also gets a stable-named copy in <output>/spritesheets/
 * (e.g. `<id>-spritesheet.png`, `<id>-metadata.json`) for easy game integration.
 *
 * Config schema (see examples/characters.json):
 *   {
 *     "worldVisualContext": "string — global art-direction reference",
 *     "characters": [
 *       { "id": "player", "name": "主角", "role": "玩家",
 *         "description": "外观描述（必填）",
 *         "ipSource": "可选，知名 IP 出处",
 *         "referenceImage": "可选，本地图片路径（概念图/照片/画稿），与内置布局参考图一起送进模型" }
 *     ]
 *   }
 *
 * Usage:
 *   node src/character/batch.mjs --config examples/characters.json
 *   node src/character/batch.mjs --config examples/characters.json --only player,tangtang
 *   node src/character/batch.mjs --config examples/characters.json --skip bailu
 */

import { join, resolve } from "path";
import { readFileSync, writeFileSync, mkdirSync } from "fs";

import { loadEnv, findOption, resolveOutputDir, filterEntries } from "../shared/paths.mjs";
import { runCharacterPipeline } from "./index.mjs";

loadEnv();

const OUTPUT_DIR = resolveOutputDir("CHAR_OUTPUT_DIR", "output/characters");

async function generateOne(character, worldVisualContext) {
  console.log(`\n─────────────────────────────────────────────`);
  console.log(`Generating: ${character.name} (${character.id})`);

  const description = character.description || character.appearance || "";
  if (!description) {
    throw new Error(`Character "${character.id}" has no description/appearance field`);
  }

  // Reuse the same pipeline as single-mode — no code duplication.
  const outputDir = join(OUTPUT_DIR, `char_${Date.now()}_${character.id}`);
  const { metadata } = await runCharacterPipeline({
    description,
    name: character.name,
    role: character.role || "",
    worldVisualContext,
    ipSource: character.ipSource || "",
    referenceImage: character.referenceImage || null,
    id: character.id,
    outputDir,
    updateIndex: false,
  });

  // Stable-named copies for game integration
  const stableDir = join(OUTPUT_DIR, "spritesheets");
  mkdirSync(stableDir, { recursive: true });
  writeFileSync(
    join(stableDir, `${character.id}-spritesheet.png`),
    readFileSync(join(outputDir, "spritesheet.png")),
  );
  writeFileSync(
    join(stableDir, `${character.id}-metadata.json`),
    JSON.stringify(metadata, null, 2),
  );

  return metadata;
}

async function main() {
  const args = process.argv.slice(2);
  const configPath = findOption(args, "--config") || "examples/characters.json";
  const only = findOption(args, "--only");
  const skip = findOption(args, "--skip");

  const config = JSON.parse(readFileSync(resolve(configPath), "utf-8"));
  let characters = config.characters || [];

  characters = filterEntries(characters, only, skip);

  const worldVisualContext = config.worldVisualContext || "";

  console.log(`=== Character Sprite-sheet Batch Generator ===`);
  console.log(`Config:       ${resolve(configPath)}`);
  console.log(`Characters:   ${characters.map((c) => c.id).join(", ")}`);
  console.log(`Output dir:   ${OUTPUT_DIR}\n`);

  const results = [];
  for (const character of characters) {
    const t0 = Date.now();
    try {
      const meta = await generateOne(character, worldVisualContext);
      const dt = ((Date.now() - t0) / 1000).toFixed(1);
      console.log(`✓ ${character.name} done in ${dt}s (frame ${meta.frameWidth}x${meta.frameHeight})`);
      results.push({ id: character.id, name: character.name, ok: true, meta });
    } catch (err) {
      const dt = ((Date.now() - t0) / 1000).toFixed(1);
      console.error(`✗ ${character.name} FAILED in ${dt}s: ${err.message}`);
      results.push({ id: character.id, name: character.name, ok: false, error: err.message });
    }
  }

  console.log(`\n=== Batch Summary ===`);
  const ok = results.filter((r) => r.ok);
  const fail = results.filter((r) => !r.ok);
  console.log(`✓ Succeeded: ${ok.length} — ${ok.map((r) => r.name).join(", ")}`);
  if (fail.length) {
    console.log(`✗ Failed:    ${fail.length}`);
    fail.forEach((r) => console.log(`    - ${r.name} (${r.id}): ${r.error}`));
    console.log(`\nTo retry: npm run generate:character:batch -- --config ${configPath} --only ${fail.map((r) => r.id).join(",")}`);
  }
}

main().catch((err) => {
  console.error("Batch error:", err);
  process.exit(1);
});

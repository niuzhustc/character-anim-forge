#!/usr/bin/env node
/**
 * Sprite-sheet slicer: chop a generated 6×5 character sprite sheet into one
 * PNG per frame, grouped by animation.
 *
 * Reads `metadata.json` (frameWidth / frameHeight / columns / rows /
 * animations) to know the slice geometry and the frame-to-animation mapping,
 * then writes:
 *
 *   <outputDir>/<anim>/<anim>_<i>.png     for walk-style anims (start..end)
 *   <outputDir>/<anim>/<anim>_1.png       for idle-style anims (single frame)
 *
 * Output layout mirrors the convention used by external Godot projects that
 * consume these sheets (e.g. rpg-book/characters/<name>/frames/...):
 *
 *   frames/
 *   ├── walk-left/walk-left_1.png ... walk-left_6.png
 *   ├── walk-down/walk-down_1.png ... walk-down_6.png
 *   ├── walk-up/walk-up_1.png     ... walk-up_6.png
 *   ├── idle-front/idle-front_1.png
 *   ├── idle-back/idle-back_1.png
 *   └── idle-left/idle-left_1.png
 *
 * Usage:
 *   # default: reads <charDir>/spritesheet.png + metadata.json,
 *   #          writes <charDir>/frames/
 *   node src/character/slice-spritesheet.mjs <charDir>
 *
 *   # custom sheet / output location
 *   node src/character/slice-spritesheet.mjs <charDir> \
 *     --spritesheet spritesheet-raw.png \
 *     --output ./extracted
 *
 *   # only slice a subset of animations
 *   node src/character/slice-spritesheet.mjs <charDir> \
 *     --only walk-left,idle-front
 */

import sharp from "sharp";
import { readFileSync, mkdirSync, existsSync, rmSync } from "fs";
import { resolve, join, dirname } from "path";

function parseArgs(args) {
  const charDir = args[0];
  if (!charDir) printUsageAndExit();

  const sheetFlag = args.indexOf("--spritesheet");
  const sheet = sheetFlag !== -1 ? args[sheetFlag + 1] : "spritesheet.png";

  const outFlag = args.indexOf("--output");
  const out = outFlag !== -1 ? args[outFlag + 1] : null;

  const onlyFlag = args.indexOf("--only");
  const only = onlyFlag !== -1 ? args[onlyFlag + 1] : null;

  const cleanFlag = args.includes("--clean");
  const clean = cleanFlag;

  return { charDir, sheet, out, only, clean };
}

function printUsageAndExit() {
  console.error(
    "Usage: node src/character/slice-spritesheet.mjs <charDir>\n" +
      "         [--spritesheet <file.png>]    (default: spritesheet.png)\n" +
      "         [--output <dir>]              (default: <charDir>/frames)\n" +
      "         [--only <anim1,anim2,...>]    (default: all from metadata)\n" +
      "         [--clean]                     (wipe output dir before slicing)",
  );
  process.exit(1);
}

function resolveAnimIndices(anim) {
  if (typeof anim.frame === "number") {
    return [anim.frame];
  }
  if (typeof anim.start === "number" && typeof anim.end === "number") {
    const indices = [];
    for (let i = anim.start; i <= anim.end; i++) indices.push(i);
    return indices;
  }
  throw new Error(
    `animation entry must have either "frame" or "start"+"end": ${JSON.stringify(anim)}`,
  );
}

function frameRect(index, frameWidth, frameHeight, columns) {
  const col = index % columns;
  const row = Math.floor(index / columns);
  return {
    left: col * frameWidth,
    top: row * frameHeight,
    width: frameWidth,
    height: frameHeight,
  };
}

async function sliceFrame(sheetPath, rect, outPath) {
  mkdirSync(dirname(outPath), { recursive: true });
  await sharp(sheetPath)
    .extract({
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    })
    .png()
    .toFile(outPath);
}

async function main() {
  const { charDir, sheet, out, only, clean } = parseArgs(process.argv.slice(2));

  const charDirAbs = resolve(charDir);
  const sheetPath = resolve(charDirAbs, sheet);
  const metadataPath = join(charDirAbs, "metadata.json");
  const outDir = resolve(out || join(charDirAbs, "frames"));

  if (!existsSync(sheetPath)) {
    throw new Error(`找不到 sprite sheet: ${sheetPath}`);
  }
  if (!existsSync(metadataPath)) {
    throw new Error(`找不到 metadata.json: ${metadataPath}`);
  }

  const metadata = JSON.parse(readFileSync(metadataPath, "utf-8"));
  const { frameWidth, frameHeight, columns, animations } = metadata;
  if (!frameWidth || !frameHeight || !columns) {
    throw new Error(
      `metadata.json 缺少 frameWidth / frameHeight / columns: ${metadataPath}`,
    );
  }
  if (!animations || typeof animations !== "object") {
    throw new Error(`metadata.json 缺少 animations: ${metadataPath}`);
  }

  const requestedAnims = only
    ? new Set(only.split(",").map((s) => s.trim()).filter(Boolean))
    : null;

  if (clean && existsSync(outDir)) {
    rmSync(outDir, { recursive: true, force: true });
  }
  mkdirSync(outDir, { recursive: true });

  const allAnimNames = Object.keys(animations);
  const entries = Object.entries(animations).filter(
    ([name]) => !requestedAnims || requestedAnims.has(name),
  );

  if (requestedAnims) {
    const missing = [...requestedAnims].filter((n) => !(n in animations));
    if (missing.length > 0) {
      console.warn(
        `⚠ --only 指定的以下动画在 metadata 里不存在, 已忽略: ${missing.join(", ")}`,
      );
    }
  }

  if (entries.length === 0) {
    throw new Error(
      `没有要切分的动画 (metadata 里的动画: ${allAnimNames.join(", ") || "(空)"})`,
    );
  }

  console.log(`Char dir:  ${charDirAbs}`);
  console.log(`Sheet:     ${sheetPath}`);
  console.log(`Metadata:  ${metadataPath}`);
  console.log(`Output:    ${outDir}`);
  console.log(`Grid:      ${columns} cols | frame ${frameWidth}×${frameHeight}`);
  console.log(
    `Anims:     ${entries.map(([n]) => n).join(", ")} (${entries.length} total)\n`,
  );

  let totalFrames = 0;
  for (const [animName, animDef] of entries) {
    const indices = resolveAnimIndices(animDef);
    const animDir = join(outDir, animName);
    mkdirSync(animDir, { recursive: true });

    for (let k = 0; k < indices.length; k++) {
      const frameIndex = indices[k];
      const rect = frameRect(frameIndex, frameWidth, frameHeight, columns);
      const outPath = join(animDir, `${animName}_${k + 1}.png`);
      await sliceFrame(sheetPath, rect, outPath);
      console.log(
        `  ${animName}/${animName}_${k + 1}.png  ←  frame #${frameIndex}  (col=${rect.left / frameWidth}, row=${rect.top / frameHeight})`,
      );
      totalFrames++;
    }
  }

  console.log(
    `\n✓ Sliced ${totalFrames} frame(s) into ${outDir}`,
  );
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});

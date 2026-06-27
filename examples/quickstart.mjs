#!/usr/bin/env node
/**
 * Quickstart — generate one character spritesheet by importing the pipeline
 * directly (instead of going through the CLI). Demonstrates the programmatic
 * API for integration into other projects.
 *
 * Run:  npm run example
 *       (requires .env configured with IMAGE_GEN_* — see .env.example)
 */

import { loadEnv } from "../src/shared/paths.mjs";
import { runCharacterPipeline } from "../src/character/index.mjs";

loadEnv();

console.log("╔══════════════════════════════════════════════╗");
console.log("║  Character Anim Forge — Quickstart           ║");
console.log("╚══════════════════════════════════════════════╝\n");

console.log("Uncomment a block in examples/quickstart.mjs to run a pipeline.");
console.log("Or use the CLI:");
console.log('  npm run generate:character -- "20多岁青年，棕色短发，绿色斗篷" --name 勇者');
console.log('  npm run generate:character:batch -- --config examples/characters.json\n');

/*
// --- Single character, prompt only ---
await runCharacterPipeline({
  description: "20多岁青年，棕色短发，绿色斗篷，皮甲，腰间佩剑",
  name: "勇者",
  role: "玩家主角",
  worldVisualContext: "俯视角 2D 像素风奇幻小镇",
});
*/

/*
// --- Single character, prompt + reference image ---
//   `referenceImage` can be a file path or a Buffer; the model receives it
//   in addition to the built-in 6×5 layout reference.
await runCharacterPipeline({
  description: "现代都市青年女性",
  name: "顾遥",
  role: "主角",
  referenceImage: "./concept/guyao.png",
});
*/

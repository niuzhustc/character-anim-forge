/**
 * Build sprite-sheet metadata (frame dimensions + animation definitions)
 * for the generated 6×5 grid sprite sheet.
 *
 * The prompt (generate-sprite.md) lays out:
 *   Row 1: walk-left  (6 frames)   → frames 0–5
 *   Row 2: walk-down  (6 frames)   → frames 6–11
 *   Row 3: walk-up    (6 frames)   → frames 12–17
 *   Row 4: idle poses (front/back/left) → frames 18–20
 *   Row 5: blank
 *
 * The resulting metadata.json is directly consumable by Phaser's
 * spritesheet loader + animation system (see README for the mapping).
 */

import sharp from "sharp";

const COLUMNS = 6;
const ROWS = 5;
const WALK_FRAME_RATE = 8;

/**
 * Generate metadata JSON for a processed sprite sheet.
 * @param {Buffer} spritesheetBuffer - the transparent-background spritesheet
 * @param {{ id: string, name: string, description: string }} charInfo
 * @returns {Promise<object>} metadata object
 */
export async function buildMetadata(spritesheetBuffer, charInfo) {
  const { width, height } = await sharp(spritesheetBuffer).metadata();

  const frameWidth = Math.floor(width / COLUMNS);
  const frameHeight = Math.floor(height / ROWS);

  return {
    id: charInfo.id,
    name: charInfo.name,
    description: charInfo.description,
    createdAt: new Date().toISOString(),
    frameWidth,
    frameHeight,
    columns: COLUMNS,
    rows: ROWS,
    animations: {
      "walk-left": { start: 0, end: 5, frameRate: WALK_FRAME_RATE },
      "walk-down": { start: 6, end: 11, frameRate: WALK_FRAME_RATE },
      "walk-up": { start: 12, end: 17, frameRate: WALK_FRAME_RATE },
      "idle-front": { frame: 18 },
      "idle-back": { frame: 19 },
      "idle-left": { frame: 20 },
    },
  };
}

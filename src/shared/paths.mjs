/**
 * Shared path + env helpers.
 *
 * Every pipeline entrypoint loads .env from the package root, and resolves
 * output / asset / prompt paths relative to the package root so the scripts
 * can be invoked from any working directory.
 */

import dotenv from "dotenv";
import { fileURLToPath } from "url";
import { dirname, join, resolve } from "path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/** Absolute path to the package root (the folder containing package.json). */
export const PACKAGE_ROOT = resolve(__dirname, "../..");

/** Absolute path to the assets/ directory (reference images). */
export const ASSETS_DIR = join(PACKAGE_ROOT, "assets");

/** Absolute path to the default output/ directory. */
export const OUTPUT_DIR = join(PACKAGE_ROOT, "output");

/**
 * Load .env from the package root. Idempotent — safe to call from every
 * entrypoint; dotenv only populates vars that aren't already set.
 */
export function loadEnv() {
  dotenv.config({ path: join(PACKAGE_ROOT, ".env") });
}

/**
 * Minimal CLI option parser shared by all entrypoints.
 * Mutates `args` in place, removing the flag + its value.
 *
 * @param {string[]} args - process.argv.slice(2)
 * @param {string} flag - e.g. "--name"
 * @returns {string|null} the value, or null if absent
 */
export function findOption(args, flag) {
  const i = args.indexOf(flag);
  if (i === -1) return null;
  const v = args[i + 1] ?? "";
  args.splice(i, 2);
  return v;
}

/**
 * Resolve an output directory from an env var, falling back to a default
 * path under the package root.
 *
 * @param {string} envVar - e.g. "CHAR_OUTPUT_DIR"
 * @param {string} defaultSubpath - e.g. "output/characters"
 * @returns {string} absolute path
 */
export function resolveOutputDir(envVar, defaultSubpath) {
  return process.env[envVar] || join(PACKAGE_ROOT, defaultSubpath);
}

/**
 * Filter an array of entries by --only and --skip CLI flags.
 * Both flags expect comma-separated IDs; can be null if absent.
 * @param {{ id: string }[]} entries
 * @param {string|null} only
 * @param {string|null} skip
 * @returns {any[]}
 */
export function filterEntries(entries, only, skip) {
  let result = entries;
  if (only) {
    const ids = new Set(only.split(",").map((s) => s.trim()).filter(Boolean));
    result = result.filter((e) => ids.has(e.id));
  }
  if (skip) {
    const ids = new Set(skip.split(",").map((s) => s.trim()).filter(Boolean));
    result = result.filter((e) => !ids.has(e.id));
  }
  return result;
}

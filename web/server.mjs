#!/usr/bin/env node
/**
 * Local web UI for the character animation pipeline.
 *
 * Provides:
 *   GET  /                  → SPA shell
 *   GET  /api/config        → read .env (parsed key=value)
 *   PUT  /api/config        → write .env
 *   GET  /api/characters    → list any subdir of output/characters/ that has a metadata.json
 *   GET  /api/characters/:id → metadata for one character
 *   GET  /api/stream        → SSE: live stdout of the running generation
 *   POST /api/generate      → spawn the pipeline as a child process
 *   GET  /output/...        → static files from the output directory
 *
 * Default bind: 127.0.0.1:3000 (override with WEB_HOST / WEB_PORT).
 *
 * NOTE: This is a dev tool. The /api/config endpoint writes to .env, which
 * contains API keys. Do NOT expose this server to untrusted networks.
 */

import express from "express";
import multer from "multer";
import { spawn } from "child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, unlinkSync, statSync } from "fs";
import { join, dirname, resolve, basename, extname } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PACKAGE_ROOT = resolve(__dirname, "..");
const PUBLIC_DIR = join(__dirname, "public");
const OUTPUT_DIR = join(PACKAGE_ROOT, "output");
const CHARACTERS_DIR = join(OUTPUT_DIR, "characters");
const STABLE_SHEETS_DIR = join(CHARACTERS_DIR, "spritesheets");
const ENV_PATH = join(PACKAGE_ROOT, ".env");
const UPLOAD_DIR = join(OUTPUT_DIR, ".uploads");

mkdirSync(UPLOAD_DIR, { recursive: true });

// ── .env helpers ────────────────────────────────────────────────────────────

const ENV_KEYS = [
  "IMAGE_GEN_PROVIDER",
  "IMAGE_GEN_BASE_URL",
  "IMAGE_GEN_API_KEY",
  "IMAGE_GEN_MODEL",
  "IMAGE_GEN_TIMEOUT_MS",
  "CHAR_OUTPUT_DIR",
];

function readEnvFile() {
  if (!existsSync(ENV_PATH)) return {};
  const raw = readFileSync(ENV_PATH, "utf-8");
  const out = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    let v = trimmed.slice(eq + 1).trim();
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    out[k] = v;
  }
  return out;
}

function writeEnvFile(values) {
  const allowed = new Set(ENV_KEYS);
  const lines = [
    "# Written by web UI — " + new Date().toISOString(),
    "",
  ];
  for (const k of ENV_KEYS) {
    if (values[k] !== undefined && values[k] !== "") {
      lines.push(`${k}=${values[k]}`);
    }
  }
  for (const k of Object.keys(values)) {
    if (!allowed.has(k)) {
      lines.push(`# ignored (unknown key): ${k}=${values[k]}`);
    }
  }
  writeFileSync(ENV_PATH, lines.join("\n") + "\n");
}

// ── Character library ──────────────────────────────────────────────────────

function listCharacters() {
  const result = [];
  if (!existsSync(CHARACTERS_DIR)) return result;
  for (const entry of readdirSync(CHARACTERS_DIR)) {
    if (entry === "spritesheets") continue;            // stable-copy dir, not a character
    if (entry === "characters.json") continue;         // the index file itself
    if (entry.startsWith(".")) continue;               // hidden files (e.g. .DS_Store)
    const dir = join(CHARACTERS_DIR, entry);
    if (!statSync(dir).isDirectory()) continue;
    const metaPath = join(dir, "metadata.json");
    if (!existsSync(metaPath)) continue;
    try {
      const metadata = JSON.parse(readFileSync(metaPath, "utf-8"));
      result.push({
        id: metadata.id || entry.replace(/^char_/, ""),
        dirName: entry,
        name: metadata.name,
        createdAt: metadata.createdAt,
        frameWidth: metadata.frameWidth,
        frameHeight: metadata.frameHeight,
        hasRaw: existsSync(join(dir, "spritesheet-raw.png")),
        hasSheet: existsSync(join(dir, "spritesheet.png")),
      });
    } catch {
      // skip malformed entries
    }
  }
  result.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  return result;
}

function listStableSheets() {
  if (!existsSync(STABLE_SHEETS_DIR)) return [];
  const out = [];
  for (const entry of readdirSync(STABLE_SHEETS_DIR)) {
    if (!entry.endsWith("-spritesheet.png")) continue;
    const id = entry.replace(/-spritesheet\.png$/, "");
    out.push({ id, metaPath: join(STABLE_SHEETS_DIR, `${id}-metadata.json`) });
  }
  return out;
}

function loadCharacterById(id) {
  // Try the id as-is (covers hand-named dirs like 祢豆子), then with the
  // CLI-default char_ prefix, then the batch-mode stable copies.
  const candidates = [join(CHARACTERS_DIR, id)];
  if (!id.startsWith("char_")) candidates.push(join(CHARACTERS_DIR, `char_${id}`));
  candidates.push(join(STABLE_SHEETS_DIR, `${id}-spritesheet.png`));
  candidates.push(join(STABLE_SHEETS_DIR, `${id}-metadata.json`));
  for (const c of candidates) {
    if (!existsSync(c)) continue;
    if (c.endsWith("metadata.json")) {
      return {
        source: "stable",
        sheetUrl: `/output/characters/spritesheets/${id}-spritesheet.png`,
        metadata: JSON.parse(readFileSync(c, "utf-8")),
      };
    }
    if (statSync(c).isDirectory()) {
      const metaPath = join(c, "metadata.json");
      if (!existsSync(metaPath)) continue;
      const out = {
        source: "character",
        dir: c,
        sheetUrl: `/output/characters/${basename(c)}/spritesheet.png`,
        metadata: JSON.parse(readFileSync(metaPath, "utf-8")),
      };
      if (existsSync(join(c, "spritesheet-raw.png"))) {
        out.rawUrl = `/output/characters/${basename(c)}/spritesheet-raw.png`;
      }
      return out;
    }
  }
  return null;
}

// ── SSE progress stream ────────────────────────────────────────────────────

const sseClients = new Set();
let activeJob = null;

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try { res.write(payload); } catch { sseClients.delete(res); }
  }
}

function startGeneration({ args, referenceImagePath }) {
  if (activeJob) {
    return {
      ok: false,
      error: "Another generation is already running",
      runningForMs: Date.now() - activeJob.startedAt,
    };
  }
  const nodeArgs = [
    "src/character/index.mjs",
    ...args,
  ];
  if (referenceImagePath) {
    nodeArgs.push("--reference-image", referenceImagePath);
  }
  const child = spawn("node", nodeArgs, {
    cwd: PACKAGE_ROOT,
    env: { ...process.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const startedAt = Date.now();
  activeJob = { child, startedAt };
  broadcast("start", { pid: child.pid, startedAt, args: nodeArgs });
  const sendLine = (stream) => (chunk) => {
    const text = chunk.toString("utf-8");
    for (const line of text.split(/\r?\n/)) {
      if (line) broadcast("log", { stream, line });
    }
  };
  child.stdout.on("data", sendLine("stdout"));
  child.stderr.on("data", sendLine("stderr"));
  child.on("close", (code, signal) => {
    const durationMs = Date.now() - startedAt;
    activeJob = null;
    broadcast("done", { code, signal, durationMs });
  });
  child.on("error", (err) => {
    broadcast("error", { message: err.message });
    activeJob = null;
  });
  return { ok: true, pid: child.pid };
}

// ── App ────────────────────────────────────────────────────────────────────

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(PUBLIC_DIR));

// Generated assets (sprite sheets, metadata.json) — read-only static.
app.use("/output", express.static(OUTPUT_DIR, { fallthrough: true }));

const upload = multer({
  dest: UPLOAD_DIR,
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (/^image\//.test(file.mimetype)) cb(null, true);
    else cb(new Error(`unsupported mime type: ${file.mimetype}`));
  },
});

app.get("/api/config", (_req, res) => {
  res.json({ values: readEnvFile(), keys: ENV_KEYS, path: ENV_PATH });
});

app.put("/api/config", (req, res) => {
  const body = req.body || {};
  if (typeof body.values !== "object" || body.values === null) {
    return res.status(400).json({ error: "body.values must be an object" });
  }
  try {
    writeEnvFile(body.values);
    res.json({ ok: true, values: readEnvFile() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/characters", (_req, res) => {
  res.json({
    characters: listCharacters(),
    stable: listStableSheets(),
    charactersDir: CHARACTERS_DIR,
  });
});

app.get("/api/characters/:id", (req, res) => {
  const data = loadCharacterById(req.params.id);
  if (!data) return res.status(404).json({ error: "not found" });
  res.json(data);
});

app.get("/api/stream", (req, res) => {
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.flushHeaders?.();
  sseClients.add(res);
  res.write(`event: hello\ndata: ${JSON.stringify({ busy: !!activeJob })}\n\n`);
  const ping = setInterval(() => {
    try { res.write(": ping\n\n"); } catch { /* noop */ }
  }, 15000);
  req.on("close", () => {
    clearInterval(ping);
    sseClients.delete(res);
  });
});

app.post("/api/generate", upload.single("referenceImage"), (req, res) => {
  const b = req.body || {};
  const description = (b.description || "").trim();
  if (!description) {
    if (req.file) unlinkSync(req.file.path);
    return res.status(400).json({ error: "description is required" });
  }
  const args = [];
  if (b.name) args.push("--name", b.name);
  if (b.role) args.push("--role", b.role);
  if (b.worldVisualContext) args.push("--world-visual-context", b.worldVisualContext);
  if (b.ipSource) args.push("--ip-source", b.ipSource);
  args.push(description);
  let refPath = null;
  if (req.file) {
    // Rename the multer tmp upload to a stable name so the spawned child can
    // read it via the absolute path. The child runs synchronously (CLI),
    // so the file must exist until the pipeline returns. We don't try to
    // clean it up here — output/.uploads/ is gitignored and accumulates.
    const stableName = `ref_${Date.now()}${extname(req.file.originalname || ".png")}`;
    const stablePath = join(UPLOAD_DIR, stableName);
    try {
      const data = readFileSync(req.file.path);
      writeFileSync(stablePath, data);
      unlinkSync(req.file.path);
      refPath = stablePath;
    } catch (err) {
      // fall back to the multer tmp path
      refPath = req.file.path;
    }
  }
  const result = startGeneration({ args, referenceImagePath: refPath });
  if (!result.ok) {
    if (req.file) try { unlinkSync(req.file.path); } catch {}
    return res.status(409).json(result);
  }
  res.json({ ok: true, pid: result.pid });
});

app.use((err, _req, res, _next) => {
  console.error("[web] error:", err);
  res.status(err.status || 500).json({ error: err.message });
});

const HOST = process.env.WEB_HOST || "127.0.0.1";
const PORT = parseInt(process.env.WEB_PORT || "3000", 10);
app.listen(PORT, HOST, () => {
  console.log(`[web] Character Anim Forge UI listening on http://${HOST}:${PORT}`);
  console.log(`[web] Open this URL in a browser. Default config: ${ENV_PATH}`);
});

/* ── Tabs ─────────────────────────────────────────────────────────── */

const tabs = document.getElementById("tabs");
const panels = document.querySelectorAll(".panel");
tabs.addEventListener("click", (e) => {
  const btn = e.target.closest(".tab");
  if (!btn) return;
  const name = btn.dataset.tab;
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === btn));
  panels.forEach((p) => (p.hidden = p.dataset.panel !== name));
  if (name === "library") refreshLibrary();
  if (name === "config") loadConfig();
});

/* ── SSE log stream ───────────────────────────────────────────────── */

const logEl = document.getElementById("log");
const runBtn = document.getElementById("run-btn");
const runStatus = document.getElementById("run-status");
const resultEl = document.getElementById("result");
const resultSheet = document.getElementById("result-sheet");
const resultRaw = document.getElementById("result-raw");
const resultMeta = document.getElementById("result-meta");
const openLibraryBtn = document.getElementById("open-library");

let busy = false;
let startTime = 0;
let ticker = null;

const sse = new EventSource("/api/stream");
sse.addEventListener("hello", (e) => {
  const { busy: b } = JSON.parse(e.data);
  if (b) setBusy(true);
});
sse.addEventListener("start", (e) => {
  const { startedAt } = JSON.parse(e.data);
  logEl.innerHTML = "";
  resultEl.hidden = true;
  startTime = startedAt || Date.now();
  if (ticker) clearInterval(ticker);
  appendLog("system", "▶ 管线启动");
  updateTicker();
  ticker = setInterval(updateTicker, 1000);
});
sse.addEventListener("log", (e) => {
  const { stream, line } = JSON.parse(e.data);
  appendLog(stream, line);
});
sse.addEventListener("done", (e) => {
  const { code, durationMs } = JSON.parse(e.data);
  finishRun(`■ 退出码 ${code}（${(durationMs / 1000).toFixed(1)}s）`);
});
sse.addEventListener("error", (e) => {
  try {
    const { message } = JSON.parse(e.data);
    appendLog("stderr", `[server error] ${message}`);
  } catch { /* connection blip */ }
});

function appendLog(stream, line) {
  const div = document.createElement("div");
  div.className = `log-line log-${stream}`;
  div.textContent = line;
  logEl.appendChild(div);
  logEl.scrollTop = logEl.scrollHeight;
}

function updateTicker() {
  const elapsed = Math.max(0, Math.round((Date.now() - startTime) / 1000));
  runStatus.textContent = `生成中... ${elapsed}s`;
}

function setBusy(b) {
  busy = b;
  runBtn.disabled = b;
  if (!b) {
    if (ticker) { clearInterval(ticker); ticker = null; }
    runStatus.textContent = "";
  }
}

function finishRun(summary) {
  if (ticker) { clearInterval(ticker); ticker = null; }
  busy = false;
  runBtn.disabled = false;
  runStatus.textContent = "完成";
  appendLog("system", summary);
}

/* ── Generate form ────────────────────────────────────────────────── */

document.getElementById("generate-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (busy) return;
  const form = e.currentTarget;
  const fd = new FormData(form);
  // Optimistic UI: clear the old log and lock the form BEFORE the request goes
  // out, so the user gets instant feedback even if the server returns 409 or
  // the API call is slow.
  logEl.innerHTML = "";
  resultEl.hidden = true;
  busy = true;
  runBtn.disabled = true;
  runStatus.textContent = "提交中...";
  appendLog("system", "▶ 提交中...（等管线启动事件）");
  try {
    const r = await fetch("/api/generate", { method: "POST", body: fd });
    const data = await r.json();
    if (!r.ok) {
      const runningFor = data.runningForMs ? `（已有任务跑 ${Math.round(data.runningForMs / 1000)}s）` : "";
      throw new Error(`${data.error || `HTTP ${r.status}`}${runningFor}`);
    }
    pollForLatestResult();
  } catch (err) {
    finishRun(`✗ 启动失败：${err.message}`);
  }
});

async function pollForLatestResult() {
  // After SSE "done" fires, look up the newest character dir
  const onceDone = () => {
    sse.removeEventListener("done", onceDone);
    runStatus.textContent = "完成";
    fetch("/api/characters")
      .then((r) => r.json())
      .then(({ characters }) => {
        if (!characters.length) return;
        const latest = characters[0];
        resultEl.hidden = false;
        const base = `/output/characters/${latest.dirName}/`;
        resultSheet.href = base + "spritesheet.png";
        resultSheet.textContent = "spritesheet.png";
        const rawWrap = resultRaw.parentElement;
        if (latest.hasRaw) {
          resultRaw.href = base + "spritesheet-raw.png";
          resultRaw.textContent = "spritesheet-raw.png";
          rawWrap.hidden = false;
        } else {
          rawWrap.hidden = true;
        }
        resultMeta.href = base + "metadata.json";
        resultMeta.textContent = "metadata.json";
        openLibraryBtn.onclick = () => {
          switchTab("library");
          setTimeout(() => openCharacter(latest.dirName), 200);
        };
      });
  };
  sse.addEventListener("done", onceDone);
}

function switchTab(name) {
  document.querySelector(`.tab[data-tab="${name}"]`).click();
}

/* ── Library ──────────────────────────────────────────────────────── */

const libraryList = document.getElementById("library-list");
const detailCard = document.getElementById("library-detail");
const detailName = document.getElementById("detail-name");
const detailSummary = document.getElementById("detail-meta-summary");
const sheetCanvas = document.getElementById("sheet-canvas");
const animSelect = document.getElementById("anim-select");
const playBtn = document.getElementById("play-btn");
const playerInfo = document.getElementById("player-info");

document.getElementById("refresh-library").addEventListener("click", refreshLibrary);

let sheetImage = null;
let currentMetadata = null;
let playTimer = null;

async function refreshLibrary() {
  libraryList.innerHTML = '<p class="muted">加载中...</p>';
  try {
    const r = await fetch("/api/characters");
    const data = await r.json();
    if (!data.characters.length && !data.stable.length) {
      libraryList.innerHTML = '<p class="muted">还没有生成过任何角色。先去 <em>生成</em> 标签页跑一条。</p>';
      return;
    }
    libraryList.innerHTML = "";
    for (const c of data.characters) {
      const tile = document.createElement("button");
      tile.className = "lib-tile";
      const thumb = c.hasSheet
        ? `/output/characters/${c.dirName}/spritesheet.png`
        : null;
      tile.innerHTML = `
        ${thumb ? `<img src="${thumb}" alt="" />` : '<div class="lib-thumb-placeholder">无图</div>'}
        <div class="lib-tile-body">
          <div class="lib-name">${escapeHtml(c.name || c.id)}</div>
          <div class="muted">${c.id}</div>
          <div class="muted">${c.frameWidth || "?"}×${c.frameHeight || "?"} · ${formatTime(c.createdAt)}</div>
        </div>`;
      tile.onclick = () => openCharacter(c.dirName);
      libraryList.appendChild(tile);
    }
  } catch (err) {
    libraryList.innerHTML = `<p class="error">${err.message}</p>`;
  }
}

async function openCharacter(id) {
  detailCard.hidden = false;
  detailName.textContent = id;
  detailSummary.textContent = "加载中...";
  try {
    const r = await fetch(`/api/characters/${encodeURIComponent(id)}`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    currentMetadata = data.metadata;
    detailSummary.innerHTML = `
      <strong>${escapeHtml(data.metadata.name || id)}</strong> ·
      <span class="muted">${data.metadata.id || id}</span> ·
      ${data.metadata.frameWidth}×${data.metadata.frameHeight}
    `;
    sheetImage = await loadImage(data.sheetUrl);
    populateAnimations();
    drawFrame(currentMetadata.animations["walk-left"].start);
  } catch (err) {
    detailSummary.innerHTML = `<span class="error">${err.message}</span>`;
  }
}

function populateAnimations() {
  animSelect.innerHTML = "";
  for (const name of Object.keys(currentMetadata.animations)) {
    const opt = document.createElement("option");
    opt.value = name;
    opt.textContent = name;
    animSelect.appendChild(opt);
  }
  animSelect.value = "walk-left";
}

function getSelectedFrames() {
  const name = animSelect.value;
  const def = currentMetadata.animations[name];
  if (typeof def.frame === "number") return [def.frame];
  const out = [];
  for (let i = def.start; i <= def.end; i++) out.push(i);
  return out;
}

function drawFrame(index) {
  if (!sheetImage) return;
  const { frameWidth, frameHeight, columns } = currentMetadata;
  const col = index % columns;
  const row = Math.floor(index / columns);
  // Scale up the canvas to make small sheets viewable
  const scale = Math.max(1, Math.floor(320 / frameWidth));
  sheetCanvas.width = frameWidth * scale;
  sheetCanvas.height = frameHeight * scale;
  const ctx = sheetCanvas.getContext("2d");
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, sheetCanvas.width, sheetCanvas.height);
  ctx.drawImage(
    sheetImage,
    col * frameWidth, row * frameHeight, frameWidth, frameHeight,
    0, 0, sheetCanvas.width, sheetCanvas.height,
  );
  playerInfo.textContent = `frame #${index} (col=${col}, row=${row})`;
}

playBtn.addEventListener("click", () => {
  if (playTimer) {
    clearInterval(playTimer);
    playTimer = null;
    playBtn.textContent = "▶ 播放";
    return;
  }
  const frames = getSelectedFrames();
  if (!frames.length) return;
  let i = 0;
  const fps = currentMetadata.animations[animSelect.value].frameRate || 8;
  playTimer = setInterval(() => {
    drawFrame(frames[i % frames.length]);
    i++;
  }, 1000 / fps);
  playBtn.textContent = "⏸ 暂停";
});

animSelect.addEventListener("change", () => {
  if (playTimer) { clearInterval(playTimer); playTimer = null; playBtn.textContent = "▶ 播放"; }
  drawFrame(getSelectedFrames()[0]);
});

/* ── Config ───────────────────────────────────────────────────────── */

const configForm = document.getElementById("config-form");
const configFields = document.getElementById("config-fields");
const configReload = document.getElementById("config-reload");
const configStatus = document.getElementById("config-status");
const envPathEl = document.getElementById("env-path");

const CONFIG_DESCRIPTIONS = {
  IMAGE_GEN_PROVIDER: "Provider：留空=OpenAI 兼容 (默认)；google-native / one-route / local",
  IMAGE_GEN_BASE_URL: "API 基础 URL（必填）",
  IMAGE_GEN_API_KEY: "API Key（必填）",
  IMAGE_GEN_MODEL: "模型 id（必填）",
  IMAGE_GEN_TIMEOUT_MS: "生成超时（毫秒），默认 180000",
  CHAR_OUTPUT_DIR: "角色输出目录覆盖，留空用默认 output/characters",
};

configReload.addEventListener("click", loadConfig);
configForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!confirm("保存将覆盖 .env 里的现有配置（API Key 等）。确定？")) return;
  const values = {};
  for (const el of configFields.querySelectorAll("input,textarea")) {
    values[el.name] = el.value;
  }
  configStatus.textContent = "保存中...";
  const r = await fetch("/api/config", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ values }),
  });
  const data = await r.json();
  if (!r.ok) {
    configStatus.textContent = data.error || `HTTP ${r.status}`;
    return;
  }
  configStatus.textContent = "已保存 ✓";
  // refresh fields with returned canonical values
  renderConfigFields(data.values);
});

async function loadConfig() {
  configStatus.textContent = "加载中...";
  const r = await fetch("/api/config");
  const data = await r.json();
  envPathEl.textContent = data.path;
  renderConfigFields(data.values);
  configStatus.textContent = "";
}

function renderConfigFields(values) {
  configFields.innerHTML = "";
  for (const key of (window.__envKeys || [])) { /* keep for ref */ }
  // We don't have the order from /api/config.values (it's an object), so the
  // server-rendered list from a previous call would be stale. Use a fixed order:
  const ORDER = [
    "IMAGE_GEN_PROVIDER",
    "IMAGE_GEN_BASE_URL",
    "IMAGE_GEN_API_KEY",
    "IMAGE_GEN_MODEL",
    "IMAGE_GEN_TIMEOUT_MS",
    "CHAR_OUTPUT_DIR",
  ];
  for (const key of ORDER) {
    const label = document.createElement("label");
    const v = values[key] ?? "";
    const isSecret = key.includes("API_KEY");
    label.innerHTML = `
      <span>${key}</span>
      <input name="${key}" type="${isSecret ? "password" : "text"}" value="${escapeAttr(v)}"
        placeholder="${key === "IMAGE_GEN_PROVIDER" ? "(空 = openai-compatible)" : ""}" />
      <small>${CONFIG_DESCRIPTIONS[key] || ""}</small>`;
    configFields.appendChild(label);
  }
}

/* ── utils ────────────────────────────────────────────────────────── */

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}
function escapeAttr(s) { return escapeHtml(s); }
function formatTime(iso) {
  if (!iso) return "?";
  try { return new Date(iso).toLocaleString(); } catch { return iso; }
}
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`failed to load image: ${src}`));
    img.src = src;
  });
}

loadConfig();

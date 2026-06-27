/**
 * Image generation client — OpenAI-compatible chat completions with image
 * output, plus optional Google-native (Generative Language API) support.
 *
 * Reads IMAGE_GEN_* env vars. Default: OpenRouter + gemini-3.1-flash-image-preview.
 *
 * Used by the character animation pipeline. The optional `logger` callback
 * is accepted for downstream integrations; this pipeline itself runs without
 * file logging.
 *
 * NOTE: env vars are read lazily inside cfg() so callers can run dotenv.config()
 * at runtime (after this module is imported).
 */

const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";
const DEFAULT_MODEL = "google/gemini-3.1-flash-image-preview";
const DEFAULT_ONE_ROUTE_BASE_URL = "https://image.1route.dev";
const DEFAULT_ONE_ROUTE_MODEL = "gpt-image-2";
const DEFAULT_LOCAL_BASE_URL = "http://localhost:7860/v1";
const DEFAULT_LOCAL_MODEL = "gemini-2.5-flash-image";
const DEFAULT_MAX_RETRIES = 2;

const cfg = () => {
  const provider = (process.env.IMAGE_GEN_PROVIDER || "").trim().toLowerCase();
  const oneRoute = provider === "one-route" || provider === "oneroute" || provider === "1route";
  const local = provider === "local";
  return {
    model: process.env.IMAGE_GEN_MODEL || (oneRoute ? DEFAULT_ONE_ROUTE_MODEL : local ? DEFAULT_LOCAL_MODEL : DEFAULT_MODEL),
    baseUrl: process.env.IMAGE_GEN_BASE_URL || (oneRoute ? DEFAULT_ONE_ROUTE_BASE_URL : local ? DEFAULT_LOCAL_BASE_URL : DEFAULT_BASE_URL),
    provider,
    defaultTimeoutMs: parseInt(process.env.IMAGE_GEN_TIMEOUT_MS || "180000", 10),
  };
};

// ─── Provider detection (OpenAI-compatible vs. Google native) ───────────────

function useGoogleNativeProvider(c) {
  return (
    c.provider === "google-native" ||
    c.provider === "google" ||
    (!c.provider && c.baseUrl.includes("generativelanguage.googleapis.com"))
  );
}

function useOneRouteProvider(c) {
  return c.provider === "one-route" || c.provider === "oneroute" || c.provider === "1route";
}

function getGoogleNativeBaseUrl(c) {
  const trimmed = c.baseUrl.replace(/\/+$/, "");
  return trimmed.endsWith("/openai")
    ? trimmed.slice(0, -"/openai".length)
    : trimmed;
}

function getGoogleNativeModel(c) {
  return c.model.replace(/^google\//, "").replace(/^models\//, "");
}

function buildGoogleNativeUrl(c, apiKey) {
  const model = encodeURIComponent(getGoogleNativeModel(c));
  return `${getGoogleNativeBaseUrl(c)}/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
}

function buildGoogleNativeBody(parts) {
  return {
    contents: [{ role: "user", parts }],
    generationConfig: {
      responseModalities: ["TEXT", "IMAGE"],
    },
  };
}

async function postGoogleNativeImage(parts, { apiKey, signal, c }) {
  return fetch(buildGoogleNativeUrl(c, apiKey), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(buildGoogleNativeBody(parts)),
    signal,
  });
}

// ─── 1Route job API ────────────────────────────────────────────────────────

const ONE_ROUTE_PROMPT_GUARD = "Use the following text as the complete prompt. Do not rewrite it:";
const ONE_ROUTE_IMAGE_SIZE = {
  "1K": { shortSide: 1024 },
  "2K": { shortSide: 2048 },
  "4K": { longSide: 3840 },
};

function getOneRouteBaseUrl(c) {
  return c.baseUrl.replace(/\/+$/, "");
}

function oneRouteUrl(c, path) {
  return `${getOneRouteBaseUrl(c)}${path}`;
}

function oneRouteHeaders(apiKey, extra = {}) {
  return {
    Authorization: `Bearer ${apiKey}`,
    "Cache-Control": "no-store, no-cache, max-age=0",
    Pragma: "no-cache",
    ...extra,
  };
}

function parseAspectRatio(aspectRatio) {
  const [w, h] = String(aspectRatio || "1:1")
    .split(":")
    .map((v) => Number(v.trim()));
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    return { w: 1, h: 1 };
  }
  return { w, h };
}

function roundToMultiple(value, multiple = 16) {
  return Math.max(multiple, Math.round(value / multiple) * multiple);
}

function formatOneRouteSize({ aspectRatio = "1:1", imageSize } = {}) {
  const tier = ONE_ROUTE_IMAGE_SIZE[String(imageSize || "").toUpperCase()];
  if (!tier) return "auto";

  const { w, h } = parseAspectRatio(aspectRatio);
  if (w === h) {
    const side = tier.longSide || tier.shortSide;
    return `${side}x${side}`;
  }

  if (tier.longSide) {
    const width = w >= h ? tier.longSide : roundToMultiple(tier.longSide * (w / h));
    const height = h > w ? tier.longSide : roundToMultiple(tier.longSide * (h / w));
    return `${width}x${height}`;
  }

  const width = w >= h ? roundToMultiple(tier.shortSide * (w / h)) : tier.shortSide;
  const height = h > w ? roundToMultiple(tier.shortSide * (h / w)) : tier.shortSide;
  return `${width}x${height}`;
}

function buildOneRouteParams({ aspectRatio, imageSize } = {}) {
  return Object.fromEntries(
    Object.entries({
      size: formatOneRouteSize({ aspectRatio, imageSize }),
      output_format: "png",
      moderation: "auto",
      quality: "auto",
      output_compression: null,
      n: 1,
    }).filter(([_, v]) => v != null)
  );
}

async function readOneRouteError(res, fallbackUrl) {
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // Keep the raw text below.
  }
  const error = parsed?.error || parsed;
  const message = error?.message || error?.code || text || res.statusText || "request failed";
  return new Error(`1Route API error ${res.status} at ${fallbackUrl}: ${message}`);
}

async function postOneRouteGenerationJob(prompt, { apiKey, c, params, signal }) {
  const url = oneRouteUrl(c, "/api/images/generations/jobs");
  const res = await fetch(url, {
    method: "POST",
    headers: oneRouteHeaders(apiKey, { "Content-Type": "application/json" }),
    cache: "no-store",
    body: JSON.stringify({
      prompt: `${ONE_ROUTE_PROMPT_GUARD}\n${prompt}`,
      ...params,
    }),
    signal,
  });
  if (!res.ok) throw await readOneRouteError(res, url);
  return res.json();
}

async function postOneRouteEditJob(text, imageBuffers, { apiKey, c, params, signal }) {
  const url = oneRouteUrl(c, "/api/images/edits/jobs");
  const form = new FormData();
  form.append("prompt", `${ONE_ROUTE_PROMPT_GUARD}\n${text}`);
  form.append("size", "auto");
  form.append("output_format", params.output_format);
  form.append("moderation", params.moderation);
  form.append("quality", params.quality);
  const buffers = Array.isArray(imageBuffers) ? imageBuffers : [imageBuffers];
  buffers.forEach((buf, i) => {
    form.append("image[]", new Blob([buf], { type: "image/png" }), `input-${i + 1}.png`);
  });

  const res = await fetch(url, {
    method: "POST",
    headers: oneRouteHeaders(apiKey),
    cache: "no-store",
    body: form,
    signal,
  });
  if (!res.ok) throw await readOneRouteError(res, url);
  return res.json();
}

function parseServerSentEvents(chunk) {
  let name = "message";
  const dataLines = [];
  for (const line of chunk.split(/\r?\n/)) {
    if (line.startsWith("event:")) name = line.slice(6).trim();
    if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
  }
  const dataText = dataLines.join("\n");
  let data = {};
  if (dataText) {
    try {
      data = JSON.parse(dataText);
    } catch {
      data = { message: dataText };
    }
  }
  return { name, data };
}

async function waitForOneRouteJob(jobId, { apiKey, c, signal }) {
  const url = oneRouteUrl(c, `/api/images/jobs/${encodeURIComponent(jobId)}/events`);
  const MAX_RECONNECTS = 5;
  let reconnects = 0;
  for (;;) {
    const res = await fetch(url, {
      method: "GET",
      headers: oneRouteHeaders(apiKey),
      cache: "no-store",
      signal,
    });
    if (!res.ok) throw await readOneRouteError(res, url);

    const reader = res.body?.getReader();
    if (!reader) throw new Error("1Route event stream is not readable");
    const decoder = new TextDecoder();
    let pending = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
        let splitIndex = pending.indexOf("\n\n");
        while (splitIndex !== -1) {
          const rawEvent = pending.slice(0, splitIndex);
          pending = pending.slice(splitIndex + 2);
          const event = parseServerSentEvents(rawEvent);
          if (event.name === "succeeded" || event.name === "failed" || event.name === "cancelled") {
            return event.data;
          }
          splitIndex = pending.indexOf("\n\n");
        }
      }
    } finally {
      reader.releaseLock();
    }
    reconnects++;
    if (reconnects > MAX_RECONNECTS) {
      throw new Error(`1Route job ${jobId} SSE stream disconnected after ${MAX_RECONNECTS} reconnects`);
    }
    // Exponential backoff: 1.5s, 3s, 6s, 12s, 24s
    await new Promise(r => setTimeout(r, Math.min(1500 * (2 ** (reconnects - 1)), 30000)));
  }
}

async function fetchOneRouteJobResult(jobId, { apiKey, c, signal }) {
  const url = oneRouteUrl(c, `/api/images/jobs/${encodeURIComponent(jobId)}/result`);
  const res = await fetch(url, {
    method: "GET",
    headers: oneRouteHeaders(apiKey),
    cache: "no-store",
    signal,
  });
  if (!res.ok) throw await readOneRouteError(res, url);
  return res.json();
}

async function runOneRouteJob(createJob, { apiKey, c, signal }) {
  const job = await createJob();
  if (!job?.jobId) throw new Error("1Route did not return a jobId");
  const status = await waitForOneRouteJob(job.jobId, { apiKey, c, signal });
  if (status?.status === "failed") {
    throw new Error(status.error?.message || "1Route image generation failed");
  }
  if (status?.status === "cancelled") {
    throw new Error(status.error?.message || "1Route image generation was cancelled");
  }
  return fetchOneRouteJobResult(job.jobId, { apiKey, c, signal });
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function resolveRequestTimeoutMs(requestTimeoutMs, timeoutEnvKey) {
  if (Number.isFinite(requestTimeoutMs) && requestTimeoutMs > 0) {
    return requestTimeoutMs;
  }
  if (timeoutEnvKey && process.env[timeoutEnvKey]) {
    const parsed = parseInt(process.env[timeoutEnvKey], 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return cfg().defaultTimeoutMs;
}

async function withRetry(fn, { maxRetries, logStep }) {
  const attempts = Math.max(1, maxRetries);
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt < attempts) {
        console.warn(`[${logStep}] Attempt ${attempt} failed (${e.message}), retrying...`);
        continue;
      }
      throw e;
    }
  }
}

// ─── Public API ─────────────────────────────────────────────────────────────

/**
 * Text-to-image generation.
 *
 * @param {string} prompt
 * @param {object} [options]
 * @param {string} [options.aspectRatio="16:9"]
 * @param {string} [options.imageSize] - e.g. "1K", "2K", "4K". If omitted, no
 *   image_size is sent to the provider.
 * @param {number} [options.maxRetries=2]
 * @param {number} [options.requestTimeoutMs]
 * @param {string} [options.timeoutEnvKey]
 * @param {string} [options.logStep="flash-img-gen"]
 * @param {object} [options.logger] - optional { onCall, onResponse, onError }
 * @returns {Promise<Buffer>} PNG image buffer
 */
export async function generateImage(
  prompt,
  {
    aspectRatio = "16:9",
    imageSize,
    maxRetries = DEFAULT_MAX_RETRIES,
    requestTimeoutMs,
    timeoutEnvKey,
    logStep = "flash-img-gen",
    logger = {},
  } = {},
) {
  return withRetry(
    async () => {
      const c = cfg();
      const API_KEY = process.env.IMAGE_GEN_API_KEY || "";
      logger.onCall?.(logStep, c.model, prompt, [
        `config: aspect=${aspectRatio}${imageSize ? `, size=${imageSize}` : ""}`,
      ]);
      const timeoutMs = resolveRequestTimeoutMs(requestTimeoutMs, timeoutEnvKey);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const nativePrompt = useGoogleNativeProvider(c)
          ? `${prompt}\n\nGenerate the image in ${aspectRatio} aspect ratio.`
          : prompt;
        if (useOneRouteProvider(c)) {
          const data = await runOneRouteJob(
            () =>
              postOneRouteGenerationJob(prompt, {
                apiKey: API_KEY,
                c,
                params: buildOneRouteParams({ aspectRatio, imageSize }),
                signal: controller.signal,
              }),
            { apiKey: API_KEY, c, signal: controller.signal },
          );
          const buf = await extractStandardImageBuffer(data);
          logger.onResponse?.(logStep, c.model, "(returned to caller)", buf.length);
          return buf;
        }

        const res = useGoogleNativeProvider(c)
          ? await postGoogleNativeImage([{ text: nativePrompt }], {
              apiKey: API_KEY,
              signal: controller.signal,
              c,
            })
          : await fetch(`${c.baseUrl}/chat/completions`, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${API_KEY}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                model: c.model,
                messages: [{ role: "user", content: prompt }],
                modalities: ["image", "text"],
                image_config: {
                  aspect_ratio: aspectRatio,
                  ...(imageSize ? { image_size: imageSize } : {}),
                },
              }),
              signal: controller.signal,
            });

        if (!res.ok) {
          const err = await res.text();
          const error = new Error(`Image Gen API error ${res.status}: ${err}`);
          logger.onError?.(logStep, error);
          throw error;
        }

        const data = await res.json();
        const buf = useGoogleNativeProvider(c)
          ? extractGoogleNativeImageBuffer(data)
          : await extractStandardImageBuffer(data);
        logger.onResponse?.(logStep, c.model, "(returned to caller)", buf.length);
        return buf;
      } catch (e) {
        if (e.name === "AbortError") {
          const error = new Error(`Image Gen request timed out after ${timeoutMs / 1000}s`);
          logger.onError?.(logStep, error);
          throw error;
        }
        throw e;
      } finally {
        clearTimeout(timer);
      }
    },
    { maxRetries, logStep },
  );
}

/**
 * Image editing: pass one or more source images + text instruction → modified
 * image. Multiple images are sent in order — the first is treated as the
 * "primary" reference (e.g. layout/pose template) and any extras as secondary
 * (e.g. a user-supplied character concept). The model's behaviour with
 * multiple images depends on the provider.
 *
 * @param {string} text - editing instruction
 * @param {Buffer | Buffer[]} imageInput - one source image, or an ordered
 *   array of source images. All providers (OpenAI-compatible, Google native,
 *   1Route) accept multiple inputs.
 * @param {object} [options]
 * @param {string} [options.imageSize] - e.g. "1K", "2K". If omitted, not sent.
 * @param {number} [options.maxRetries=2]
 * @param {number} [options.requestTimeoutMs]
 * @param {string} [options.timeoutEnvKey]
 * @param {string} [options.logStep="flash-img-edit"]
 * @param {object} [options.logger] - optional { onCall, onResponse, onError }
 * @returns {Promise<Buffer>} PNG image buffer
 */
export async function editImage(
  text,
  imageInput,
  {
    imageSize,
    maxRetries = DEFAULT_MAX_RETRIES,
    requestTimeoutMs,
    timeoutEnvKey,
    logStep = "flash-img-edit",
    logger = {},
  } = {},
) {
  const imageBuffers = Array.isArray(imageInput) ? imageInput : [imageInput];
  if (imageBuffers.length === 0 || !imageBuffers[0]) {
    throw new Error("editImage requires at least one image buffer");
  }

  return withRetry(
    async () => {
      const c = cfg();
      const API_KEY = process.env.IMAGE_GEN_API_KEY || "";
      const totalKb = (imageBuffers.reduce((s, b) => s + b.length, 0) / 1024).toFixed(0);
      logger.onCall?.(
        logStep,
        c.model,
        text,
        [
          `input_images: ${imageBuffers.length} (${totalKb}KB total)`,
          `config: ${imageSize ? `size=${imageSize}` : "default size"}`,
        ],
      );
      const timeoutMs = resolveRequestTimeoutMs(requestTimeoutMs, timeoutEnvKey);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        if (useOneRouteProvider(c)) {
          const data = await runOneRouteJob(
            () =>
              postOneRouteEditJob(text, imageBuffers, {
                apiKey: API_KEY,
                c,
                params: buildOneRouteParams({ imageSize }),
                signal: controller.signal,
              }),
            { apiKey: API_KEY, c, signal: controller.signal },
          );
          const buf = await extractStandardImageBuffer(data);
          logger.onResponse?.(logStep, c.model, "(returned to caller)", buf.length);
          return buf;
        }

        const res = useGoogleNativeProvider(c)
          ? await postGoogleNativeImage(
              [
                { text },
                ...imageBuffers.map((buf) => ({
                  inlineData: { mimeType: "image/png", data: buf.toString("base64") },
                })),
              ],
              { apiKey: API_KEY, signal: controller.signal, c },
            )
          : await fetch(`${c.baseUrl}/chat/completions`, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${API_KEY}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                model: c.model,
                messages: [
                  {
                    role: "user",
                    content: [
                      { type: "text", text },
                      ...imageBuffers.map((buf) => ({
                        type: "image_url",
                        image_url: { url: `data:image/png;base64,${buf.toString("base64")}` },
                      })),
                    ],
                  },
                ],
                modalities: ["image", "text"],
                image_config: { ...(imageSize ? { image_size: imageSize } : {}) },
              }),
              signal: controller.signal,
            });

        if (!res.ok) {
          const err = await res.text();
          const error = new Error(`Image Gen Edit API error ${res.status}: ${err}`);
          logger.onError?.(logStep, error);
          throw error;
        }

        const data = await res.json();
        const buf = useGoogleNativeProvider(c)
          ? extractGoogleNativeImageBuffer(data)
          : await extractStandardImageBuffer(data);
        logger.onResponse?.(logStep, c.model, "(returned to caller)", buf.length);
        return buf;
      } catch (e) {
        if (e.name === "AbortError") {
          const error = new Error(`Image Gen Edit request timed out after ${timeoutMs / 1000}s`);
          logger.onError?.(logStep, error);
          throw error;
        }
        throw e;
      } finally {
        clearTimeout(timer);
      }
    },
    { maxRetries, logStep },
  );
}

// ─── Response parsing ───────────────────────────────────────────────────────

/**
 * Resolve an image URL (data URL, HTTP URL, or raw base64) to a Buffer.
 * Returns null if the URL is empty or cannot be resolved.
 */
async function resolveImageUrl(url) {
  if (!url || typeof url !== 'string') return null;
  // data:image/png;base64,...
  if (url.startsWith('data:')) {
    const b64 = url.replace(/^data:image\/\w+;base64,/, '');
    return b64 ? Buffer.from(b64, 'base64') : null;
  }
  // HTTP(S) URL — fetch the image bytes
  if (url.startsWith('http://') || url.startsWith('https://')) {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const arr = await res.arrayBuffer();
      return Buffer.from(arr);
    } catch {
      return null;
    }
  }
  // Raw base64 blob (only if long enough to plausibly be an image)
  if (/^[A-Za-z0-9+/=]+$/.test(url) && url.length > 100) {
    return Buffer.from(url, 'base64');
  }
  return null;
}

/**
 * Extract the first image Buffer from an OpenAI-compatible chat completions
 * response. Tries common response shapes in a predictable fallback chain:
 *
 *   1. top-level `images` array            — 1Route / custom providers
 *   2. top-level `data` array              — DALL-E / OpenAI Images API
 *   3. choices[0].message                  — standard chat completion
 *      a. message.images[]                 — provider extension (e.g. OpenRouter)
 *      b. message.content (string)         — embedded data: URL or HTTP URL
 *      c. message.content (array)          — parts with type="image_url"
 */
async function extractStandardImageBuffer(data) {
  // ── Debug helper: log response shape on failure ──────────────────────
  const logShape = () => {
    const shape = {};
    if (data) {
      shape.topKeys = Object.keys(data);
      if (data.choices?.[0]?.message) {
        const msg = data.choices[0].message;
        shape.contentType = typeof msg.content;
        shape.contentPreview = typeof msg.content === 'string'
          ? msg.content.slice(0, 200)
          : Array.isArray(msg.content)
            ? msg.content.map(p => ({ type: p.type, urlPrefix: p.image_url?.url?.slice(0, 60) }))
            : null;
        shape.hasImages = !!msg.images;
      }
      if (data.data != null) shape.dataLen = data.data.length;
      if (data.images != null) shape.imagesLen = data.images.length;
    }
    console.warn('[image-client] extractStandardImageBuffer failed, response shape:', JSON.stringify(shape, null, 2));
  };

  // ── 1. Top-level `images` array ──────────────────────────────────────
  const topImages = data?.images;
  if (Array.isArray(topImages) && topImages.length > 0) {
    const val = topImages[0];
    if (typeof val === 'string') {
      const buf = await resolveImageUrl(val);
      if (buf) return buf;
    } else if (typeof val === 'object' && val) {
      const buf = await resolveImageUrl(val.url || val.dataUrl || val.b64_json || val.data);
      if (buf) return buf;
    }
    // If we can't parse this, fall through to other formats
  }

  // ── 2. Top-level `data` array (DALL-E style) ─────────────────────────
  const topData = data?.data;
  if (Array.isArray(topData) && topData.length > 0) {
    const entry = topData[0];
    if (entry?.b64_json) return Buffer.from(entry.b64_json, 'base64');
    if (entry?.url) {
      const buf = await resolveImageUrl(entry.url);
      if (buf) return buf;
    }
  }

  // ── 3. Standard chat completion ──────────────────────────────────────
  const msg = data?.choices?.[0]?.message;
  if (!msg) {
    logShape();
    throw new Error('No message in Image Gen response');
  }

  // 3a. message.images[] (provider extension)
  const msgImages = msg.images;
  if (Array.isArray(msgImages) && msgImages.length > 0) {
    const candidate = msgImages[0];
    const url = candidate?.image_url?.url || candidate?.url || candidate;
    if (typeof url === 'string') {
      const buf = await resolveImageUrl(url);
      if (buf) return buf;
    }
  }

  // 3b. message.content as string — search for embedded image reference
  if (typeof msg.content === 'string' && msg.content) {
    // Try data: URL embedded anywhere in the text
    const dataMatch = msg.content.match(/data:image\/\w+;base64,([A-Za-z0-9+/=]+)/);
    if (dataMatch) return Buffer.from(dataMatch[1], 'base64');
    // Try HTTP URL embedded in the text
    const urlMatch = msg.content.match(/https?:\/\/[^\s"'>)+]+/);
    if (urlMatch) {
      const buf = await resolveImageUrl(urlMatch[0]);
      if (buf) return buf;
    }
  }

  // 3c. message.content as array — find image_url parts
  if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      if (part?.type === 'image_url') {
        const buf = await resolveImageUrl(part.image_url?.url);
        if (buf) return buf;
      }
    }
  }

  logShape();
  throw new Error('No image found in Image Gen response');
}

/**
 * Extract image buffer from Google Generative Language API native response.
 */
function extractGoogleNativeImageBuffer(data) {
  const candidates = Array.isArray(data.candidates) ? data.candidates : [];
  for (const candidate of candidates) {
    const parts = Array.isArray(candidate.content?.parts)
      ? candidate.content.parts
      : [];
    for (const part of parts) {
      const inlineData = part.inlineData || part.inline_data;
      if (inlineData?.data) return Buffer.from(inlineData.data, 'base64');
    }
  }
  throw new Error('No image found in Google native Image Gen response');
}


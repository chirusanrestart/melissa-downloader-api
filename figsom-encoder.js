import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { stat, unlink } from "node:fs/promises";

const execFileAsync = promisify(execFile);

export const FIGSOM_MAX_BYTES = 1_000_000;
export const FIGSOM_MAX_DURATION = 10;
export const FIGSOM_MAX_FPS = 30;
const ESTIMATE_BYTES_PER_PIXEL_FRAME = 0.006;
const ESTIMATE_HEADROOM = 0.88;
const MAX_ATTEMPTS = 4;

// Mantém o FPS de origem. O tamanho é ajustado primeiro por qualidade
// e depois por resolução, sem reduzir artificialmente a taxa de quadros.
const PROFILE_TABLE = [
  { size: 512, quality: 76 },
  { size: 512, quality: 68 },
  { size: 480, quality: 70 },
  { size: 448, quality: 68 },
  { size: 416, quality: 64 },
  { size: 384, quality: 60 },
  { size: 352, quality: 56 },
  { size: 320, quality: 52 }
];

async function runFFmpeg(args, timeout = 45_000) {
  return execFileAsync("ffmpeg", args, {
    timeout,
    killSignal: "SIGKILL",
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true
  });
}

function normalizeFps(sourceFps) {
  const numericFps = Number(sourceFps);
  return Number.isFinite(numericFps) && numericFps > 0
    ? Math.min(numericFps, FIGSOM_MAX_FPS)
    : 15;
}

function normalizeDuration(duration) {
  const numericDuration = Number(duration);
  return Number.isFinite(numericDuration) && numericDuration > 0
    ? Math.min(numericDuration, FIGSOM_MAX_DURATION)
    : FIGSOM_MAX_DURATION;
}

export function parseFigSomFrameRate(value) {
  if (typeof value !== "string" || !value.trim()) return 0;
  const parts = value.split("/");
  const numerator = Number(parts[0]);
  const denominator = parts.length > 1 ? Number(parts[1]) : 1;
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) return 0;
  const fps = numerator / denominator;
  return Number.isFinite(fps) && fps > 0 ? fps : 0;
}

export function estimateFigSomSize({ duration = FIGSOM_MAX_DURATION, sourceFps = 15, size = 512, quality = 76 } = {}) {
  const safeDuration = normalizeDuration(duration);
  const safeFps = normalizeFps(sourceFps);
  const safeSize = Number.isFinite(Number(size)) && Number(size) > 0 ? Number(size) : 512;
  const safeQuality = Number.isFinite(Number(quality)) && Number(quality) > 0 ? Number(quality) : 76;
  const qualityFactor = Math.pow(safeQuality / 76, 1.2);
  return Math.ceil(
    safeDuration * safeFps * safeSize * safeSize *
    ESTIMATE_BYTES_PER_PIXEL_FRAME * qualityFactor
  );
}

export function getFigSomProfiles(sourceFps = 15, duration = FIGSOM_MAX_DURATION) {
  const fps = normalizeFps(sourceFps);
  return PROFILE_TABLE.map(profile => ({
    ...profile,
    fps,
    estimatedBytes: estimateFigSomSize({ duration, sourceFps: fps, ...profile })
  }));
}

export function getFigSomStartProfileIndex(sourceFps = 15, duration = FIGSOM_MAX_DURATION) {
  const profiles = getFigSomProfiles(sourceFps, duration);
  const index = profiles.findIndex(profile =>
    profile.estimatedBytes <= FIGSOM_MAX_BYTES * ESTIMATE_HEADROOM
  );
  return index < 0 ? profiles.length - 1 : index;
}

export function buildFigSomAnimationArgs({
  inputPath,
  outputPath,
  duration = FIGSOM_MAX_DURATION,
  crop = null,
  profile
}) {
  if (!inputPath || !outputPath) {
    throw new TypeError("Os caminhos de entrada e saída da figurinha são obrigatórios.");
  }
  if (!profile || !Number.isFinite(profile.size) || !Number.isFinite(profile.fps) || !Number.isFinite(profile.quality)) {
    throw new TypeError("Perfil de compressão da figurinha inválido.");
  }

  const safeDuration = normalizeDuration(duration);
  const filters = [
    typeof crop === "string" && crop.trim() ? crop.trim() : null,
    `scale=${profile.size}:${profile.size}`,
    `fps=${Math.min(profile.fps, FIGSOM_MAX_FPS)}`
  ].filter(Boolean).join(",");

  return [
    "-hide_banner", "-nostdin", "-loglevel", "error", "-y",
    "-i", inputPath,
    "-t", String(safeDuration),
    "-vf", filters,
    "-an",
    "-c:v", "libwebp",
    "-loop", "0",
    "-quality", String(profile.quality),
    // O modo rápido reduz o custo de CPU; o tamanho é ajustado pelos perfis.
    "-compression_level", "0",
    "-method", "0",
    "-preset", "picture",
    "-f", "webp",
    outputPath
  ];
}

export async function getFigSomVideoInfo(inputPath) {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v", "error",
      "-select_streams", "v:0",
      "-show_entries", "format=duration:stream=avg_frame_rate,r_frame_rate",
      "-of", "json",
      inputPath
    ], { timeout: 8_000, maxBuffer: 1024 * 1024, windowsHide: true });

    const info = JSON.parse(stdout);
    const stream = info.streams?.[0];
    const fps = parseFigSomFrameRate(stream?.avg_frame_rate)
      || parseFigSomFrameRate(stream?.r_frame_rate)
      || 15;
    const duration = Number(info.format?.duration);

    return {
      duration: normalizeDuration(duration),
      fps: normalizeFps(fps)
    };
  } catch {
    return { duration: FIGSOM_MAX_DURATION, fps: 15 };
  }
}

export async function detectFigSomCrop(inputPath) {
  try {
    const { stderr = "" } = await runFFmpeg([
      "-hide_banner", "-nostdin", "-i", inputPath,
      "-vf", "cropdetect=limit=0.08:round=2:reset=0",
      "-frames:v", "3", "-an", "-f", "null", "-"
    ], 8_000).catch(error => ({ stderr: error.stderr?.toString?.() || "" }));

    const matches = [...stderr.matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g)];
    if (matches.length < 2) return null;

    const counts = new Map();
    for (const match of matches) {
      const value = match.slice(1).map(Number);
      const key = value.join(":");
      counts.set(key, (counts.get(key) || 0) + 1);
    }

    const [key, count] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    const [width, height, x, y] = key.split(":").map(Number);
    return count >= 2 && width > 1 && height > 1
      ? `crop=${width}:${height}:${x}:${y}`
      : null;
  } catch {
    return null;
  }
}

async function removeQuietly(removeFile, outputPath) {
  try { await removeFile(outputPath); } catch {}
}

export async function encodeFigSomAnimation(inputPath, outputPath, {
  duration = FIGSOM_MAX_DURATION,
  sourceFps = 15,
  crop = null,
  maxTotalMs = 75_000,
  now = Date.now,
  runFfmpeg = (args, timeoutMs) => runFFmpeg(args, timeoutMs),
  getSize = async filePath => (await stat(filePath)).size,
  removeFile = filePath => unlink(filePath)
} = {}) {
  if (typeof runFfmpeg !== "function" || typeof getSize !== "function" || typeof removeFile !== "function") {
    throw new TypeError("Dependências do encoder da figurinha são inválidas.");
  }

  const safeDuration = normalizeDuration(duration);
  const profiles = getFigSomProfiles(sourceFps, safeDuration);
  const startIndex = getFigSomStartProfileIndex(sourceFps, safeDuration);
  const numericBudget = Number(maxTotalMs);
  if (!Number.isFinite(numericBudget) || numericBudget < 1 || typeof now !== "function") {
    throw new TypeError("Orçamento de tempo do encoder inválido.");
  }

  const startedAt = now();
  let bestSize = Number.POSITIVE_INFINITY;
  let lastError;
  let timedOut = false;

  await removeQuietly(removeFile, outputPath);

  for (const profile of profiles.slice(startIndex, startIndex + MAX_ATTEMPTS)) {
    const remainingMs = numericBudget - (now() - startedAt);
    if (remainingMs <= 0) {
      timedOut = true;
      break;
    }

    try {
      const args = buildFigSomAnimationArgs({ inputPath, outputPath, duration: safeDuration, crop, profile });
      await runFfmpeg(args, Math.min(45_000, remainingMs));
      const size = await getSize(outputPath);
      if (Number.isFinite(size) && size > 0 && size < bestSize) bestSize = size;

      if (Number.isFinite(size) && size > 0 && size <= FIGSOM_MAX_BYTES - 4096) {
        return { size, profile, duration: safeDuration, estimatedBytes: profile.estimatedBytes };
      }
    } catch (error) {
      lastError = error;
    }

    await removeQuietly(removeFile, outputPath);
    if (now() - startedAt >= numericBudget) {
      timedOut = true;
      break;
    }
  }

  if (timedOut) {
    throw new Error("Tempo limite total do encoder de figsom excedido.");
  }

  const details = bestSize < Number.POSITIVE_INFINITY
    ? `A figurinha continuou acima de 1.000.000 bytes após ${MAX_ATTEMPTS} tentativas adaptativas (${bestSize} bytes).`
    : `Não foi possível codificar a figurinha animada: ${lastError?.message || "FFmpeg falhou"}`;
  throw new Error(details);
}

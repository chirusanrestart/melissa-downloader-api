import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { stat, unlink } from "node:fs/promises";

const execFileAsync = promisify(execFile);

export const FIGSOM_MAX_BYTES = 500 * 1024;
export const FIGSOM_MAX_DURATION = 10;

const PROFILES = [
  { size: 512, fps: 30, quality: 76 },
  { size: 512, fps: 24, quality: 74 },
  { size: 480, fps: 18, quality: 72 },
  { size: 448, fps: 15, quality: 70 },
  { size: 416, fps: 12, quality: 68 },
  { size: 384, fps: 10, quality: 66 },
  { size: 352, fps: 10, quality: 64 },
  { size: 320, fps: 8, quality: 62 },
  { size: 288, fps: 6, quality: 58 },
  { size: 256, fps: 6, quality: 54 }
];

async function runFFmpeg(args, timeout = 45_000) {
  return execFileAsync("ffmpeg", args, {
    timeout,
    killSignal: "SIGKILL",
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true
  });
}

export function getFigSomProfiles(sourceFps = 15) {
  const numericFps = Number(sourceFps);
  const safeSourceFps = Number.isFinite(numericFps) && numericFps > 0
    ? Math.min(numericFps, 30)
    : 15;

  return PROFILES.map(profile => ({
    ...profile,
    fps: Math.max(1, Math.min(profile.fps, safeSourceFps))
  }));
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

  const numericDuration = Number(duration);
  const safeDuration = Number.isFinite(numericDuration) && numericDuration > 0
    ? Math.min(numericDuration, FIGSOM_MAX_DURATION)
    : FIGSOM_MAX_DURATION;
  const filters = [
    typeof crop === "string" && crop.trim() ? crop.trim() : null,
    `scale=${profile.size}:${profile.size}`,
    `fps=${profile.fps}`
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
    "-compression_level", "6",
    "-method", "4",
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
    const [numerator, denominator] = String(info.streams?.[0]?.avg_frame_rate || "15/1")
      .split("/").map(Number);
    const fps = denominator ? numerator / denominator : numerator;
    const duration = Number(info.format?.duration);

    return {
      duration: Number.isFinite(duration) && duration > 0
        ? Math.min(duration, FIGSOM_MAX_DURATION)
        : FIGSOM_MAX_DURATION,
      fps: Number.isFinite(fps) && fps > 0 ? Math.min(fps, 30) : 15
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
  maxTotalMs = 100_000,
  now = Date.now,
  runFfmpeg = (args, timeoutMs) => runFFmpeg(args, timeoutMs),
  getSize = async filePath => (await stat(filePath)).size,
  removeFile = filePath => unlink(filePath)
} = {}) {
  if (typeof runFfmpeg !== "function" || typeof getSize !== "function" || typeof removeFile !== "function") {
    throw new TypeError("Dependências do encoder da figurinha são inválidas.");
  }

  const numericDuration = Number(duration);
  const safeDuration = Number.isFinite(numericDuration) && numericDuration > 0
    ? Math.min(numericDuration, FIGSOM_MAX_DURATION)
    : FIGSOM_MAX_DURATION;
  const numericBudget = Number(maxTotalMs);
  if (!Number.isFinite(numericBudget) || numericBudget < 1 || typeof now !== "function") {
    throw new TypeError("Orçamento de tempo do encoder inválido.");
  }

  const profiles = getFigSomProfiles(sourceFps);
  const startedAt = now();
  let bestSize = Number.POSITIVE_INFINITY;
  let lastError;
  let timedOut = false;

  await removeQuietly(removeFile, outputPath);

  for (const profile of profiles) {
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
        return { size, profile, duration: safeDuration };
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
    ? `A figurinha continuou acima de 500 KB após compressão (${bestSize} bytes).`
    : `Não foi possível codificar a figurinha animada: ${lastError?.message || "FFmpeg falhou"}`;
  throw new Error(details);
}

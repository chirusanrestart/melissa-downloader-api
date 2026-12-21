import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { stat, unlink } from "node:fs/promises";

const execFileAsync = promisify(execFile);

// O teto inclui o cabeçalho de 4 bytes usado no transporte WebP + OGG.
export const FIGSOM_MAX_BYTES = 1_000_000;
export const FIGSOM_FRAME_HEADER_BYTES = 4;
export const FIGSOM_MAX_AUDIO_BYTES = 256_000;
export const FIGSOM_MAX_DURATION = 10;
export const FIGSOM_MAX_FPS = 30;
const FIGSOM_METADATA_RESERVE_BYTES = 4_096;
const FIGSOM_COMPRESSION_LEVEL = 4;
const SOURCE_SIZE_QUALITY_OFFSETS = [
  { maxBytes: 512 * 1024, offset: 0 },
  { maxBytes: 2 * 1024 * 1024, offset: 4 },
  { maxBytes: 8 * 1024 * 1024, offset: 8 },
  { maxBytes: Number.POSITIVE_INFINITY, offset: 12 }
];
const ESTIMATE_BYTES_PER_PIXEL_FRAME = 0.006;
const ESTIMATE_HEADROOM = 0.88;

// Mantém o FPS de origem. Primeiro reduz qualidade e resolução; o FPS só
// é limitado pelo FPS real da origem, nunca reduzido para caber no arquivo.
const PROFILE_TABLE = [
  { size: 512, quality: 76 },
  { size: 512, quality: 68 },
  { size: 512, quality: 64 },
  { size: 512, quality: 62 },
  { size: 480, quality: 70 },
  { size: 448, quality: 68 },
  { size: 416, quality: 64 },
  { size: 384, quality: 60 },
  { size: 352, quality: 56 },
  { size: 320, quality: 52 },
  { size: 288, quality: 50 },
  { size: 256, quality: 48 },
  { size: 224, quality: 46 },
  { size: 192, quality: 44 }
];
const MAX_ATTEMPTS = PROFILE_TABLE.length;

export function getFigSomStickerBudget(audioBytes, totalBytes = FIGSOM_MAX_BYTES) {
  const safeAudioBytes = Number(audioBytes);
  if (!Number.isSafeInteger(safeAudioBytes) || safeAudioBytes < 1) {
    throw new TypeError("O áudio da figurinha está vazio ou tem tamanho inválido.");
  }
  if (safeAudioBytes > FIGSOM_MAX_AUDIO_BYTES) {
    throw new RangeError("O áudio da figurinha ultrapassou o limite de 256.000 bytes.");
  }

  const safeTotalBytes = Number(totalBytes);
  const minimumRequired = FIGSOM_FRAME_HEADER_BYTES + safeAudioBytes + FIGSOM_METADATA_RESERVE_BYTES + 1;
  if (!Number.isSafeInteger(safeTotalBytes) || safeTotalBytes <= minimumRequired) {
    throw new RangeError("Não há espaço suficiente no limite total para a figurinha e o áudio.");
  }
  return safeTotalBytes - FIGSOM_FRAME_HEADER_BYTES - safeAudioBytes;
}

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

function getFigSomSourceQualityOffset(sourceBytes) {
  const numericBytes = Number(sourceBytes);
  const safeBytes = Number.isSafeInteger(numericBytes) && numericBytes > 0 ? numericBytes : 0;
  return SOURCE_SIZE_QUALITY_OFFSETS.find(tier => safeBytes <= tier.maxBytes)?.offset ?? 12;
}

export function getFigSomProfiles(
  sourceFps = 15,
  duration = FIGSOM_MAX_DURATION,
  sourceBytes = 0
) {
  const fps = normalizeFps(sourceFps);
  const qualityOffset = getFigSomSourceQualityOffset(sourceBytes);
  return PROFILE_TABLE.map(profile => {
    const adjustedProfile = {
      ...profile,
      quality: Math.max(40, profile.quality - qualityOffset),
      fps
    };
    return {
      ...adjustedProfile,
      estimatedBytes: estimateFigSomSize({ duration, sourceFps: fps, ...adjustedProfile })
    };
  });
}

export function getFigSomStartProfileIndex(
  sourceFps = 15,
  duration = FIGSOM_MAX_DURATION,
  maxBytes = FIGSOM_MAX_BYTES,
  sourceBytes = 0
) {
  const profiles = getFigSomProfiles(sourceFps, duration, sourceBytes);
  const safeBudget = Math.max(1, Math.floor(Number(maxBytes) || 1) - FIGSOM_METADATA_RESERVE_BYTES);
  const index = profiles.findIndex(profile =>
    profile.estimatedBytes <= safeBudget * ESTIMATE_HEADROOM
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
  if (!profile || !Number.isFinite(profile.size) || !Number.isFinite(profile.fps) ||
      !Number.isFinite(profile.quality) || profile.quality <= 0 || profile.quality > 100) {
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
    "-c:v", "libwebp_anim",
    "-loop", "0",
    "-lossless", "0",
    "-quality", String(profile.quality),
    "-preset", "none",
    "-compression_level", String(FIGSOM_COMPRESSION_LEVEL),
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
  sourceBytes = 0,
  crop = null,
  maxBytes = FIGSOM_MAX_BYTES,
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
  const numericMaxBytes = Number(maxBytes);
  if (!Number.isSafeInteger(numericMaxBytes) ||
      numericMaxBytes <= FIGSOM_METADATA_RESERVE_BYTES + 1 ||
      numericMaxBytes > FIGSOM_MAX_BYTES) {
    throw new TypeError("Orçamento de bytes do encoder de figsom inválido.");
  }
  const encodedBudget = numericMaxBytes - FIGSOM_METADATA_RESERVE_BYTES;
  const profiles = getFigSomProfiles(sourceFps, safeDuration, sourceBytes);
  const startIndex = getFigSomStartProfileIndex(
    sourceFps,
    safeDuration,
    numericMaxBytes,
    sourceBytes
  );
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

      if (Number.isFinite(size) && size > 0 && size <= encodedBudget) {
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
    ? `A figurinha continuou acima do orçamento de ${numericMaxBytes.toLocaleString("pt-BR")} bytes após ${MAX_ATTEMPTS} tentativas adaptativas (${bestSize} bytes).`
    : `Não foi possível codificar a figurinha animada: ${lastError?.message || "FFmpeg falhou"}`;
  throw new Error(details);
}

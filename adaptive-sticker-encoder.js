import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";

const execFileAsync = promisify(execFile);

export const ADAPTIVE_STICKER_MAX_BYTES = 1_000_000;
export const ADAPTIVE_STICKER_MAX_DURATION = 30;
export const ADAPTIVE_STICKER_METADATA_RESERVE = 4_096;

const MAX_COMPRESSION_TIME_MS = 180_000;
const MAX_ATTEMPT_TIME_MS = 45_000;
const MAX_ENCODE_ATTEMPTS = 5;
const TARGET_BUDGET_UTILIZATION = 1;
const MIN_PROFILE_SIZE = 192;
const MIN_PROFILE_FPS = 4;
const MIN_WEBP_QUALITY = 45;

const QUALITY_PROFILES = [
  { size: 512, fps: 30, quality: 76 },
  { size: 512, fps: 24, quality: 75 },
  { size: 512, fps: 18, quality: 74 },
  { size: 512, fps: 15, quality: 73 },
  { size: 480, fps: 15, quality: 72 },
  { size: 448, fps: 12, quality: 70 },
  { size: 416, fps: 12, quality: 68 },
  { size: 384, fps: 10, quality: 66 },
  { size: 352, fps: 10, quality: 64 },
  { size: 320, fps: 8, quality: 62 },
  { size: 288, fps: 8, quality: 60 },
  { size: 256, fps: 6, quality: 58 },
  { size: 224, fps: 6, quality: 56 },
  { size: 192, fps: 4, quality: 54 },
];

function normalizeFps(value) {
  const fps = Number(value);
  return Number.isFinite(fps) && fps > 0 ? Math.min(30, Math.max(1, fps)) : 15;
}

function normalizeDuration(value) {
  const duration = Number(value);
  return Number.isFinite(duration) && duration > 0
    ? Math.min(duration, ADAPTIVE_STICKER_MAX_DURATION)
    : ADAPTIVE_STICKER_MAX_DURATION;
}

function parseFrameRate(value) {
  if (typeof value !== "string" || !value.trim()) return 0;
  const [numerator, denominator] = value.split("/").map(Number);
  const fps = denominator ? numerator / denominator : Number(value);
  return Number.isFinite(fps) && fps > 0 ? fps : 0;
}

export async function getAdaptiveStickerVideoInfo(inputPath) {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v", "error",
      "-select_streams", "v:0",
      "-show_entries", "format=duration:stream=avg_frame_rate,r_frame_rate",
      "-of", "json",
      inputPath,
    ], { timeout: 8_000, maxBuffer: 1024 * 1024, windowsHide: true });

    const info = JSON.parse(stdout);
    const duration = Number.parseFloat(info.format?.duration);
    const sourceFps = parseFrameRate(info.streams?.[0]?.avg_frame_rate)
      || parseFrameRate(info.streams?.[0]?.r_frame_rate)
      || 15;

    if (Number.isFinite(duration) && duration > 0) {
      return {
        duration: Math.min(duration, ADAPTIVE_STICKER_MAX_DURATION),
        sourceFps: Math.min(sourceFps, 30),
      };
    }
  } catch (error) {
    console.warn("ffprobe não identificou duração/FPS; usando valores seguros:", error.message);
  }

  return { duration: ADAPTIVE_STICKER_MAX_DURATION, sourceFps: 15 };
}

function estimateBytesPerSecond(profile, sourceFps) {
  const effectiveFps = Math.min(profile.fps, sourceFps);
  const areaRatio = (profile.size / 512) ** 2;
  const qualityRatio = profile.quality / 75;
  return 110_000 * areaRatio * (effectiveFps / 30) * qualityRatio;
}

export function chooseAdaptiveStickerStartProfile(duration, maxBytes, sourceFps) {
  const targetBytesPerSecond = maxBytes / Math.max(1, duration);
  const safeSourceFps = normalizeFps(sourceFps);
  const index = QUALITY_PROFILES.findIndex(profile =>
    estimateBytesPerSecond(profile, safeSourceFps) <= targetBytesPerSecond
  );
  return index < 0 ? QUALITY_PROFILES.length - 1 : index;
}

export function getAdaptiveStickerProfiles(sourceFps = 15) {
  const safeSourceFps = normalizeFps(sourceFps);
  return QUALITY_PROFILES.map(profile => ({
    ...profile,
    fps: Math.min(profile.fps, safeSourceFps),
  }));
}

function getNextRefinementProfile(index, currentProfile, sourceFps) {
  const higherFps = Math.min(30, sourceFps, currentProfile.fps + 4);
  if (higherFps > currentProfile.fps) {
    return {
      index,
      profile: {
        size: currentProfile.size,
        fps: higherFps,
        quality: Math.min(82, currentProfile.quality + 2),
      },
    };
  }

  let nextIndex = index - 1;
  while (nextIndex >= 0) {
    const candidate = QUALITY_PROFILES[nextIndex];
    const candidateFps = Math.min(candidate.fps, sourceFps);
    if (candidate.size !== currentProfile.size || candidateFps > currentProfile.fps) break;
    nextIndex -= 1;
  }
  nextIndex = Math.max(0, nextIndex);
  return { index: nextIndex, profile: QUALITY_PROFILES[nextIndex] };
}

function profileScore(profile) {
  const resolutionScore = profile.size / 512;
  const fpsScore = Math.sqrt(Math.min(30, Math.max(1, profile.fps)) / 30);
  const qualityScore = Math.min(100, Math.max(0, profile.quality)) / 100;
  return (resolutionScore * 0.35) + (fpsScore * 0.35) + (qualityScore * 0.3);
}

function fallbackProfileScore(profile) {
  const resolutionScore = profile.size / 512;
  const fpsScore = Math.sqrt(Math.min(30, Math.max(1, profile.fps)) / 30);
  const qualityScore = Math.min(100, Math.max(0, profile.quality)) / 100;
  // No fallback, FPS tem peso maior: a resolução cede antes da fluidez sempre que possível.
  return (resolutionScore * 0.3) + (fpsScore * 0.5) + (qualityScore * 0.2);
}

export function isBetterAdaptiveStickerProfile(candidate, current) {
  return !current || profileScore(candidate) > profileScore(current) + 0.001;
}

export function getAdaptiveStickerFallbackProfile(profile, sourceFps, actualBytes, budgetBytes, aggressive = false) {
  const targetBytes = Math.max(1, Number(budgetBytes) || 1);
  const measuredSize = Math.max(1, Number(actualBytes) || 1);
  const currentSize = Math.max(MIN_PROFILE_SIZE, Number(profile.size) || MIN_PROFILE_SIZE);
  const currentFps = Math.max(MIN_PROFILE_FPS, Number(profile.fps) || MIN_PROFILE_FPS);
  const currentQuality = Math.min(100, Math.max(MIN_WEBP_QUALITY, Number(profile.quality) || MIN_WEBP_QUALITY));
  const safeSourceFps = normalizeFps(sourceFps);
  const maxQualityDrop = aggressive ? 6 : 3;
  const availableQualityDrop = Math.min(maxQualityDrop, currentQuality - MIN_WEBP_QUALITY);
  const minCandidateFps = currentFps <= 6
    ? MIN_PROFILE_FPS
    : Math.max(6, Math.ceil(currentFps * 0.5));
  const qualityDrops = [0];

  for (let drop = 3; drop <= availableQualityDrop; drop += 3) qualityDrops.push(drop);
  if (availableQualityDrop > 0 && qualityDrops.at(-1) !== availableQualityDrop) {
    qualityDrops.push(availableQualityDrop);
  }

  let bestFit = null;
  let smallestEstimate = null;

  for (const qualityDrop of qualityDrops) {
    const candidateQuality = currentQuality - qualityDrop;
    const qualityFactor = Math.exp(-0.03 * qualityDrop);
    for (let candidateSize = currentSize; candidateSize >= MIN_PROFILE_SIZE; candidateSize -= 32) {
      const maxFps = Math.floor(Math.min(currentFps, safeSourceFps));
      for (let candidateFps = maxFps; candidateFps >= minCandidateFps; candidateFps -= 1) {
        if (
          candidateSize === currentSize &&
          candidateFps === currentFps &&
          candidateQuality === currentQuality
        ) continue;

        const estimatedBytes = measuredSize
          * (candidateSize / currentSize) ** 2
          * (candidateFps / currentFps)
          * qualityFactor;
        const candidate = { size: candidateSize, fps: candidateFps, quality: candidateQuality };
        const score = fallbackProfileScore(candidate);

        if (estimatedBytes <= targetBytes) {
          if (
            !bestFit ||
            score > bestFit.score + 0.001 ||
            (Math.abs(score - bestFit.score) <= 0.001 && estimatedBytes > bestFit.estimatedBytes)
          ) {
            bestFit = { profile: candidate, score, estimatedBytes };
          }
        } else if (
          !smallestEstimate ||
          estimatedBytes < smallestEstimate.estimatedBytes ||
          (estimatedBytes === smallestEstimate.estimatedBytes && score > smallestEstimate.score)
        ) {
          smallestEstimate = { profile: candidate, score, estimatedBytes };
        }
      }
    }
  }

  return bestFit?.profile || smallestEstimate?.profile || null;
}

export function buildAdaptiveStickerArgs({ inputPath, outputPath, duration, crop = null, profile }) {
  if (!inputPath || !outputPath) throw new TypeError("Os caminhos de entrada e saída da figurinha são obrigatórios.");
  if (!profile || !Number.isFinite(profile.size) || !Number.isFinite(profile.fps) || !Number.isFinite(profile.quality)) {
    throw new TypeError("Perfil adaptativo de compressão inválido.");
  }

  const safeDuration = normalizeDuration(duration);
  const filters = [
    typeof crop === "string" && crop.trim() ? crop.trim() : null,
    `scale=${profile.size}:${profile.size}:force_original_aspect_ratio=increase`,
    `crop=${profile.size}:${profile.size}`,
    `fps=${Math.min(profile.fps, 30)}`,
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
    outputPath,
  ];
}

async function readWebpCanvasSize(filePath) {
  const file = await fs.open(filePath, "r");
  try {
    const header = Buffer.alloc(256);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    for (let offset = 12; offset + 18 <= bytesRead;) {
      const chunk = header.toString("ascii", offset, offset + 4);
      const chunkSize = header.readUInt32LE(offset + 4);
      if (chunk === "VP8X" && chunkSize >= 10) {
        return [header.readUIntLE(offset + 12, 3) + 1, header.readUIntLE(offset + 15, 3) + 1];
      }
      offset += 8 + chunkSize + (chunkSize & 1);
    }
    throw new Error("O FFmpeg gerou um WebP sem cabeçalho VP8X válido.");
  } finally {
    await file.close();
  }
}

async function execFfmpeg(args, timeoutMs) {
  return execFileAsync("ffmpeg", args, {
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
}

export async function encodeAdaptiveAnimatedSticker(inputPath, outputPath, {
  duration = ADAPTIVE_STICKER_MAX_DURATION,
  sourceFps = 15,
  crop = null,
  maxBytes = ADAPTIVE_STICKER_MAX_BYTES - ADAPTIVE_STICKER_METADATA_RESERVE,
  maxTotalMs = MAX_COMPRESSION_TIME_MS,
  now = Date.now,
  runFfmpeg: runEncoder = execFfmpeg,
  getSize = async filePath => (await fs.stat(filePath)).size,
  getCanvasSize = readWebpCanvasSize,
  removeFile = filePath => fs.rm(filePath, { force: true }),
  renameFile = (from, to) => fs.rename(from, to),
} = {}) {
  if (!inputPath || !outputPath) throw new TypeError("Os caminhos de entrada e saída da figurinha são obrigatórios.");
  if (typeof runEncoder !== "function" || typeof getSize !== "function" ||
      typeof getCanvasSize !== "function" || typeof removeFile !== "function" ||
      typeof renameFile !== "function" || typeof now !== "function") {
    throw new TypeError("Dependências do encoder adaptativo são inválidas.");
  }

  const safeDuration = normalizeDuration(duration);
  const safeSourceFps = normalizeFps(sourceFps);
  const safeBudget = Math.max(1, Math.floor(Number(maxBytes) || 1));
  const numericTimeBudget = Number(maxTotalMs);
  if (!Number.isFinite(numericTimeBudget) || numericTimeBudget < 1) {
    throw new TypeError("Orçamento de tempo do encoder adaptativo inválido.");
  }

  const startedAt = now();
  const candidatePath = `${outputPath}.candidate`;
  let profileIndex = chooseAdaptiveStickerStartProfile(safeDuration, safeBudget, safeSourceFps);
  let best = null;
  let smallestSize = Number.POSITIVE_INFINITY;
  let attempts = 0;
  let totalAttempts = 0;
  let forcedProfile = null;
  let refinementProfile = null;

  await removeFile(candidatePath).catch(() => {});
  await removeFile(outputPath).catch(() => {});

  while (profileIndex < QUALITY_PROFILES.length) {
    const remainingMs = numericTimeBudget - (now() - startedAt);
    if (remainingMs <= 1_000) break;

    const index = profileIndex;
    const isForcedProfile = Boolean(forcedProfile);
    const isFpsRefinement = Boolean(refinementProfile);
    const profileBase = forcedProfile || refinementProfile || QUALITY_PROFILES[index];
    forcedProfile = null;
    refinementProfile = null;
    const profile = { ...profileBase, fps: Math.min(profileBase.fps, safeSourceFps) };
    const timeoutMs = Math.min(MAX_ATTEMPT_TIME_MS, remainingMs);
    const args = buildAdaptiveStickerArgs({ inputPath, outputPath: candidatePath, duration: safeDuration, crop, profile });

    attempts += 1;
    totalAttempts += 1;

    try {
      await runEncoder(args, timeoutMs);
    } catch (error) {
      await removeFile(candidatePath).catch(() => {});
      const message = error?.message || String(error);
      if (/timed? ?out|timeout|excedeu o limite|tempo limite|SIGKILL/i.test(message)) {
        if (attempts >= MAX_ENCODE_ATTEMPTS || index >= QUALITY_PROFILES.length - 1) break;
        profileIndex = Math.min(QUALITY_PROFILES.length - 1,
          index + (attempts === 1 ? 2 : QUALITY_PROFILES.length));
        continue;
      }
      if (best) break;
      await removeFile(outputPath).catch(() => {});
      throw error;
    }

    let size;
    let dimensions;
    try {
      size = await getSize(candidatePath);
      dimensions = await getCanvasSize(candidatePath);
    } catch (error) {
      await removeFile(candidatePath).catch(() => {});
      if (best) break;
      throw error;
    }

    smallestSize = Math.min(smallestSize, size);
    if (dimensions[0] !== profile.size || dimensions[1] !== profile.size) {
      await removeFile(candidatePath).catch(() => {});
      if (best) break;
      throw new Error(`O WebP foi gerado em ${dimensions[0]}x${dimensions[1]}, mas o perfil solicitado era ${profile.size}x${profile.size}.`);
    }

    console.info(`[STICKER] ${isForcedProfile ? "fallback" : isFpsRefinement ? "refino de FPS" : `perfil ${index + 1}`} gerou ${size} bytes em ${dimensions[0]}x${dimensions[1]} (${profile.fps} FPS, qualidade ${profile.quality}).`);

    if (Number.isFinite(size) && size > 0 && size <= safeBudget) {
      if (isBetterAdaptiveStickerProfile(profile, best?.profile)) {
        await removeFile(outputPath).catch(() => {});
        await renameFile(candidatePath, outputPath);
        best = { size, profile, index };
      } else {
        await removeFile(candidatePath).catch(() => {});
      }

      const utilization = size / safeBudget;
      if (isForcedProfile || utilization > TARGET_BUDGET_UTILIZATION || index === 0) break;
      if (attempts >= MAX_ENCODE_ATTEMPTS) break;

      const next = getNextRefinementProfile(index, profile, safeSourceFps);
      if (!next.profile || (next.index === index && next.profile.fps === profile.fps && next.profile.size === profile.size)) break;
      profileIndex = next.index;
      if (next.index === index && next.profile.size === profile.size && next.profile.fps > profile.fps) {
        refinementProfile = next.profile;
      }
      continue;
    }

    await removeFile(candidatePath).catch(() => {});
    const aggressiveRecalculation = attempts >= MAX_ENCODE_ATTEMPTS;
    const nextProfile = getAdaptiveStickerFallbackProfile(
      profile, safeSourceFps, size, safeBudget, aggressiveRecalculation,
    );
    if (!nextProfile) break;

    forcedProfile = nextProfile;
    profileIndex = index;
    refinementProfile = null;
    if (aggressiveRecalculation) attempts = 0;
  }

  await removeFile(candidatePath).catch(() => {});
  if (best) {
    return { size: best.size, profile: best.profile, duration: safeDuration, attempts: totalAttempts };
  }

  await removeFile(outputPath).catch(() => {});
  const elapsedSeconds = Math.round((now() - startedAt) / 1000);
  throw new Error(
    `Não foi possível comprimir a figurinha abaixo de ${safeBudget} bytes em até ${elapsedSeconds}s e ${totalAttempts} codificações; menor saída obtida: ${Number.isFinite(smallestSize) ? smallestSize : 0} bytes.`,
  );
}

import test from "node:test";
import assert from "node:assert/strict";
import {
  ADAPTIVE_STICKER_MAX_BYTES,
  ADAPTIVE_STICKER_MAX_DURATION,
  getAdaptiveStickerVideoInfo,
  getAdaptiveStickerProfiles,
  chooseAdaptiveStickerStartProfile,
  getAdaptiveStickerFallbackProfile,
  buildAdaptiveStickerArgs,
  encodeAdaptiveAnimatedSticker,
} from "../adaptive-sticker-encoder.js";

test("duração máxima segue o ZIP: 30 segundos", () => {
  const args = buildAdaptiveStickerArgs({
    inputPath: "input.mp4",
    outputPath: "sticker.webp",
    duration: 45,
    profile: { size: 512, fps: 30, quality: 76 },
  });
  assert.equal(ADAPTIVE_STICKER_MAX_DURATION, 30);
  assert.equal(args[args.indexOf("-t") + 1], "30");
});

test("perfis mantêm o FPS de origem até 30", () => {
  const profiles = getAdaptiveStickerProfiles(30);
  assert.equal(profiles.length, 14);
  assert.equal(profiles[0].fps, 30);
  assert.ok(profiles.every(profile => profile.fps <= 30));
  assert.equal(getAdaptiveStickerProfiles(60)[0].fps, 30);
  assert.equal(getAdaptiveStickerProfiles(12)[0].fps, 12);
});

test("o seletor considera duração e orçamento antes da primeira codificação", () => {
  const shortIndex = chooseAdaptiveStickerStartProfile(4, ADAPTIVE_STICKER_MAX_BYTES - 4096, 30);
  const longIndex = chooseAdaptiveStickerStartProfile(30, ADAPTIVE_STICKER_MAX_BYTES - 4096, 30);
  assert.ok(shortIndex <= longIndex);
  assert.equal(ADAPTIVE_STICKER_MAX_DURATION, 30);
});

test("o fallback prefere manter FPS e reduzir resolução", () => {
  const profile = getAdaptiveStickerFallbackProfile(
    { size: 512, fps: 30, quality: 76 },
    30,
    1_200_000,
    995_904,
  );
  assert.ok(profile);
  assert.equal(profile.fps, 30);
  assert.ok(profile.size < 512);
});

test("monta o comando WebP com duração limitada e FPS selecionado", () => {
  const args = buildAdaptiveStickerArgs({
    inputPath: "input.mp4",
    outputPath: "sticker.webp",
    duration: 25,
    crop: "crop=640:360:0:60",
    profile: { size: 480, fps: 30, quality: 72 },
  });
  assert.equal(args[args.indexOf("-t") + 1], "25");
  assert.equal(args[args.indexOf("-vf") + 1], "crop=640:360:0:60,scale=480:480:force_original_aspect_ratio=increase,crop=480:480,fps=30");
  assert.equal(args[args.indexOf("-c:v") + 1], "libwebp");
  assert.equal(args[args.indexOf("-compression_level") + 1], "6");
  assert.equal(args[args.indexOf("-method") + 1], "4");
});

test("executa codificação adaptativa e retorna um perfil dentro do orçamento", async () => {
  const attempts = [];
  let currentSize = 512;
  const result = await encodeAdaptiveAnimatedSticker("input.mp4", "output.webp", {
    duration: 8,
    sourceFps: 30,
    maxBytes: 995_904,
    runFfmpeg: async args => {
      attempts.push(args);
      const filter = args[args.indexOf("-vf") + 1];
      currentSize = Number(filter.match(/scale=(\d+):/)[1]);
    },
    getSize: async () => 400_000,
    getCanvasSize: async () => [currentSize, currentSize],
    removeFile: async () => {},
    renameFile: async () => {},
  });

  assert.ok(attempts.length >= 1);
  assert.equal(result.size, 400_000);
  assert.equal(result.profile.fps, 30);
  assert.equal(result.duration, 8);
});

test("limpa a saída e informa quando nenhuma codificação cabe", async () => {
  const removed = [];
  await assert.rejects(
    encodeAdaptiveAnimatedSticker("input.mp4", "output.webp", {
      duration: 10,
      sourceFps: 30,
      maxBytes: 100,
      maxTotalMs: 5,
      now: (() => { let t = 0; return () => t += 10; })(),
      runFfmpeg: async () => {},
      getSize: async () => 1_000_000,
      getCanvasSize: async () => [512, 512],
      removeFile: async file => removed.push(file),
      renameFile: async () => {},
    }),
    /Não foi possível comprimir|codificações/,
  );
  assert.ok(removed.includes("output.webp.candidate"));
});

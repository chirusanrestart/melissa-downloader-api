import test from "node:test";
import assert from "node:assert/strict";
import {
  FIGSOM_MAX_BYTES,
  estimateFigSomSize,
  getFigSomProfiles,
  getFigSomStartProfileIndex,
  parseFigSomFrameRate,
  buildFigSomAnimationArgs,
  encodeFigSomAnimation
} from "../figsom-encoder.js";

test("figsom animated stickers allow up to 1,000,000 bytes", () => {
  assert.equal(FIGSOM_MAX_BYTES, 1_000_000);
});

test("all adaptive profiles preserve source FPS, capped at 30", () => {
  const profiles = getFigSomProfiles(12, 8, 468_736);

  assert.equal(profiles.length, 14);
  assert.deepEqual(profiles.map(profile => profile.size), [
    512, 512, 512, 512, 480, 448, 416, 384, 352, 320, 288, 256, 224, 192
  ]);
  assert.deepEqual(profiles.slice(0, 4).map(profile => profile.quality), [76, 68, 64, 62]);
  assert.ok(profiles.every(profile => profile.fps === 12));
  assert.equal(getFigSomProfiles(60, 8, 468_736)[0].fps, 30);
});

test("larger source videos start with progressively heavier lossy compression", () => {
  const getQualities = sourceBytes =>
    getFigSomProfiles(24, 6.176508, sourceBytes).slice(0, 4).map(profile => profile.quality);

  assert.deepEqual(getQualities(468_736), [76, 68, 64, 62]);
  assert.deepEqual(getQualities(800_000), [72, 64, 60, 58]);
  assert.deepEqual(getQualities(3 * 1024 * 1024), [68, 60, 56, 54]);
  assert.deepEqual(getQualities(12 * 1024 * 1024), [64, 56, 52, 50]);
  assert.ok(getFigSomProfiles(24, 6, 12 * 1024 * 1024).every(profile => profile.quality > 0));
});

test("frame-rate parser uses valid rational values and rejects invalid metadata", () => {
  assert.equal(parseFigSomFrameRate("30000/1001"), 30000 / 1001);
  assert.equal(parseFigSomFrameRate("24/1"), 24);
  assert.equal(parseFigSomFrameRate("0/0"), 0);
  assert.equal(parseFigSomFrameRate("N/A"), 0);
});

test("estimates output size before encoding and chooses a starting profile", () => {
  const short = estimateFigSomSize({ duration: 5, sourceFps: 30, size: 512, quality: 76 });
  const long = estimateFigSomSize({ duration: 10, sourceFps: 30, size: 512, quality: 76 });

  assert.ok(long > short);
  assert.ok(getFigSomStartProfileIndex(30, 10) >= 0);
  assert.equal(getFigSomStartProfileIndex(12, 5), 0);
});

test("keeps 512px for the supplied small source while compressing to fit the audio budget", async () => {
  const attempts = [];
  const measuredSizes = [1_139_460, 1_018_626, 974_132, 955_840];
  const result = await encodeFigSomAnimation("input.mp4", "sticker.webp", {
    duration: 6.176508,
    sourceFps: 24,
    sourceBytes: 468_736,
    maxBytes: 975_196,
    runFfmpeg: async args => { attempts.push(args); },
    getSize: async () => measuredSizes[attempts.length - 1],
    removeFile: async () => {}
  });

  assert.equal(attempts.length, 4);
  assert.deepEqual(attempts.map(args => args[args.indexOf("-vf") + 1]), [
    "scale=512:512,fps=24",
    "scale=512:512,fps=24",
    "scale=512:512,fps=24",
    "scale=512:512,fps=24"
  ]);
  assert.deepEqual(attempts.map(args => args[args.indexOf("-quality") + 1]), ["76", "68", "64", "62"]);
  assert.ok(attempts.every(args => args[args.indexOf("-compression_level") + 1] === "4"));
  assert.equal(result.size, 955_840);
  assert.equal(result.profile.size, 512);
  assert.equal(result.profile.quality, 62);
});

test("builds the animation command with the animation-aware WebP encoder", () => {
  const args = buildFigSomAnimationArgs({
    inputPath: "input.mp4",
    outputPath: "sticker.webp",
    duration: 15,
    crop: "crop=640:360:0:60",
    profile: { size: 480, fps: 30, quality: 72 }
  });

  assert.equal(args[args.indexOf("-t") + 1], "10");
  assert.equal(args[args.indexOf("-vf") + 1], "crop=640:360:0:60,scale=480:480,fps=30");
  assert.equal(args[args.indexOf("-c:v") + 1], "libwebp_anim");
  assert.equal(args[args.indexOf("-quality") + 1], "72");
  assert.equal(args[args.indexOf("-preset") + 1], "none");
  assert.equal(args[args.indexOf("-compression_level") + 1], "4");
  assert.ok(Number(args[args.indexOf("-quality") + 1]) > 0);
  assert.ok(!args.includes("-method"));
  assert.ok(args.includes("-an"), "a faixa de vídeo não deve incorporar áudio ao WebP");
  assert.equal(args.at(-1), "sticker.webp");
});

test("accepts a figsom sticker larger than 500 KiB without lowering source FPS", async () => {
  const attempts = [];
  const result = await encodeFigSomAnimation("input.mp4", "sticker.webp", {
    duration: 8,
    sourceFps: 30,
    runFfmpeg: async args => { attempts.push(args); },
    getSize: async () => 950_000,
    removeFile: async () => {}
  });

  assert.equal(attempts.length, 1);
  assert.ok(attempts.every(args => args[args.indexOf("-vf") + 1].endsWith("fps=30")));
  assert.equal(result.size, 950_000);
  assert.equal(result.profile.fps, 30);
  assert.equal(result.duration, 8);
});

test("throws a clear size error after the bounded adaptive attempts", async () => {
  await assert.rejects(
    encodeFigSomAnimation("input.mp4", "sticker.webp", {
      sourceFps: 30,
      runFfmpeg: async () => {},
      getSize: async () => FIGSOM_MAX_BYTES,
      removeFile: async () => {}
    }),
    /1\.000\.000 bytes/
  );
});

test("stops trying profiles when the total encoding time budget expires", async () => {
  const attempts = [];
  let now = 0;

  await assert.rejects(
    encodeFigSomAnimation("input.mp4", "sticker.webp", {
      maxTotalMs: 100,
      now: () => now,
      runFfmpeg: async args => {
        attempts.push(args);
        now += 60;
      },
      getSize: async () => 1_100_000,
      removeFile: async () => {}
    }),
    /tempo limite total/i
  );

  assert.equal(attempts.length, 2);
});

test("calculates the WebP budget from a shared 1 MB sticker-plus-audio limit", async () => {
  const encoder = await import("../figsom-encoder.js");
  assert.equal(encoder.FIGSOM_MAX_AUDIO_BYTES, 256_000);
  assert.equal(encoder.getFigSomStickerBudget(20_000), 979_996);
  assert.equal(encoder.getFigSomStickerBudget(256_000), 743_996);
  assert.throws(() => encoder.getFigSomStickerBudget(256_001), /256\.000 bytes/);
});

test("does not accept a WebP larger than the budget left after reserving audio", async () => {
  const attempts = [];
  await assert.rejects(
    encodeFigSomAnimation("input.mp4", "sticker.webp", {
      duration: 5,
      sourceFps: 30,
      maxBytes: 750_000,
      runFfmpeg: async args => { attempts.push(args); },
      getSize: async () => 800_000,
      removeFile: async () => {}
    }),
    /750\.000 bytes/
  );
  assert.ok(attempts.length > 0);
});

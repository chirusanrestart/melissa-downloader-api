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

test("all adaptive profiles preserve the source FPS, capped at 30", () => {
  const profiles = getFigSomProfiles(12, 8);

  assert.equal(profiles.length, 8);
  assert.deepEqual(profiles.map(profile => profile.size), [512, 512, 480, 448, 416, 384, 352, 320]);
  assert.ok(profiles.every(profile => profile.fps === 12));
  assert.equal(getFigSomProfiles(60, 8)[0].fps, 30);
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

test("builds the animation command without lowering the selected FPS", () => {
  const args = buildFigSomAnimationArgs({
    inputPath: "input.mp4",
    outputPath: "sticker.webp",
    duration: 15,
    crop: "crop=640:360:0:60",
    profile: { size: 480, fps: 30, quality: 72 }
  });

  assert.equal(args[args.indexOf("-t") + 1], "10");
  assert.equal(args[args.indexOf("-vf") + 1], "crop=640:360:0:60,scale=480:480,fps=30");
  assert.equal(args[args.indexOf("-c:v") + 1], "libwebp");
  assert.equal(args[args.indexOf("-quality") + 1], "72");
  assert.equal(args[args.indexOf("-compression_level") + 1], "0");
  assert.equal(args[args.indexOf("-method") + 1], "0");
  assert.ok(args.includes("-an"), "a faixa de vídeo não deve incorporar áudio ao WebP");
  assert.equal(args.at(-1), "sticker.webp");
});

test("uses the estimate to start at a suitable profile and retries without reducing FPS", async () => {
  const attempts = [];
  const sizes = [600_000, 550_000, FIGSOM_MAX_BYTES - 4096];
  const result = await encodeFigSomAnimation("input.mp4", "sticker.webp", {
    duration: 8,
    sourceFps: 30,
    runFfmpeg: async args => { attempts.push(args); },
    getSize: async () => sizes.shift(),
    removeFile: async () => {}
  });

  assert.equal(attempts.length, 3);
  assert.ok(attempts.every(args => args[args.indexOf("-vf") + 1].endsWith("fps=30")));
  assert.equal(result.size, FIGSOM_MAX_BYTES - 4096);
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

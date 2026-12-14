import test from "node:test";
import assert from "node:assert/strict";
import {
  FIGSOM_MAX_BYTES,
  getFigSomProfiles,
  buildFigSomAnimationArgs,
  encodeFigSomAnimation
} from "../figsom-encoder.js";

test("profiles cap frame rate to the source and keep the bot's adaptive sizes", () => {
  const profiles = getFigSomProfiles(12);

  assert.equal(profiles.length, 10);
  assert.deepEqual(profiles.map(profile => profile.size), [512, 512, 480, 448, 416, 384, 352, 320, 288, 256]);
  assert.ok(profiles.every(profile => profile.fps <= 12));
  assert.equal(getFigSomProfiles(60)[0].fps, 30);
});

test("builds the animation command with the 10-second cap and detected crop", () => {
  const args = buildFigSomAnimationArgs({
    inputPath: "input.mp4",
    outputPath: "sticker.webp",
    duration: 15,
    crop: "crop=640:360:0:60",
    profile: { size: 480, fps: 18, quality: 72 }
  });

  assert.equal(args[args.indexOf("-t") + 1], "10");
  assert.equal(args[args.indexOf("-vf") + 1], "crop=640:360:0:60,scale=480:480,fps=18");
  assert.equal(args[args.indexOf("-c:v") + 1], "libwebp");
  assert.equal(args[args.indexOf("-quality") + 1], "72");
  assert.equal(args.at(-1), "sticker.webp");
});

test("retries smaller profiles until the animation fits the bot's 500 KiB budget", async () => {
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
  assert.equal(attempts[0][attempts[0].indexOf("-vf") + 1], "scale=512:512,fps=30");
  assert.equal(attempts[1][attempts[1].indexOf("-vf") + 1], "scale=512:512,fps=24");
  assert.equal(attempts[2][attempts[2].indexOf("-vf") + 1], "scale=480:480,fps=18");
  assert.equal(result.size, FIGSOM_MAX_BYTES - 4096);
  assert.equal(result.profile.size, 480);
  assert.equal(result.duration, 8);
});

test("throws a clear size error after every compression profile is exhausted", async () => {
  await assert.rejects(
    encodeFigSomAnimation("input.mp4", "sticker.webp", {
      sourceFps: 30,
      runFfmpeg: async () => {},
      getSize: async () => FIGSOM_MAX_BYTES,
      removeFile: async () => {}
    }),
    /500 KB/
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
      getSize: async () => 600_000,
      removeFile: async () => {}
    }),
    /tempo limite total/i
  );

  assert.equal(attempts.length, 2);
});

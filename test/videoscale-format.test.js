import test from "node:test";
import assert from "node:assert/strict";
import { chooseVideoScaleFormat, getYtDlpVideoFormatSelector } from "../videoscale-format.js";

test("lê o campo FORMAT_ID documentado pelo VideoScale", () => {
  const payload = {
    formats: [
      { FORMAT_ID: "22", ext: "mp4", vcodec: "avc1", acodec: "mp4a", height: 720 }
    ]
  };

  assert.equal(chooseVideoScaleFormat(payload, "video"), "22");
});

test("mantém compatibilidade com respostas que usam format_id minúsculo", () => {
  const payload = {
    formats: [
      { format_id: "18", ext: "mp4", vcodec: "avc1", acodec: "mp4a", height: 360 }
    ]
  };

  assert.equal(chooseVideoScaleFormat(payload, "video"), "18");
});

test("ordena vídeos pela resolução textual quando height não é fornecido", () => {
  const payload = {
    formats: [
      { FORMAT_ID: "360", ext: "mp4", vcodec: "avc1", acodec: "mp4a", resolution: "360p" },
      { FORMAT_ID: "720", ext: "mp4", vcodec: "avc1", acodec: "mp4a", resolution: "720p" }
    ]
  };

  assert.equal(chooseVideoScaleFormat(payload, "video"), "720");
});

test("prefere H.264/AAC a VP9/Opus mesmo com resolução menor", () => {
  const payload = {
    formats: [
      { FORMAT_ID: "vp9-1080", ext: "mp4", vcodec: "vp9", acodec: "opus", height: 1080 },
      { FORMAT_ID: "h264-aac-720", ext: "mp4", vcodec: "avc1.4d401f", acodec: "mp4a.40.2", height: 720 }
    ]
  };
  assert.equal(chooseVideoScaleFormat(payload, "video"), "h264-aac-720");
});

test("prefere H.264 quando a origem não oferece AAC no formato H.264", () => {
  const payload = {
    formats: [
      { FORMAT_ID: "vp9-1080", ext: "mp4", vcodec: "vp9", acodec: "opus", height: 1080 },
      { FORMAT_ID: "h264-720", ext: "mp4", vcodec: "avc1.64001f", acodec: "opus", height: 720 }
    ]
  };
  assert.equal(chooseVideoScaleFormat(payload, "video"), "h264-720");
});

test("mantém fallback de maior resolução quando não existe H.264", () => {
  const payload = {
    formats: [
      { FORMAT_ID: "vp9-360", ext: "mp4", vcodec: "vp9", acodec: "opus", height: 360 },
      { FORMAT_ID: "vp9-1080", ext: "mp4", vcodec: "vp9", acodec: "opus", height: 1080 }
    ]
  };
  assert.equal(chooseVideoScaleFormat(payload, "video"), "vp9-1080");
});

test("yt-dlp prioriza H.264/AAC antes dos fallbacks MP4 genéricos", () => {
  const selector = getYtDlpVideoFormatSelector("instagram");
  assert.ok(selector.startsWith("best[ext=mp4][vcodec^=avc1][acodec^=mp4a]"));
  assert.ok(selector.includes("best[ext=mp4][vcodec^=avc1]"));
  assert.ok(selector.endsWith("best[ext=mp4][vcodec!=none][acodec!=none]/best[ext=mp4]/best"));
});

test("YouTube mantém formato 18 como primeira opção e depois tenta H.264/AAC", () => {
  const selector = getYtDlpVideoFormatSelector("youtube");
  assert.ok(selector.startsWith("18/best[ext=mp4][vcodec^=avc1][acodec^=mp4a]"));
});

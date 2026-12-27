import test from "node:test";
import assert from "node:assert/strict";
import {
  YOUTUBE_VIDEO_FORMAT,
  YOUTUBE_MERGED_VIDEO_FORMAT,
  TIKTOK_VIDEO_FORMAT
} from "../whatsapp-video-format.js";

test("YouTube native MP4 selector only falls back to H.264 + AAC", () => {
  assert.match(YOUTUBE_VIDEO_FORMAT, /^18\//);
  assert.match(YOUTUBE_VIDEO_FORMAT, /vcodec\^=avc1/);
  assert.match(YOUTUBE_VIDEO_FORMAT, /acodec\^=mp4a/);
  assert.doesNotMatch(YOUTUBE_VIDEO_FORMAT, /vcodec!=none|acodec!=none/);
});

test("YouTube merged fallback requires H.264 video and AAC audio", () => {
  assert.match(YOUTUBE_MERGED_VIDEO_FORMAT, /bestvideo\[ext=mp4\]\[vcodec\^=avc1\]/);
  assert.match(YOUTUBE_MERGED_VIDEO_FORMAT, /bestaudio\[ext=m4a\]\[acodec\^=mp4a\]/);
  assert.doesNotMatch(YOUTUBE_MERGED_VIDEO_FORMAT, /best\[ext=mp4\]$/);
});

test("TikTok yt-dlp fallback requires H.264 video and AAC audio", () => {
  assert.match(TIKTOK_VIDEO_FORMAT, /vcodec\^=avc1/);
  assert.match(TIKTOK_VIDEO_FORMAT, /acodec\^=mp4a/);
  assert.match(TIKTOK_VIDEO_FORMAT, /^best\[ext=mp4\]\[vcodec\^=avc1\]\[acodec\^=mp4a\]$/);
  assert.doesNotMatch(TIKTOK_VIDEO_FORMAT, /\+/);
});

// Format selectors for MP4 files sent as native WhatsApp video messages.
// WhatsApp Android playback expects H.264 video and AAC audio (or no audio).
// Format 18 is YouTube's legacy MP4/H.264/AAC combined format; the explicit
// codec filters prevent yt-dlp from silently selecting AV1/VP9 in an MP4.
export const YOUTUBE_VIDEO_FORMAT =
  "18/best[ext=mp4][vcodec^=avc1][acodec^=mp4a]";

// Used only when a combined compatible YouTube format is unavailable.
export const YOUTUBE_MERGED_VIDEO_FORMAT =
  "bestvideo[ext=mp4][vcodec^=avc1]+bestaudio[ext=m4a][acodec^=mp4a]/bestvideo[vcodec^=avc1]+bestaudio[acodec^=mp4a]";

// TikTok yt-dlp fallback: require H.264 + AAC in a single MP4 when possible,
// otherwise merge H.264 video with AAC audio.
export const TIKTOK_VIDEO_FORMAT =
  "best[ext=mp4][vcodec^=avc1][acodec^=mp4a]/bestvideo[ext=mp4][vcodec^=avc1]+bestaudio[acodec^=mp4a]/bestvideo[vcodec^=avc1]+bestaudio[acodec^=mp4a]";

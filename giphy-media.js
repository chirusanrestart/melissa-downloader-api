const GIPHY_API_BASE = "https://api.giphy.com/v1";

export function isGiphyMediaPath(pathname) {
  return pathname === "/media/gifs/random" ||
    pathname === "/media/stickers/random" ||
    pathname === "/media/gifs/search" ||
    pathname === "/media/stickers/search";
}

function sendJson(res, status, payload) {
  if (res.headersSent || res.destroyed) return;
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(body.length),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  res.end(body);
}

function normalizeMedia(item, kind) {
  const images = item?.images || {};
  const rendition = images.original || images.fixed_height || images.fixed_width || {};
  const url = typeof rendition.url === "string" ? rendition.url : "";
  if (!url.startsWith("https://")) return null;
  return {
    provider: "giphy",
    id: String(item.id || ""),
    type: kind === "stickers" ? "sticker" : "gif",
    url,
    preview_url: typeof images.fixed_height_small?.url === "string"
      ? images.fixed_height_small.url
      : url,
    width: Number(rendition.width) || null,
    height: Number(rendition.height) || null,
    title: String(item.title || "").slice(0, 200),
    rating: String(item.rating || "").slice(0, 8),
    attribution: "Powered By GIPHY"
  };
}

export async function fetchGiphyMedia({
  kind,
  mode,
  query = "",
  limit = 1,
  offset = 0,
  apiKey = process.env.GIPHY_API_KEY,
  fetchImpl = fetch
}) {
  if (!apiKey) {
    const error = new Error("GIPHY_API_KEY não configurada nos Secrets da API");
    error.statusCode = 503;
    throw error;
  }
  if (!["gifs", "stickers"].includes(kind) || !["random", "search"].includes(mode)) {
    const error = new Error("Tipo ou modo de mídia inválido");
    error.statusCode = 400;
    throw error;
  }
  const endpoint = mode === "random"
    ? `${GIPHY_API_BASE}/${kind}/random`
    : `${GIPHY_API_BASE}/${kind}/search`;
  const params = new URLSearchParams({
    api_key: apiKey,
    rating: "g",
    ...(mode === "search" ? { q: query, limit: String(limit), offset: String(offset) } : {}),
    ...(mode === "random" && query ? { tag: query } : {})
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  timeout.unref?.();
  let upstream;
  try {
    upstream = await fetchImpl(`${endpoint}?${params}`, {
      method: "GET",
      headers: { accept: "application/json" },
      redirect: "error",
      signal: controller.signal
    });
  } catch (cause) {
    const error = new Error(cause?.name === "AbortError"
      ? "Tempo limite ao consultar GIPHY"
      : "Não foi possível consultar GIPHY");
    error.statusCode = 502;
    throw error;
  } finally {
    clearTimeout(timeout);
  }
  if (!upstream.ok) {
    const error = new Error(upstream.status === 429
      ? "Limite de requisições da GIPHY atingido"
      : "GIPHY recusou a requisição");
    error.statusCode = upstream.status === 429 ? 503 : 502;
    error.upstreamStatus = upstream.status;
    throw error;
  }
  let payload;
  try {
    payload = await upstream.json();
  } catch {
    const error = new Error("GIPHY retornou JSON inválido");
    error.statusCode = 502;
    throw error;
  }
  if (mode === "random") {
    const result = normalizeMedia(payload?.data, kind);
    if (!result) {
      const error = new Error("GIPHY não encontrou mídia para essa busca");
      error.statusCode = 404;
      throw error;
    }
    return { ok: true, provider: "giphy", attribution: "Powered By GIPHY", result };
  }
  const results = (Array.isArray(payload?.data) ? payload.data : [])
    .map(item => normalizeMedia(item, kind))
    .filter(Boolean);
  return {
    ok: true,
    provider: "giphy",
    attribution: "Powered By GIPHY",
    query,
    count: results.length,
    pagination: {
      limit,
      offset,
      total_count: Number(payload?.pagination?.total_count) || null
    },
    results
  };
}

export async function handleGiphyRequest(parsedRequest, res) {
  const pathname = parsedRequest.pathname;
  const kind = pathname.includes("/stickers/") ? "stickers" : "gifs";
  const mode = pathname.endsWith("/random") ? "random" : "search";
  const query = String(parsedRequest.searchParams.get("q") || "").trim().slice(0, 120);
  const rawLimit = Number(parsedRequest.searchParams.get("limit") || 10);
  const rawOffset = Number(parsedRequest.searchParams.get("offset") || 0);
  if (mode === "search" && !query) {
    return sendJson(res, 400, { error: "Informe o parâmetro q para pesquisar" });
  }
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 25 ||
      !Number.isInteger(rawOffset) || rawOffset < 0 || rawOffset > 4999) {
    return sendJson(res, 400, { error: "Use limit entre 1 e 25 e offset entre 0 e 4999" });
  }
  try {
    const result = await fetchGiphyMedia({
      kind,
      mode,
      query,
      limit: rawLimit,
      offset: rawOffset
    });
    return sendJson(res, 200, result);
  } catch (error) {
    return sendJson(res, error.statusCode || 502, {
      error: String(error.message || "Falha ao consultar GIPHY").slice(0, 250),
      ...(error.upstreamStatus ? { upstream_status: error.upstreamStatus } : {})
    });
  }
}

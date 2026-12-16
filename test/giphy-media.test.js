import test from "node:test";
import assert from "node:assert/strict";
import { fetchGiphyMedia, isGiphyMediaPath } from "../giphy-media.js";

test("reconhece apenas as rotas públicas de mídia GIPHY", () => {
  assert.equal(isGiphyMediaPath("/media/gifs/random"), true);
  assert.equal(isGiphyMediaPath("/media/stickers/search"), true);
  assert.equal(isGiphyMediaPath("/media/download"), false);
});

test("normaliza uma resposta aleatória da GIPHY", async () => {
  const result = await fetchGiphyMedia({
    kind: "gifs",
    mode: "random",
    apiKey: "test-key",
    fetchImpl: async url => {
      assert.match(String(url), /\/gifs\/random\?/);
      return new Response(JSON.stringify({
        data: {
          id: "abc123",
          title: "Anime",
          images: { original: { url: "https://media.giphy.com/example.gif", width: "480", height: "270" } }
        }
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
  });
  assert.equal(result.result.id, "abc123");
  assert.equal(result.result.width, 480);
  assert.equal(result.attribution, "Powered By GIPHY");
});

test("valida a chave e os parâmetros de busca", async () => {
  await assert.rejects(
    fetchGiphyMedia({ kind: "gifs", mode: "random", apiKey: "" }),
    error => error.statusCode === 503
  );
  await assert.rejects(
    fetchGiphyMedia({ kind: "memes", mode: "random", apiKey: "x" }),
    error => error.statusCode === 400
  );
});

test("normaliza uma lista de resultados de busca", async () => {
  const result = await fetchGiphyMedia({
    kind: "stickers",
    mode: "search",
    query: "anime",
    limit: 5,
    offset: 0,
    apiKey: "test-key",
    fetchImpl: async () => new Response(JSON.stringify({
      data: [{
        id: "sticker1",
        images: { original: { url: "https://media.giphy.com/sticker.webp", width: "512", height: "512" } }
      }],
      pagination: { total_count: 1 }
    }), { status: 200, headers: { "content-type": "application/json" } })
  });
  assert.equal(result.count, 1);
  assert.equal(result.results[0].type, "sticker");
});

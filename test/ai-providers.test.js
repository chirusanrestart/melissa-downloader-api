import test from "node:test";
import assert from "node:assert/strict";
import { createAIProviders } from "../ai-providers.js";

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" }
  });
}

test("Groq distribui chamadas em round-robin", async () => {
  const used = [];
  const providers = createAIProviders({
    env: { groq_api_1: "key-1", groq_api_2: "key-2", groq_api_3: "key-3" },
    fetchImpl: async (_url, options) => {
      used.push(options.headers.authorization);
      return jsonResponse({ model: "test-model", choices: [{ message: { content: "ok" } }] });
    }
  });
  for (let i = 0; i < 4; i++) await providers.chat([{ role: "user", content: "oi" }]);
  assert.deepEqual(used, ["Bearer key-1", "Bearer key-2", "Bearer key-3", "Bearer key-1"]);
});

test("Groq tenta a próxima chave quando uma chave falha", async () => {
  const used = [];
  const providers = createAIProviders({
    env: { groq_api_1: "key-1", groq_api_2: "key-2" },
    fetchImpl: async (_url, options) => {
      used.push(options.headers.authorization);
      if (options.headers.authorization === "Bearer key-1") return jsonResponse({ error: "rate limit" }, 429);
      return jsonResponse({ choices: [{ message: { content: "resposta" } }] });
    }
  });
  const result = await providers.chat([{ role: "user", content: "oi" }]);
  assert.equal(result.content, "resposta");
  assert.deepEqual(used, ["Bearer key-1", "Bearer key-2"]);
});

test("Tavily recebe PESQUISA_API e devolve resultados normalizados", async () => {
  let request;
  const providers = createAIProviders({
    env: { PESQUISA_API: "tavily-secret" },
    fetchImpl: async (url, options) => {
      request = { url, body: JSON.parse(options.body) };
      return jsonResponse({ answer: "resumo", results: [{ title: "Título", url: "https://example.com", content: "texto", score: 0.9 }] });
    }
  });
  const result = await providers.search("anime");
  assert.equal(request.body.api_key, "tavily-secret");
  assert.equal(request.body.query, "anime");
  assert.equal(result.answer, "resumo");
  assert.equal(result.results[0].title, "Título");
});

test("provedores sem chaves retornam erro 503", async () => {
  const providers = createAIProviders({ env: {}, fetchImpl: async () => { throw new Error("não deveria chamar"); } });
  await assert.rejects(providers.chat([{ role: "user", content: "oi" }]), error => error.statusCode === 503);
  await assert.rejects(providers.search("anime"), error => error.statusCode === 503);
});

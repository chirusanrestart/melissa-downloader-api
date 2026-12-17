import test from "node:test";
import assert from "node:assert/strict";
import { createAIProviders } from "../ai-providers.js";

test("lists the Groq model catalog using a server-side key", async () => {
  let captured;
  const providers = createAIProviders({
    env: { groq_api_1: "server-secret-1" },
    fetchImpl: async (url, options) => {
      captured = { url, options };
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          data: [{ id: "openai/gpt-oss-120b", active: true }]
        })
      };
    }
  });

  const result = await providers.listModels();
  assert.equal(captured.url, "https://api.groq.com/openai/v1/models");
  assert.equal(captured.options.method, "GET");
  assert.equal(captured.options.headers.authorization, "Bearer server-secret-1");
  assert.deepEqual(result.data, [{ id: "openai/gpt-oss-120b", active: true }]);
});

test("tries another server-side key when the first key is rejected", async () => {
  const usedKeys = [];
  const providers = createAIProviders({
    env: { groq_api_1: "rejected-key", groq_api_2: "working-key" },
    fetchImpl: async (_url, options) => {
      const key = options.headers.authorization;
      usedKeys.push(key);
      if (key === "Bearer rejected-key") {
        return { ok: false, status: 401, text: async () => "{}" };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ data: [{ id: "openai/gpt-oss-20b", active: true }] })
      };
    }
  });

  const result = await providers.listModels();
  assert.deepEqual(usedKeys, ["Bearer rejected-key", "Bearer working-key"]);
  assert.equal(result.data[0].id, "openai/gpt-oss-20b");
});

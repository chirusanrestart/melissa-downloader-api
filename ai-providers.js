const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const GROQ_MODELS_URL = "https://api.groq.com/openai/v1/models";
const TAVILY_URL = "https://api.tavily.com/search";
const REQUEST_TIMEOUT_MS = 45_000;

function providerError(message, statusCode = 502) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

async function fetchJson(fetchImpl, url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  timer.unref?.();
  try {
    const response = await fetchImpl(url, { ...options, signal: controller.signal });
    const raw = await response.text();
    let data = {};
    try { data = raw ? JSON.parse(raw) : {}; } catch {}
    return { response, data };
  } catch (error) {
    throw providerError(error?.name === "AbortError"
      ? "O provedor excedeu o tempo limite."
      : "Não foi possível conectar ao provedor.", 502);
  } finally {
    clearTimeout(timer);
  }
}

export function createAIProviders({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const groqKeys = [
    env.groq_api_1,
    env.groq_api_2,
    env.groq_api_3
  ].map(value => String(value || "").trim()).filter(Boolean);
  const tavilyKey = String(env.PESQUISA_API || "").trim();
  const defaultModel = String(env.GROQ_MODEL || "openai/gpt-oss-120b").trim();
  let nextGroqKey = 0;

  async function chat(messages, options = {}) {
    if (!groqKeys.length) throw providerError("Nenhuma chave groq_api_1, groq_api_2 ou groq_api_3 está configurada.", 503);
    const first = nextGroqKey % groqKeys.length;
    nextGroqKey = (nextGroqKey + 1) % groqKeys.length;
    let lastError;

    for (let attempt = 0; attempt < groqKeys.length; attempt++) {
      const key = groqKeys[(first + attempt) % groqKeys.length];
      try {
        const { response, data } = await fetchJson(fetchImpl, GROQ_URL, {
          method: "POST",
          headers: {
            authorization: "Bearer " + key,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            model: options.model || defaultModel,
            messages,
            ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
            ...(options.max_tokens === undefined ? {} : { max_tokens: options.max_tokens }),
            ...(options.tools === undefined ? {} : { tools: options.tools }),
            ...(options.tool_choice === undefined ? {} : { tool_choice: options.tool_choice }),
            ...(options.parallel_tool_calls === undefined ? {} : { parallel_tool_calls: options.parallel_tool_calls }),
            ...(options.reasoning_effort === undefined ? {} : { reasoning_effort: options.reasoning_effort })
          })
        });
        if (!response.ok) {
          const retryable = [401, 403, 408, 409, 425, 429].includes(response.status) || response.status >= 500;
          lastError = providerError(
            retryable ? "Uma chave Groq não pôde atender à solicitação." : "A Groq recusou os parâmetros enviados.",
            retryable ? 502 : response.status
          );
          if (retryable) continue;
          throw lastError;
        }
        const choice = data?.choices?.[0];
        const message = choice?.message;
        if (!message || (typeof message.content !== "string" && !Array.isArray(message.tool_calls))) {
          throw providerError("A Groq retornou uma resposta em formato inesperado.");
        }
        const content = typeof message.content === "string" ? message.content : "";
        return {
          model: data.model || options.model || defaultModel,
          content,
          message,
          usage: data.usage || null
        };
      } catch (error) {
        lastError = error;
        if (error.statusCode && error.statusCode !== 502) throw error;
      }
    }
    throw lastError || providerError("Todas as chaves Groq falharam.");
  }

  async function models() {
    if (!groqKeys.length) throw providerError("Nenhuma chave Groq está configurada.", 503);
    let lastError;
    for (const key of groqKeys) {
      try {
        const { response, data } = await fetchJson(fetchImpl, "https://api.groq.com/openai/v1/models", {
          method: "GET",
          headers: { authorization: "Bearer " + key }
        });
        if (response.ok && Array.isArray(data.data)) return { data: data.data };
        lastError = providerError("Não foi possível listar os modelos Groq.", 502);
        if (![401, 403, 408, 409, 425, 429].includes(response.status) && response.status < 500) throw lastError;
      } catch (error) {
        lastError = error;
        if (error.statusCode && error.statusCode !== 502) throw error;
      }
    }
    throw lastError || providerError("Falha ao listar os modelos Groq.");
  }

  async function listModels() {
    if (!groqKeys.length) {
      throw providerError("Nenhuma chave Groq está configurada no servidor.", 503);
    }

    let lastError;
    for (const key of groqKeys) {
      try {
        const { response, data } = await fetchJson(fetchImpl, GROQ_MODELS_URL, {
          method: "GET",
          headers: { authorization: "Bearer " + key }
        });
        if (!response.ok) {
          const retryable = [401, 403, 408, 409, 425, 429].includes(response.status) || response.status >= 500;
          lastError = providerError(
            retryable ? "Uma chave Groq não conseguiu consultar o catálogo." : "A Groq recusou a consulta do catálogo.",
            retryable ? 502 : response.status
          );
          if (retryable) continue;
          throw lastError;
        }
        return { data: Array.isArray(data.data) ? data.data : [] };
      } catch (error) {
        lastError = error;
        if (error.statusCode && error.statusCode !== 502) throw error;
      }
    }

    throw lastError || providerError("Não foi possível consultar os modelos Groq.");
  }

  async function search(query, options = {}) {
    if (!tavilyKey) throw providerError("A variável PESQUISA_API não está configurada.", 503);
    const { response, data } = await fetchJson(fetchImpl, TAVILY_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        api_key: tavilyKey,
        query,
        search_depth: options.searchDepth || "basic",
        max_results: options.maxResults || 5,
        include_answer: true,
        include_raw_content: false
      })
    });
    if (!response.ok) {
      throw providerError(
        response.status === 401 || response.status === 403
          ? "A chave PESQUISA_API foi recusada pela Tavily."
          : "A Tavily não conseguiu concluir a pesquisa.",
        response.status >= 400 && response.status < 500 ? response.status : 502
      );
    }
    return {
      answer: typeof data.answer === "string" ? data.answer : null,
      results: Array.isArray(data.results) ? data.results.slice(0, 10).map(item => ({
        title: String(item.title || "").slice(0, 500),
        url: String(item.url || "").slice(0, 2000),
        content: String(item.content || "").slice(0, 4000),
        score: Number.isFinite(item.score) ? item.score : null,
        published_date: item.published_date || null
      })) : []
    };
  }

  return {
    chat,
    search,
    listModels,
    models,
    getStatus() {
      return {
        groq_keys_configured: groqKeys.length,
        tavily_configured: Boolean(tavilyKey)
      };
    }
  };
}

const DEFAULT_TIMEOUT_MS = 10000;

export function parseAllowedModels(value) {
  let parsed;
  try {
    parsed = Array.isArray(value) ? value : JSON.parse(value || "[]");
  } catch {
    throw new Error("OMNIROUTE_ALLOWED_MODELS_JSON must be valid JSON");
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 1000) {
    throw new Error("OmniRoute requires a non-empty model allowlist with at most 1000 entries");
  }
  if (parsed.some((item) => typeof item !== "string" || !item.trim() || item.length > 300)) {
    throw new Error("OmniRoute model allowlist entries must be non-empty strings up to 300 characters");
  }
  const models = [...new Set(parsed.map((item) => item.trim()))];
  if (models.length !== parsed.length) {
    throw new Error("OmniRoute model allowlist contains duplicate entries");
  }
  return models;
}

function safeError(code, retryable = false) {
  const error = new Error(code);
  error.code = code;
  error.retryable = retryable;
  return error;
}

function keyName(organizationId, resourceId) {
  const clean = (value) => String(value).replace(/[^a-zA-Z0-9_-]/g, "_");
  return "cloud-business-" + clean(organizationId) + "-" + clean(resourceId);
}

export function createOmniRouteAdapter({
  baseUrl,
  inferenceBaseUrl,
  managementToken,
  allowedModels,
  requestLimit = 60,
  monthlyBudget = 5,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch
}) {
  if (!baseUrl || !managementToken) {
    throw new Error("OmniRoute base URL and management access token are required");
  }
  const endpoint = new URL(baseUrl);
  if (!["http:", "https:"].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
    throw new Error("OmniRoute base URL must be an HTTP(S) URL without embedded credentials");
  }
  const models = parseAllowedModels(allowedModels);
  const limit = Number(requestLimit);
  const budget = Number(monthlyBudget);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100000) {
    throw new Error("OmniRoute request limit must be a positive integer");
  }
  if (!Number.isFinite(budget) || budget <= 0) {
    throw new Error("OmniRoute monthly budget must be greater than zero");
  }
  const base = endpoint.toString().replace(/\/$/, "");
  const inferenceEndpoint = new URL(inferenceBaseUrl || base);
  if (!["http:", "https:"].includes(inferenceEndpoint.protocol) || inferenceEndpoint.username || inferenceEndpoint.password) {
    throw new Error("OmniRoute inference base URL must be an HTTP(S) URL without embedded credentials");
  }
  const inferenceBase = inferenceEndpoint.toString().replace(/\/$/, "");

  async function request(path, { method = "GET", body, allowNotFound = false } = {}) {
    let response;
    try {
      response = await fetchImpl(base + path, {
        method,
        headers: {
          Authorization: "Bearer " + managementToken,
          ...(body === undefined ? {} : { "Content-Type": "application/json" })
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch {
      throw safeError("omniroute_network_error", true);
    }
    if (allowNotFound && response.status === 404) return null;
    if (!response.ok) {
      const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
      throw safeError("omniroute_http_" + response.status, retryable);
    }
    if (response.status === 204) return {};
    try {
      return await response.json();
    } catch {
      throw safeError("omniroute_invalid_response");
    }
  }

  async function listKeys() {
    const payload = await request("/api/keys");
    if (!Array.isArray(payload?.keys)) throw safeError("omniroute_invalid_key_list");
    return payload.keys;
  }

  async function deleteKey(id) {
    await request("/api/keys/" + encodeURIComponent(id), { method: "DELETE" });
  }

  async function setMonthlyBudget(apiKeyId, budgetUsd) {
    const value = Number(budgetUsd);
    if (!Number.isFinite(value) || value <= 0) throw new Error("Monthly AI budget must be greater than zero");
    return request("/api/usage/budget", {
      method: "POST",
      body: {
        apiKeyId,
        monthlyLimitUsd: value,
        warningThreshold: 0.8,
        resetInterval: "monthly",
        resetTime: "00:00"
      }
    });
  }

  async function ensureInferenceAuth() {
    let response;
    try {
      response = await fetchImpl(inferenceBase + "/v1/models", { signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw safeError("omniroute_health_unavailable", true);
    }
    if (response.status !== 401 && response.status !== 403) {
      throw safeError("omniroute_inference_auth_not_enforced");
    }
    return true;
  }

  async function createVirtualKey({ organizationId, resourceId, name, budgetUsd = budget }) {
    const deterministicName = keyName(organizationId, resourceId);
    const existing = (await listKeys()).filter((key) => key.name === deterministicName && key.id);
    // A previous worker may have died after key creation but before committing the encrypted key.
    // The raw secret is intentionally unrecoverable from OmniRoute, so revoke the unissued orphan.
    for (const key of existing) await deleteKey(key.id);

    const created = await request("/api/keys", {
      method: "POST",
      body: { name: deterministicName, noLog: true, scopes: [] }
    });
    if (typeof created?.id !== "string" || typeof created?.key !== "string" || !created.key) {
      throw safeError("omniroute_invalid_key_response");
    }

    try {
      await request("/api/keys/" + encodeURIComponent(created.id), {
        method: "PATCH",
        body: {
          name: deterministicName,
          allowedModels: models,
          rateLimits: [{ limit, window: 60 }],
          noLog: true,
          isActive: true,
          scopes: []
        }
      });
      await setMonthlyBudget(created.id, budgetUsd);
      return {
        externalId: created.id,
        key: created.key,
        allowedModels: models
      };
    } catch (error) {
      await deleteKey(created.id).catch(() => {});
      throw error;
    }
  }

  async function setKeyBudget(apiKeyId, budgetUsd) {
    return setMonthlyBudget(apiKeyId, budgetUsd);
  }

  async function getUsage(apiKeyId, startDate) {
    const params = new URLSearchParams({
      range: "30d",
      apiKeyIds: apiKeyId,
      ...(startDate ? { startDate } : {})
    });
    const payload = await request("/api/usage/analytics?" + params.toString());
    const summary = payload?.summary;
    if (!summary || typeof summary !== "object") throw safeError("omniroute_invalid_usage_response");
    return {
      requests: Number(summary.totalRequests || 0),
      inputTokens: Number(summary.promptTokens || 0),
      outputTokens: Number(summary.completionTokens || 0),
      totalTokens: Number(summary.totalTokens || 0),
      costUsd: Number(summary.totalCost || 0),
      firstRequest: summary.firstRequest || null,
      lastRequest: summary.lastRequest || null
    };
  }

  return {
    allowedModels: models,
    ensureInferenceAuth,
    listKeys,
    deleteKey,
    createVirtualKey,
    setKeyBudget,
    getUsage
  };
}

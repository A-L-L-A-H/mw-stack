function records(payload, key) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.governance?.[key])) return payload.governance[key];
  if (Array.isArray(payload?.[key])) return payload[key];
  if (Array.isArray(payload?.data)) return payload.data;
  return [];
}

function record(payload, key) {
  const direct = payload?.[key] ?? payload?.data;
  if (Array.isArray(direct)) return direct[0] ?? {};
  if (direct) return direct;
  const nested = payload?.governance?.[key];
  if (Array.isArray(nested)) return nested[0] ?? {};
  return payload;
}

function identifier(item, alternate) {
  return item?.id ?? item?.[alternate] ?? null;
}

export function parseProviderConfigs(raw) {
  let value;
  try { value = typeof raw === "string" ? JSON.parse(raw) : raw; }
  catch { throw new Error("BIFROST_DEFAULT_PROVIDER_CONFIGS_JSON must be valid JSON"); }
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("Bifrost AI provisioning requires at least one explicit provider configuration");
  }
  for (const item of value) {
    if (!item || typeof item.provider !== "string" || !Array.isArray(item.allowed_models) ||
        item.allowed_models.length === 0 || !Array.isArray(item.key_ids) || item.key_ids.length === 0) {
      throw new Error("Each Bifrost provider config requires provider, allowed_models, and key_ids");
    }
  }
  return value.map((item) => ({ ...item, weight: Number.isFinite(item.weight) ? item.weight : 1 }));
}

export function createBifrostAdapter({
  baseUrl, username, password, providerConfigs, monthlyBudget = process.env.DEFAULT_AI_MONTHLY_BUDGET_USD || 5,
  requestLimit = 60, tokenLimit = 100000, fetchImpl = fetch, timeoutMs = 15000
}) {
  if (!baseUrl || !username || !password) throw new Error("Bifrost management API credentials are not configured");
  const root = new URL(baseUrl);
  if (!["http:", "https:"].includes(root.protocol) || root.username || root.password) {
    throw new Error("Bifrost base URL must be an HTTP(S) URL without embedded credentials");
  }
  const configs = parseProviderConfigs(providerConfigs);
  const budget = Number(monthlyBudget);
  const maxRequests = Number(requestLimit);
  const maxTokens = Number(tokenLimit);
  if (!Number.isFinite(budget) || budget <= 0) throw new Error("Bifrost monthly budget must be greater than zero");
  if (!Number.isInteger(maxRequests) || maxRequests < 1 || !Number.isInteger(maxTokens) || maxTokens < 1) {
    throw new Error("Bifrost request and token limits must be positive integers");
  }
  const apiBase = root.toString().replace(/\/$/, "");

  async function request(path, { method = "GET", body } = {}) {
    let response;
    try {
      response = await fetchImpl(apiBase + path, {
        method,
        headers: {
          Authorization: "Basic " + Buffer.from(username + ":" + password).toString("base64"),
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch {
      const error = new Error("Bifrost management API unavailable");
      error.code = "bifrost_network_error";
      error.retryable = true;
      throw error;
    }
    const text = await response.text();
    let payload = {};
    if (text) {
      try { payload = JSON.parse(text); } catch { payload = {}; }
    }
    if (!response.ok) {
      const error = new Error("Bifrost rejected the management request");
      error.code = "bifrost_http_" + response.status;
      error.retryable = response.status === 429 || response.status >= 500;
      throw error;
    }
    return payload;
  }

  async function ensureInferenceAuth() {
    await request("/api/config", {
      method: "PUT",
      body: { client_config: { enforce_auth_on_inference: true } }
    });
    const config = await request("/api/config");
    const enabled = config?.client?.enforce_auth_on_inference ??
      config?.client_config?.enforce_auth_on_inference;
    if (enabled !== true) {
      const error = new Error("Bifrost virtual-key authentication could not be enforced");
      error.code = "bifrost_auth_not_enforced";
      error.retryable = false;
      throw error;
    }
  }

  async function setCustomerBudget(customerId, budgetUsd) {
    await request("/api/governance/customers/" + encodeURIComponent(customerId), {
      method: "PUT", body: { budget: { max_limit: Number(budgetUsd), reset_duration: "1M" } }
    });
  }

  async function setVirtualKeyBudget(virtualKeyId, budgetUsd) {
    await request("/api/governance/virtual-keys/" + encodeURIComponent(virtualKeyId), {
      method: "PUT", body: { budgets: [{ max_limit: Number(budgetUsd), reset_duration: "1M" }] }
    });
  }

  async function ensureCustomer(organizationId, budgetUsd = budget) {
    const name = "cloud-business-" + organizationId.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 80);
    const existing = records(await request("/api/governance/customers"), "customers")
      .find((item) => item?.name === name);
    if (existing) {
      const id = identifier(existing, "customer_id");
      if (id) {
        await setCustomerBudget(id, budgetUsd);
        return id;
      }
    }
    const createdPayload = await request("/api/governance/customers", {
      method: "POST", body: { name, budget: { max_limit: Number(budgetUsd), reset_duration: "1M" } }
    });
    const created = record(createdPayload, "customer");
    const id = identifier(created, "customer_id");
    if (id) return id;
    const afterCreate = records(await request("/api/governance/customers"), "customers")
      .find((item) => item?.name === name);
    const recoveredId = identifier(afterCreate, "customer_id");
    if (recoveredId) return recoveredId;
    const error = new Error("Bifrost customer creation returned no identifier");
    error.code = "bifrost_invalid_customer_response";
    error.retryable = false;
    throw error;
  }

  async function getVirtualKey(id) {
    const payload = await request("/api/governance/virtual-keys/" + encodeURIComponent(id));
    return record(payload, "virtual_key");
  }

  async function createVirtualKey({ organizationId, resourceId, customerId, name, budgetUsd = budget }) {
    const query = "?metadata_cloud_business_resource_id=" + encodeURIComponent(resourceId);
    const existing = records(await request("/api/governance/virtual-keys" + query), "virtual_keys")
      .find((item) => item?.metadata?.cloud_business_resource_id === resourceId);
    if (existing) {
      const id = identifier(existing, "virtual_key_id");
      if (id) {
        const existingValue = existing?.value ?? existing?.key;
        if (typeof existingValue === "string" && existingValue.startsWith("sk-bf-")) return { externalId: id, key: existingValue };
        const detail = await getVirtualKey(id);
        if (typeof detail?.value === "string" && detail.value) return { externalId: id, key: detail.value };
      }
    }

    const payload = await request("/api/governance/virtual-keys", {
      method: "POST",
      body: {
        name,
        description: "Cloud Business tenant AI gateway credential",
        customer_id: customerId,
        provider_configs: configs,
        budgets: [{ max_limit: Number(budgetUsd), reset_duration: "1M" }],
        rate_limit: {
          token_max_limit: maxTokens,
          token_reset_duration: "1h",
          request_max_limit: maxRequests,
          request_reset_duration: "1m"
        },
        metadata: {
          cloud_business_org_id: organizationId,
          cloud_business_resource_id: resourceId
        },
        is_active: true,
        disable_content_logging: true
      }
    });
    const created = record(payload, "virtual_key");
    const id = identifier(created, "virtual_key_id");
    let key = created?.value ?? created?.key;
    if (id && (typeof key !== "string" || !key)) {
      const detail = await getVirtualKey(id);
      key = detail?.value ?? detail?.key;
    }
    if (!id || typeof key !== "string" || !key.startsWith("sk-bf-")) {
      const error = new Error("Bifrost virtual key response did not contain a usable credential");
      error.code = "bifrost_invalid_virtual_key_response";
      error.retryable = false;
      throw error;
    }
    return { externalId: id, key };
  }

  async function listUsageLogs({ startTime, endTime, limit = 1000, offset = 0 }) {
    const params = new URLSearchParams({
      start_time: startTime,
      end_time: endTime,
      limit: String(limit),
      offset: String(offset)
    });
    return request("/api/logs?" + params.toString());
  }

  return { ensureInferenceAuth, ensureCustomer, createVirtualKey, listUsageLogs, setCustomerBudget, setVirtualKeyBudget };
}

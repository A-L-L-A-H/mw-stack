function safeErrorCode(status) {
  return Number.isInteger(status) ? `coolify_http_${status}` : "coolify_unavailable";
}

export function createCoolifyAdapter({ baseUrl, token, fetchImpl = fetch, timeoutMs = 15000 }) {
  if (!baseUrl || !token) throw new Error("Coolify write adapter is not configured");
  const root = new URL(baseUrl);
  if (!["http:", "https:"].includes(root.protocol) || root.username || root.password) {
    throw new Error("Coolify base URL must be an HTTP(S) URL without embedded credentials");
  }
  const apiBase = `${root.toString().replace(/\/$/, "")}/api/v1`;

  async function request(path, { method = "GET", body } = {}) {
    let response;
    try {
      response = await fetchImpl(`${apiBase}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (error) {
      const failure = new Error("Coolify upstream unavailable");
      failure.code = error?.name === "TimeoutError" ? "coolify_timeout" : "coolify_network_error";
      failure.retryable = true;
      throw failure;
    }

    const text = await response.text();
    let payload = {};
    if (text) {
      try { payload = JSON.parse(text); } catch { payload = {}; }
    }
    if (!response.ok) {
      const failure = new Error("Coolify rejected the provisioning request");
      failure.code = safeErrorCode(response.status);
      failure.retryable = response.status === 429 || response.status >= 500;
      throw failure;
    }
    return payload;
  }

  return {
    async createPublicApplication(binding, input) {
      if (input.idempotencyTag) {
        const existing = await request("/applications?tag=" + encodeURIComponent(input.idempotencyTag));
        const found = Array.isArray(existing) ? existing.find((item) => typeof item?.uuid === "string") : null;
        if (found) return { externalId: found.uuid, deploymentId: null, reused: true };
      }
      const payload = await request("/applications/public", {
        method: "POST",
        body: {
          project_uuid: binding.coolify_project_uuid,
          server_uuid: binding.coolify_server_uuid,
          environment_uuid: binding.coolify_environment_uuid,
          name: input.name,
          git_repository: input.gitRepository,
          git_branch: input.gitBranch,
          build_pack: input.buildPack,
          ...(input.portsExposes ? { ports_exposes: input.portsExposes } : {}),
          ...(input.idempotencyTag ? { tags: [input.idempotencyTag] } : {}),
          is_auto_deploy_enabled: false,
          instant_deploy: true
        }
      });
      if (typeof payload.uuid !== "string" || !payload.uuid) {
        const failure = new Error("Coolify did not return an application UUID");
        failure.code = "coolify_invalid_response";
        failure.retryable = false;
        throw failure;
      }
      return { externalId: payload.uuid, deploymentId: payload.deployment_uuid ?? null };
    },

    async getApplication(externalId) {
      return request(`/applications/${encodeURIComponent(externalId)}`);
    },

    async action(externalId, operation) {
      if (!["start", "stop", "restart"].includes(operation)) {
        const failure = new Error("Unsupported Coolify lifecycle operation");
        failure.code = "unsupported_operation";
        failure.retryable = false;
        throw failure;
      }
      return request(`/applications/${encodeURIComponent(externalId)}/${operation}`, { method: "POST" });
    }
  };
}

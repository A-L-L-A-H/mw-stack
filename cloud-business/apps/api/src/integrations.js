const timeoutMs = Number(process.env.INTEGRATION_TIMEOUT_MS || 5000);

function configured(value) {
  return typeof value === "string" && value.trim().length > 0;
}

async function requestJson(url, headers = {}) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) {
    const error = new Error("upstream request failed");
    error.statusCode = response.status;
    throw error;
  }
  return response.json();
}

function safeError(error) {
  if (error?.name === "TimeoutError" || error?.name === "AbortError") return "upstream_timeout";
  if (Number.isInteger(error?.statusCode)) return `upstream_http_${error.statusCode}`;
  return "upstream_unavailable";
}

function listFrom(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.data)) return payload.data;
  if (Array.isArray(payload?.resources)) return payload.resources;
  return [];
}

function safeResource(item) {
  return {
    id: item?.uuid ?? item?.id ?? null,
    name: item?.name ?? item?.project_name ?? item?.application_name ?? "Unnamed resource",
    status: item?.status ?? item?.state ?? item?.health_status ?? "unknown",
    type: item?.type ?? item?.resource_type ?? null
  };
}

export async function registerIntegrationRoutes(app) {
  app.get("/api/v1/integrations", async () => ({
    integrations: [
      { id: "coolify", configured: configured(process.env.COOLIFY_BASE_URL) && configured(process.env.COOLIFY_API_TOKEN), role: "remote-workload-control-plane" },
      { id: "bifrost", configured: configured(process.env.BIFROST_BASE_URL), role: "ai-gateway" }
    ]
  }));

  app.get("/api/v1/integrations/coolify", async (_request, reply) => {
    const base = (process.env.COOLIFY_BASE_URL || "").replace(/\/$/, "");
    const token = process.env.COOLIFY_API_TOKEN;
    if (!configured(base) || !configured(token)) {
      reply.code(503);
      return { id: "coolify", configured: false, status: "not-configured" };
    }
    try {
      const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
      const paths = ["servers", "projects", "applications", "databases", "services"];
      const payloads = await Promise.all(paths.map((path) => requestJson(`${base}/api/v1/${path}`, headers)));
      return {
        id: "coolify", configured: true, status: "connected",
        resources: Object.fromEntries(paths.map((path, index) => [path, listFrom(payloads[index]).map(safeResource)]))
      };
    } catch (error) {
      reply.code(502);
      return { id: "coolify", configured: true, status: "unavailable", error: safeError(error) };
    }
  });

  app.get("/api/v1/integrations/bifrost", async (_request, reply) => {
    const base = (process.env.BIFROST_BASE_URL || "").replace(/\/$/, "");
    if (!configured(base)) {
      reply.code(503);
      return { id: "bifrost", configured: false, status: "not-configured" };
    }
    try {
      const headers = { Accept: "application/json" };
      if (configured(process.env.BIFROST_READ_VIRTUAL_KEY)) headers["x-bf-vk"] = process.env.BIFROST_READ_VIRTUAL_KEY;
      const payload = await requestJson(`${base}/v1/models`, headers);
      const models = listFrom(payload).map((model) => ({
        id: model?.id ?? model?.model ?? "unknown",
        ownedBy: model?.owned_by ?? model?.provider ?? null
      }));
      return { id: "bifrost", configured: true, status: "connected", models };
    } catch (error) {
      reply.code(502);
      return { id: "bifrost", configured: true, status: "unavailable", error: safeError(error) };
    }
  });
}

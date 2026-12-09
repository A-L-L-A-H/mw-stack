"use server";

import { randomUUID } from "node:crypto";
import { getOrganizationToken } from "@logto/next/server-actions";
import { logtoConfig } from "./logto";

const apiUrl = process.env.API_URL || "http://cloud-api:4400";

async function callTenantApi(organizationId: string, path: string, method: string, body?: unknown) {
  if (!organizationId || organizationId.length > 128) {
    return { ok: false, status: 400, payload: { error: "invalid_organization" } };
  }
  const token = await getOrganizationToken(logtoConfig, organizationId);
  const response = await fetch(apiUrl + path, {
    method,
    cache: "no-store",
    headers: {
      "x-cloud-internal-token": process.env.CLOUD_API_INTERNAL_TOKEN || "",
      Authorization: "Bearer " + token,
      "Idempotency-Key": randomUUID(),
      ...(body ? { "Content-Type": "application/json" } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const payload = await response.json().catch(() => ({ error: "invalid_api_response" }));
  return { ok: response.ok, status: response.status, payload };
}

export async function createTenantApplication(organizationId: string, formData: FormData) {
  const body = {
    name: String(formData.get("name") || "").trim(),
    kind: "application",
    gitRepository: String(formData.get("gitRepository") || "").trim(),
    gitBranch: String(formData.get("gitBranch") || "main").trim(),
    buildPack: String(formData.get("buildPack") || "nixpacks"),
    portsExposes: String(formData.get("portsExposes") || "").trim()
  };
  if (!body.portsExposes) delete (body as { portsExposes?: string }).portsExposes;
  return callTenantApi(organizationId, "/api/v1/tenant/resources", "POST", body);
}

export async function manageTenantApplication(
  organizationId: string,
  resourceId: string,
  operation: "start" | "stop" | "restart"
) {
  if (!/^[0-9a-f-]{36}$/i.test(resourceId)) {
    return { ok: false, status: 400, payload: { error: "invalid_resource_id" } };
  }
  return callTenantApi(
    organizationId,
    "/api/v1/tenant/resources/" + resourceId + "/actions",
    "POST",
    { operation }
  );
}

export async function createTenantAIKey(organizationId: string, name: string) {
  return callTenantApi(organizationId, "/api/v1/tenant/ai-keys", "POST", { name });
}

export async function getTenantCredential(organizationId: string, resourceId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(resourceId)) {
    return { ok: false, status: 400, payload: { error: "invalid_resource_id" } };
  }
  return callTenantApi(
    organizationId,
    "/api/v1/tenant/resources/" + resourceId + "/credential",
    "GET"
  );
}

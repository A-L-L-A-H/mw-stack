"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createTenantAIKey, createTenantApplication, getTenantCredential, manageTenantApplication } from "./actions";

type Resource = { id: string; name: string; kind: string; status: string; provider?: string | null; providerStatus?: string | null; hasExternalResource?: boolean };
type Job = { id: string; resource_id: string; operation: string; status: string; attempts: number; last_error_code?: string | null; created_at: string };
type Quotas = { applications: { used: number; limit: number }; aiGateways: { used: number; limit: number }; monthlyAiUsd: { limit: number } };
type Usage = { upstreamRequests: number; inputTokens: number; outputTokens: number; totalTokens: number; costUsd: number; budgetUsd: number; remainingUsd: number };
type Props = { organizationId: string; resources: Resource[]; jobs: Job[]; quotas: Quotas; usage: Usage; error?: string; roles: string[] };

function responseMessage(result: { ok: boolean; status: number; payload: Record<string, unknown> }) {
  if (result.ok) return result.payload.idempotent ? "Request already received." : "Request queued. Resource state will update after the worker processes it.";
  if (result.payload.error === "tenant_provider_not_ready") return "This workspace has no dedicated Coolify project binding yet.";
  if (result.payload.error === "provisioning_not_enabled") return "Application provisioning is currently disabled by the platform operator.";
  if (result.payload.error === "ai_provisioning_not_enabled") return "AI key provisioning is currently disabled by the platform operator.";
  if (result.payload.error === "ai_public_endpoint_not_enabled") return "The public AI inference endpoint is not enabled yet.";
  if (result.payload.error === "insufficient_organization_permission") return "Your organization role does not have permission for this action.";
  if (result.status === 503) return "Provisioning service is temporarily unavailable.";
  return "Request rejected: " + String(result.payload.error || "unknown_error");
}

export default function TenantWorkspace({ organizationId, resources, jobs, quotas, usage, error, roles }: Props) {
  const router = useRouter();
  const [message, setMessage] = useState(error || "");
  const [busy, setBusy] = useState(false);
  const [credential, setCredential] = useState<{ key: string; baseUrl: string } | null>(null);

  async function submit(formData: FormData) {
    setBusy(true);
    try {
      const result = await createTenantApplication(organizationId, formData);
      setMessage(responseMessage(result));
      if (result.ok) router.refresh();
    } catch {
      setMessage("Unable to submit the request. Please retry.");
    } finally {
      setBusy(false);
    }
  }

  async function createAIKey(formData: FormData) {
    setBusy(true);
    try {
      const result = await createTenantAIKey(organizationId, String(formData.get("name") || "").trim());
      setMessage(responseMessage(result));
      if (result.ok) router.refresh();
    } catch {
      setMessage("Unable to queue the AI gateway request.");
    } finally {
      setBusy(false);
    }
  }

  async function revealCredential(resourceId: string) {
    setBusy(true);
    setCredential(null);
    try {
      const result = await getTenantCredential(organizationId, resourceId);
      if (result.ok && typeof result.payload.key === "string") {
        setCredential({ key: result.payload.key, baseUrl: String(result.payload.baseUrl || "") });
        setMessage("Credential retrieved. Copy it now and keep it private.");
      } else {
        setMessage(responseMessage(result));
      }
    } catch {
      setMessage("Credential retrieval failed.");
    } finally {
      setBusy(false);
    }
  }

  async function runAction(resourceId: string, operation: "start" | "stop" | "restart") {
    setBusy(true);
    try {
      const result = await manageTenantApplication(organizationId, resourceId, operation);
      setMessage(responseMessage(result));
      if (result.ok) router.refresh();
    } catch {
      setMessage("Unable to submit the resource action. Please retry.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="service-card tenant-workspace-card">
      <div className="service-card-top">
        <span className="service-id">ORGANIZATION</span>
        <span className="state state-running"><i />MEMBER</span>
      </div>
      <h3>{organizationId}</h3>
      <p>Roles: {roles.length ? roles.join(", ") : "No organization role claim"}</p>
      <div className="tenant-quota-strip">
        <span>APPLICATIONS <strong>{quotas.applications.used}/{quotas.applications.limit}</strong></span>
        <span>AI GATEWAYS <strong>{quotas.aiGateways.used}/{quotas.aiGateways.limit}</strong></span>
        <span>AI SPEND <strong>{"$" + usage.costUsd.toFixed(2)} / {"$" + usage.budgetUsd.toFixed(2)}</strong></span>
      </div>
      <div className="tenant-usage-detail">
        <span>{usage.upstreamRequests.toLocaleString()} upstream calls</span>
        <span>{usage.totalTokens.toLocaleString()} tokens</span>
        <span>{"$" + usage.remainingUsd.toFixed(2)} remaining this month</span>
      </div>
      <div className="tenant-resource-list">
        <div className="tenant-resource-heading">RESOURCES · {resources.length}</div>
        {resources.length === 0 ? <p>No resources provisioned yet.</p> : resources.map((resource) => (
          <div className="tenant-resource-row" key={resource.id}>
            <div><strong>{resource.name}</strong><small>{resource.kind} · {resource.provider || "pending"} · {resource.status}{resource.providerStatus ? " · " + resource.providerStatus : ""}</small></div>
            {resource.kind === "ai_gateway" && resource.hasExternalResource ? (
              <div className="tenant-resource-actions">
                <button type="button" disabled={busy} onClick={() => revealCredential(resource.id)}>Reveal API key</button>
              </div>
            ) : resource.kind === "application" && resource.hasExternalResource ? (
              <div className="tenant-resource-actions">
                <button type="button" disabled={busy} onClick={() => runAction(resource.id, "start")}>Start</button>
                <button type="button" disabled={busy} onClick={() => runAction(resource.id, "restart")}>Restart</button>
                <button type="button" disabled={busy} onClick={() => runAction(resource.id, "stop")}>Stop</button>
              </div>
            ) : null}
          </div>
        ))}
      </div>
      <div className="tenant-resource-list">
        <div className="tenant-resource-heading">RECENT PROVISIONING JOBS · {jobs.length}</div>
        {jobs.length === 0 ? <p>No provisioning activity yet.</p> : jobs.slice(0, 6).map((job) => (
          <div className="tenant-resource-row" key={job.id}>
            <div><strong>{job.operation} · {job.status}</strong><small>Attempts: {job.attempts}{job.last_error_code ? " · " + job.last_error_code : ""}</small></div>
            <small>{new Date(job.created_at).toLocaleString()}</small>
          </div>
        ))}
      </div>
      <form action={submit} className="tenant-create-form">
        <div className="tenant-resource-heading">CREATE APPLICATION</div>
        <label>Application name<input name="name" required minLength={1} maxLength={80} placeholder="my-app" /></label>
        <label>Public Git repository<input name="gitRepository" type="url" required placeholder="https://github.com/org/repository" /></label>
        <div className="tenant-form-grid">
          <label>Branch<input name="gitBranch" defaultValue="main" required maxLength={128} /></label>
          <label>Build pack<select name="buildPack" defaultValue="nixpacks"><option value="nixpacks">Nixpacks</option><option value="railpack">Railpack</option><option value="static">Static</option><option value="dockerfile">Dockerfile</option><option value="dockercompose">Docker Compose</option></select></label>
        </div>
        <label>Exposed ports (optional)<input name="portsExposes" placeholder="3000" /></label>
        <button type="submit" disabled={busy}>{busy ? "Submitting…" : "Queue deployment request"}</button>
      </form>
      {message && <p className="tenant-feedback" role="status">{message}</p>}
      <form action={createAIKey} className="tenant-create-form">
        <div className="tenant-resource-heading">CREATE AI GATEWAY KEY</div>
        <label>Key name<input name="name" required minLength={1} maxLength={80} placeholder="my-ai-service" /></label>
        <button type="submit" disabled={busy}>{busy ? "Submitting…" : "Queue AI gateway key"}</button>
      </form>
      {credential && <div className="tenant-credential">
        <div className="tenant-resource-heading">PRIVATE API CREDENTIAL</div>
        <small>Base URL</small><code>{credential.baseUrl}</code>
        <small>Virtual key · shown only on request</small><code>{credential.key}</code>
        <button type="button" onClick={() => navigator.clipboard?.writeText(credential.key)}>Copy key</button>
      </div>}
      <div className="service-card-bottom"><span>Tenant isolated</span><span>Logto organization</span></div>
    </article>
  );
}

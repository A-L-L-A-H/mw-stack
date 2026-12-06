type Service = {
  id: string;
  name: string;
  category: string;
  description: string;
  state: string;
  status: string;
  image?: string | null;
  profile: string;
};

type Integration = { id: string; configured: boolean; status?: string; role?: string; models?: { id: string; ownedBy?: string | null }[]; resources?: Record<string, unknown[]>; error?: string };

type ServiceResponse = {
  services: Service[];
  summary?: { total: number; running: number; stopped: number; unavailable: number };
  error?: string;
};

import { getLogtoContext, getOrganizationTokenRSC } from "@logto/next/server-actions";
import { isLogtoConfigured, logtoConfig } from "./logto";
import TenantWorkspace from "./tenant-workspace";

const apiUrl = process.env.API_URL || "http://cloud-api:4400";
const apiHeaders = { "x-cloud-internal-token": process.env.CLOUD_API_INTERNAL_TOKEN || "" };

type TenantResource = { id: string; name: string; kind: string; status: string; provider?: string | null; providerStatus?: string | null; hasExternalResource?: boolean };
type TenantJob = { id: string; resource_id: string; operation: string; status: string; attempts: number; last_error_code?: string | null; created_at: string };
type TenantQuota = { applications: { used: number; limit: number }; aiGateways: { used: number; limit: number }; monthlyAiUsd: { limit: number } };
type TenantUsage = { upstreamRequests: number; inputTokens: number; outputTokens: number; totalTokens: number; costUsd: number; budgetUsd: number; remainingUsd: number };
type TenantResourceResponse = { resources: TenantResource[]; jobs: TenantJob[]; quotas: TenantQuota; usage: TenantUsage; error?: string };

async function getTenantResources(organizationId: string): Promise<TenantResourceResponse> {
  try {
    const token = await getOrganizationTokenRSC(logtoConfig, organizationId);
    const headers = { ...apiHeaders, Authorization: `Bearer ${token}` };
    const [resourcesResponse, jobsResponse, quotasResponse, usageResponse] = await Promise.all([
      fetch(`${apiUrl}/api/v1/tenant/resources`, { cache: "no-store", headers }),
      fetch(`${apiUrl}/api/v1/tenant/jobs`, { cache: "no-store", headers }),
      fetch(`${apiUrl}/api/v1/tenant/quotas`, { cache: "no-store", headers }),
      fetch(`${apiUrl}/api/v1/tenant/usage`, { cache: "no-store", headers })
    ]);
    if (!resourcesResponse.ok) {
      return {
        resources: [],
        jobs: [],
        quotas: { applications: { used: 0, limit: 0 }, aiGateways: { used: 0, limit: 0 }, monthlyAiUsd: { limit: 0 } },
        usage: { upstreamRequests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0, budgetUsd: 0, remainingUsd: 0 },
        error: resourcesResponse.status === 403 ? "Missing resource:read permission" : "Tenant API unavailable"
      };
    }
    const resources = await resourcesResponse.json() as { resources: TenantResource[] };
    const jobs = jobsResponse.ok ? await jobsResponse.json() as { jobs: TenantJob[] } : { jobs: [] };
    const quotaResponse = quotasResponse.ok ? await quotasResponse.json() as { quotas: TenantQuota } : { quotas: { applications: { used: 0, limit: 0 }, aiGateways: { used: 0, limit: 0 }, monthlyAiUsd: { limit: 0 } } };
    const usage = usageResponse.ok ? await usageResponse.json() as TenantUsage : { upstreamRequests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0, budgetUsd: quotaResponse.quotas.monthlyAiUsd.limit, remainingUsd: quotaResponse.quotas.monthlyAiUsd.limit };
    return { resources: resources.resources || [], jobs: jobs.jobs || [], quotas: quotaResponse.quotas, usage };
  } catch {
    return { resources: [], jobs: [], quotas: { applications: { used: 0, limit: 0 }, aiGateways: { used: 0, limit: 0 }, monthlyAiUsd: { limit: 0 } }, usage: { upstreamRequests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0, budgetUsd: 0, remainingUsd: 0 }, error: "Organization token unavailable. Check the Logto API resource and organization role." };
  }
}

async function getServices(): Promise<ServiceResponse> {
  try {
    const response = await fetch(`${apiUrl}/api/v1/services`, { cache: "no-store", headers: apiHeaders });
    return await response.json();
  } catch {
    return { services: [], error: "Cloud API is not reachable yet." };
  }
}

function stateLabel(state: string) {
  if (state === "running") return "Running";
  if (state === "exited") return "Stopped";
  if (state === "not-created") return "Not installed";
  return "Unknown";
}

async function getIntegrations(): Promise<Integration[]> {
  const ids = ["coolify", "bifrost"];
  return Promise.all(ids.map(async (id) => {
    try {
      const response = await fetch(`${apiUrl}/api/v1/integrations/${id}`, { cache: "no-store", headers: apiHeaders });
      return await response.json() as Integration;
    } catch {
      return { id, configured: false, status: "unreachable" } as Integration;
    }
  }));
}

export const dynamic = "force-dynamic";

export default async function Home() {
  if (!isLogtoConfigured()) {
    return (
      <main className="shell">
        <header className="topbar"><div className="brand"><div className="brand-mark">CB</div><div><div className="brand-name">CLOUD BUSINESS</div><div className="brand-subtitle">COMPOSABLE INFRASTRUCTURE</div></div></div><span className="version">IDENTITY SETUP REQUIRED</span></header>
        <section className="hero"><div><div className="eyebrow">PUBLIC CLOUD / IDENTITY</div><h1>Secure access<br /><span>starts here.</span></h1><p>Configure Logto OIDC before opening the Cloud Console to users.</p></div></section>
        <div className="notice">Set LOGTO_ENDPOINT, CONSOLE_BASE_URL, LOGTO_APP_ID, LOGTO_APP_SECRET and a 32+ character LOGTO_COOKIE_SECRET. Then register this Console as a traditional web application in Logto.</div>
      </main>
    );
  }

  const auth = await getLogtoContext(logtoConfig);
  if (!auth.isAuthenticated) {
    return (
      <main className="shell">
        <header className="topbar"><div className="brand"><div className="brand-mark">CB</div><div><div className="brand-name">CLOUD BUSINESS</div><div className="brand-subtitle">COMPOSABLE INFRASTRUCTURE</div></div></div><span className="version">SECURE SIGN-IN</span></header>
        <section className="hero"><div><div className="eyebrow">PUBLIC CLOUD / ACCOUNT</div><h1>Your cloud.<br /><span>Your control.</span></h1><p>Sign in with your verified email account to access the control plane.</p><a className="sign-in-link" href="/sign-in">Continue with email <span>→</span></a></div><div className="hero-stamp"><span>IDENTITY</span><strong>01</strong><span>LOGTO OIDC</span></div></section>
      </main>
    );
  }

  const claims = auth.claims as Record<string, unknown> | undefined;
  const roles = Array.isArray(claims?.roles) ? claims.roles.map(String) : [];
  if (!roles.includes("cloud_admin")) {
    const organizations = Array.isArray(claims?.organizations)
      ? claims.organizations.map(String)
      : [];
    const organizationRoles = Array.isArray(claims?.organization_roles)
      ? claims.organization_roles.map(String)
      : [];
    const tenantData = await Promise.all(organizations.map(async (organizationId) => ({
      organizationId,
      ...(await getTenantResources(organizationId))
    })));

    return (
      <main className="shell">
        <header className="topbar">
          <div className="brand"><div className="brand-mark">CB</div><div><div className="brand-name">CLOUD BUSINESS</div><div className="brand-subtitle">CUSTOMER WORKSPACE</div></div></div>
          <div className="topbar-right"><span className="version">CUSTOMER ACCOUNT</span><a className="sign-out-link" href="/sign-out">Sign out ↗</a></div>
        </header>
        <section className="hero">
          <div><div className="eyebrow">YOUR ORGANIZATIONS / TENANT ACCESS</div><h1>Your workspace.<br /><span>Your resources.</span></h1><p>Choose an organization to view its membership context. Your account cannot access platform-wide infrastructure.</p></div>
          <div className="hero-stamp"><span>TENANT</span><strong>{String(organizations.length).padStart(2, "0")}</strong><span>WORKSPACES</span></div>
        </section>
        {organizations.length === 0 ? (
          <div className="notice">Your account is authenticated, but it is not a member of a Cloud Business organization yet. Ask your organization owner or platform operator to invite you. No infrastructure inventory or cross-tenant data is exposed here.</div>
        ) : (
          <section className="service-group">
            <div className="section-heading"><div><span className="eyebrow">LOGTO ORGANIZATION MEMBERSHIP</span><h2>Your organizations</h2></div><span className="section-count">{organizations.length.toString().padStart(2, "0")} WORKSPACES</span></div>
            <div className="service-grid">
              {tenantData.map(({ organizationId, resources, jobs, quotas, usage, error }) => {
                const memberRoles = organizationRoles
                  .filter((entry) => entry.startsWith(organizationId + ":"))
                  .map((entry) => entry.slice(organizationId.length + 1));
                return (
                  <TenantWorkspace
                    key={organizationId}
                    organizationId={organizationId}
                    resources={resources || []}
                    jobs={jobs || []}
                    quotas={quotas}
                    usage={usage}
                    error={error}
                    roles={memberRoles}
                  />
                );
              })}
            </div>
          </section>
        )}
        <div className="notice">Customer workspace is organization-scoped. Application and AI gateway requests are available only when the platform operator enables the corresponding providers. AI spend/token metering is available; compute/storage usage billing, subscriptions, payment processing, quotas for other service classes, and member self-service are not yet available. Host inventory is never exposed to customer accounts.</div>
        <footer><span>IDENTITY · LOGTO ORGANIZATIONS</span><span>ISOLATED CUSTOMER VIEW · NO HOST INVENTORY</span></footer>
      </main>
    );
  }

  const [data, integrations] = await Promise.all([getServices(), getIntegrations()]);
  const services = data.services || [];
  const running = data.summary?.running ?? services.filter((service) => service.state === "running").length;
  const groups = [...new Set(services.map((service) => service.category))];

  return (
    <main className="shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">CB</div>
          <div>
            <div className="brand-name">CLOUD BUSINESS</div>
            <div className="brand-subtitle">COMPOSABLE INFRASTRUCTURE</div>
          </div>
        </div>
        <div className="topbar-right">
          <span className="live-dot" /> CONTROL PLANE
          <span className="version">{String(claims?.email || claims?.sub || "SIGNED IN")}</span><a className="sign-out-link" href="/sign-out">Sign out ↗</a>
        </div>
      </header>

      <section className="hero">
        <div>
          <div className="eyebrow">INFRASTRUCTURE OVERVIEW / 001</div>
          <h1>Everything connected.<br /><span>Nothing reinvented.</span></h1>
          <p>One console for the open-source engines running your cloud.</p>
        </div>
        <div className="hero-stamp">
          <span>COMPOSABLE</span>
          <strong>01</strong>
          <span>CONTROL PLANE</span>
        </div>
      </section>

      {data.error && <div className="notice">{data.error}</div>}

      <section className="service-group">
        <div className="section-heading"><div><span className="eyebrow">UPSTREAM CONTROL PLANE</span><h2>Connected engines</h2></div></div>
        <div className="service-grid">
          {integrations.map((integration) => (
            <article className="service-card" key={integration.id}>
              <div className="service-card-top"><span className="service-id">{integration.id.toUpperCase()}</span><span className={`state state-${integration.status === "connected" ? "running" : "unknown"}`}><i />{integration.status || (integration.configured ? "Configured" : "Not configured")}</span></div>
              <h3>{integration.id === "coolify" ? "Coolify Worker" : "Bifrost AI Gateway"}</h3>
              <p>{integration.id === "coolify" ? "Remote workload inventory via read-only API token." : `${integration.models?.length ?? 0} models visible through the OpenAI-compatible API.`}</p>
              <div className="service-card-bottom"><span>{integration.configured ? "Adapter enabled" : "Optional integration"}</span><span>{integration.error || integration.role || "Read-only"}</span></div>
            </article>
          ))}
        </div>
      </section>

      <section className="stats">
        <div className="stat-card"><span>REGISTERED ENGINES</span><strong>{services.length}</strong><small>Catalog entries</small></div>
        <div className="stat-card"><span>RUNNING</span><strong className="good">{running}</strong><small>Live containers</small></div>
        <div className="stat-card"><span>STOPPED</span><strong>{data.summary?.stopped ?? 0}</strong><small>Exited containers</small></div>
        <div className="stat-card"><span>NOT CREATED</span><strong>{data.summary?.unavailable ?? 0}</strong><small>Optional / unavailable</small></div>
      </section>

      {groups.map((group) => (
        <section className="service-group" key={group}>
          <div className="section-heading">
            <div><span className="eyebrow">SERVICE DOMAIN</span><h2>{group}</h2></div>
            <span className="section-count">{services.filter((service) => service.category === group).length.toString().padStart(2, "0")} ENGINES</span>
          </div>
          <div className="service-grid">
            {services.filter((service) => service.category === group).map((service) => (
              <article className="service-card" key={service.id}>
                <div className="service-card-top">
                  <span className="service-id">{service.id.toUpperCase()}</span>
                  <span className={`state state-${service.state}`}><i />{stateLabel(service.state)}</span>
                </div>
                <h3>{service.name}</h3>
                <p>{service.description}</p>
                <div className="service-card-bottom">
                  <span>{service.image || service.profile}</span>
                  <span>{service.status}</span>
                </div>
              </article>
            ))}
          </div>
        </section>
      ))}

      <footer>
        <span>IDENTITY · LOGTO OIDC</span>
        <span>UPSTREAM ENGINES · NO CUSTOM REIMPLEMENTATIONS</span>
      </footer>
    </main>
  );
}

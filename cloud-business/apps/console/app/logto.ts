import type { LogtoNextConfig } from "@logto/next";
import { UserScope } from "@logto/next";

export const logtoConfig: LogtoNextConfig = {
  appId: process.env.LOGTO_APP_ID || "not-configured",
  appSecret: process.env.LOGTO_APP_SECRET || "not-configured",
  endpoint: process.env.LOGTO_ENDPOINT || "http://127.0.0.1:3011",
  baseUrl: process.env.CONSOLE_BASE_URL || "http://127.0.0.1:3005",
  cookieSecret: process.env.LOGTO_COOKIE_SECRET || "development-only-change-this-secret",
  cookieSecure: (process.env.CONSOLE_BASE_URL || "").startsWith("https://"),
  resources: [process.env.LOGTO_API_RESOURCE || "https://api.example.com"],
  scopes: [UserScope.Email, UserScope.Roles, UserScope.Organizations, "urn:logto:scope:organization_roles", "resource:read", "resource:create", "resource:manage"]
};

export function isLogtoConfigured() {
  return Boolean(
    process.env.LOGTO_APP_ID &&
    process.env.LOGTO_APP_SECRET &&
    (process.env.LOGTO_COOKIE_SECRET?.length ?? 0) >= 32 &&
    process.env.LOGTO_ENDPOINT &&
    process.env.CONSOLE_BASE_URL
  );
}

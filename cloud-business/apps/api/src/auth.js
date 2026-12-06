import { timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";

function bearerFrom(request) {
  const value = request.headers.authorization;
  if (typeof value !== "string" || !value.startsWith("Bearer ")) return null;
  return value.slice(7).trim() || null;
}

/** Server-to-server gate. Separate from end-user JWT authentication. */
export function registerInternalApiAuth(app, expectedToken) {
  app.addHook("onRequest", async (request, reply) => {
    const pathname = request.url.split("?", 1)[0];
    if (!pathname.startsWith("/api/v1/")) return;
    if (typeof expectedToken !== "string" || expectedToken.length < 32) {
      return reply.code(503).send({ error: "api_auth_not_configured" });
    }
    const supplied = request.headers["x-cloud-internal-token"] ?? "";
    const expectedBytes = Buffer.from(expectedToken);
    const suppliedBytes = Buffer.from(typeof supplied === "string" ? supplied : "");
    const valid = suppliedBytes.length === expectedBytes.length && timingSafeEqual(suppliedBytes, expectedBytes);
    if (!valid) return reply.code(401).send({ error: "internal_service_unauthorized" });
  });
}

/** Verify Logto organization access tokens; ID tokens are not accepted. */
export function createOrganizationAuthenticator({ issuer, audience, jwksUri, verifyToken }) {
  if (typeof issuer !== "string" || !issuer || typeof audience !== "string" || !audience) {
    throw new Error("LOGTO_ISSUER and LOGTO_API_RESOURCE are required for tenant routes");
  }
  const jwks = jwksUri ? createRemoteJWKSet(new URL(jwksUri)) : null;
  return async function authenticateOrganization(request, reply) {
    const token = bearerFrom(request);
    if (!token) return reply.code(401).send({ error: "organization_token_required" });
    try {
      const verified = verifyToken ? await verifyToken(token) : await jwtVerify(token, jwks, {
        issuer, audience, algorithms: ["RS256", "ES256"], requiredClaims: ["sub", "iat", "exp"]
      });
      const payload = verified.payload ?? verified;
      if (payload.iss !== issuer || !payload.sub || !payload.exp || !payload.iat) {
        return reply.code(401).send({ error: "invalid_organization_token" });
      }
      if (payload.aud !== audience && !(Array.isArray(payload.aud) && payload.aud.includes(audience))) {
        return reply.code(401).send({ error: "invalid_organization_token" });
      }
      if (typeof payload.organization_id !== "string" || !payload.organization_id) {
        return reply.code(403).send({ error: "organization_context_required" });
      }
      const scopes = new Set(typeof payload.scope === "string" ? payload.scope.split(/\s+/).filter(Boolean) : []);
      request.organizationAuth = {
        subject: payload.sub, organizationId: payload.organization_id, scopes, issuer: payload.iss
      };
    } catch {
      return reply.code(401).send({ error: "invalid_organization_token" });
    }
  };
}

export function requireOrganizationPermission(permission) {
  return async function authorizeOrganizationPermission(request, reply) {
    if (!request.organizationAuth) return reply.code(401).send({ error: "organization_auth_required" });
    if (!request.organizationAuth.scopes.has(permission)) {
      return reply.code(403).send({ error: "insufficient_organization_permission" });
    }
  };
}

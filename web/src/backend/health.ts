import { createHealthChecker } from "@absolutejs/health";
import { createLinkedProvidersHealthChecks } from "@absolutejs/linked-providers/health";

/**
 * Package health checks, read at /api/admin/health (admins only).
 *
 * Deliberately not mounted at /healthz or /readyz: a hosting probe reads
 * those, and a linked account's provider breaking must never take the site
 * out of rotation. @absolutejs/auth's resolver and stores record themselves,
 * so linked-account tokens, provider failures, the store and token
 * encryption report here with no other wiring.
 */
export const healthChecker = createHealthChecker({
  checks: createLinkedProvidersHealthChecks(),
});

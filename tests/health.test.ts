import { expect, test } from "bun:test";
import { healthChecker } from "../web/src/backend/health";

test("the admin health checker carries the linked-provider checks", async () => {
  expect(healthChecker.names()).toEqual([
    "linked_providers_tokens",
    "linked_providers_provider",
    "linked_providers_store",
    "linked_providers_encryption",
  ]);
  const envelope = await healthChecker.run("readiness");
  expect(envelope.status).toBe("pass");
});

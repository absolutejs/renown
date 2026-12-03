import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProgressBusyError, withLocalLock } from "../core/localStore.ts";

const freshDirectory = () => mkdtempSync(join(tmpdir(), "renown-lock-"));

// A lock left by a process that died: its owner file and an mtime `ageMs` in the past.
const leaveLock = (directory: string, ageMs: number) => {
  const lock = join(directory, ".progress-lock");
  mkdirSync(lock);
  writeFileSync(join(lock, "owner"), "dead-holder");
  const then = new Date(Date.now() - ageMs);
  utimesSync(lock, then, then);
  return lock;
};

describe("progress lock", () => {
  test("a lock its holder stopped refreshing half a minute ago is taken over", async () => {
    const directory = freshDirectory();
    const lock = leaveLock(directory, 31_000);
    const started = Date.now();
    expect(await withLocalLock(() => "saved", directory, { waitMs: 1_000 })).toBe("saved");
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(existsSync(lock)).toBe(false);
  });

  test("a live holder's lock is waited for, then refused as busy", async () => {
    const directory = freshDirectory();
    leaveLock(directory, 0);
    const started = Date.now();
    await expect(withLocalLock(() => "saved", directory, { waitMs: 150 })).rejects.toBeInstanceOf(ProgressBusyError);
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
  });

  test("the lock is released after the work, and nested calls do not wait on themselves", async () => {
    const directory = freshDirectory();
    const result = await withLocalLock(() => withLocalLock(() => "inner", directory, { waitMs: 50 }), directory);
    expect(result).toBe("inner");
    expect(existsSync(join(directory, ".progress-lock"))).toBe(false);
  });

  test("a holder stopped by SIGTERM releases the lock on its way out", async () => {
    const directory = freshDirectory();
    const script = `import { withLocalLock } from ${JSON.stringify(join(import.meta.dir, "../core/localStore.ts"))};
await withLocalLock(async () => { console.log("held"); await new Promise(() => {}); }, ${JSON.stringify(directory)});`;
    const holder = Bun.spawn(["bun", "-e", script], { stdout: "pipe" });
    const reader = holder.stdout.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("held");
    expect(existsSync(join(directory, ".progress-lock"))).toBe(true);
    holder.kill("SIGTERM");
    expect(await holder.exited).toBe(143);
    expect(existsSync(join(directory, ".progress-lock"))).toBe(false);
  });
});

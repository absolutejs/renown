import { runMigrations } from "@absolutejs/auth";

// @absolutejs/auth 0.103.0 keeps only the latest password-reset link per email and
// consumes Postgres credential tokens atomically. Its credentials block adds
// 0003_single_reset_token_per_email (a unique reset-email index, dropping ambiguous
// duplicate links first). Run this before deploying a build on auth >= 0.103.0.
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");

const result = await runMigrations({ blocks: ["credentials"], databaseUrl });
console.log(`auth credentials migrations: applied=${result.applied.length} skipped=${result.skipped.length}`);

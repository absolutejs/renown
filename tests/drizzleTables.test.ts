import { describe, expect, test } from "bun:test";
import { getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "../db/schema.ts";

// Every table db/schema.ts declares must stay assignable to drizzle-orm's PgTable
// (drizzle-orm 1.0.0-rc.5 added the required `isAlias` table config field). The
// annotated array fails typecheck if a table is declared against another drizzle copy.
const tables: PgTable[] = [
  schema.players, schema.playerAccounts, schema.attributionCommits, schema.petSets, schema.petSubjects,
  schema.petPrintings, schema.petSetDisplaySelections, schema.wildSeedSources, schema.collectorBooks,
  schema.collectorBookSlots, schema.walletAccounts, schema.walletTransactions, schema.walletEntries,
  schema.walletReservations, schema.marketListings, schema.marketBuyOrders, schema.marketAuctions,
  schema.marketBids, schema.marketWatchlists, schema.marketTrades, schema.petOwnershipEvents,
  schema.petChainTokens, schema.onchainTransferOutbox, schema.questProgress, schema.seasonChampions,
  schema.follows, schema.achievements, schema.stripeWebhookEvents, schema.playerAchievements, schema.projects,
  schema.playerProjects, schema.playerAttributionSnapshots, schema.playerVisits, schema.pushSubscriptions,
  schema.petLookAssignments, schema.webhookDeliveries, schema.webauthnCredentials, schema.aiAttestationEvents,
];

describe("db/schema.ts tables", () => {
  test("every exported table is a drizzle-orm PgTable", () => {
    const exported = Object.values(schema).filter((value) => is(value, PgTable));
    expect(tables.length).toBe(exported.length);
    for (const table of tables) expect(is(table, PgTable)).toBe(true);
    expect(new Set(tables.map((table) => getTableName(table))).size).toBe(tables.length);
  });
});

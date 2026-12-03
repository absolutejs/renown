import type { Change } from '@absolutejs/changelog';

export const change: Change = {
	kind: "fixed",
	summary: "A hook killed while saving no longer stalls every agent: a dead holder's progress lock is taken over after 30 seconds (was 10 minutes), a stopped holder releases it on SIGTERM/SIGINT/SIGHUP, and the heartbeat and agent hooks wait at most 10 seconds and skip their tick when busy instead of waiting two minutes and failing the turn"
};

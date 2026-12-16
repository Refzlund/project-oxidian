import { afterAll, beforeAll, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { online, until, World, type TestDevice } from './harness';

/**
 * The request budget (Sync architecture → Budgets): each person's hour of typing in a shared note stays under
 * 3,500 Durable Object requests and 30,000 rows written. Raised on 2026-12-16 from 1,000 and 4,000, when edits and
 * cursors started going out as they happen (`LIMITS.liveBatchMs`) instead of every 1.5 s: measured then, about
 * 2,700 and 23,000. Workers Paid includes 1M requests and 50M rows a month, so that is still about 370 hours of
 * steady typing a month before anything is billed beyond the plan. The server's meter counts rows as Cloudflare bills them
 * (deletes included). Typing in real time is measured over more than one 30-second log cycle and scaled to an
 * hour. Added on top, from the statements seen: what the local database doesn't count but Cloudflare does (index
 * rows of the log and of the note's last source, the log's sequence row) and the alarm that writes each delayed log
 * entry (a request, and a row to set it); and the meter's own writes.
 */
let world: World;
let laptop: TestDevice;
let basia: TestDevice;
let phone: TestDevice;

beforeAll(async () => {
	world = new World(undefined, false, { noteLogMs: LIMITS.noteLogMs });
	world.liveBatchMs = LIMITS.liveBatchMs;
	laptop = await world.setup('Arthur');
	await online(laptop);
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone');
	await online(basia);
	await online(phone);
	laptop.fs.put('Typing.md', 'Start\n');
	await world.settle();
});
afterAll(() => world.stop());

/** One person's hour of typing: Durable Object requests (socket messages count 1/20) and rows written. */
const BUDGET = { requests: 3500, writes: 30_000 };

const SECONDS = 34;
const KEYS_PER_SECOND = 6;

async function measure(typists: number) {
	const a = (await laptop.engine.openNote('Typing.md'))!;
	const b = (await basia.engine.openNote('Typing.md'))!;
	await until(() => b.text.toString() === a.text.toString());
	// The first edit after a quiet spell is logged at once (and fetched by every device); measured after that.
	a.text.insert(0, '>');
	await until(() => b.text.toString() === a.text.toString());
	await Bun.sleep(1600);
	const core = world.server.core(world.vault);
	const sql = (core as unknown as { sql: { run: (q: string, ...p: unknown[]) => number | void } }).sql;
	const run = sql.run;
	const seen = { logInserts: 0, logDeletes: 0, sources: 0 };
	sql.run = (q, ...p) => {
		if (q.startsWith('INSERT INTO log ')) seen.logInserts++;
		if (q.startsWith('DELETE FROM log ')) seen.logDeletes++;
		if (q.startsWith('INSERT OR REPLACE INTO note_sources')) seen.sources++;
		return run(q, ...p);
	};
	const before = core.meter.report(1)[0];
	const started = Date.now();
	for (let i = 0; i < SECONDS * KEYS_PER_SECOND; i++) {
		const ch = 'the quick brown fox '[i % 20];
		a.text.insert(a.text.length - 1, ch);
		a.awareness.setLocalStateField('cursor', { anchor: a.text.length - 1, head: a.text.length - 1 });
		if (typists > 1) {
			b.text.insert(0, ch.toUpperCase());
			b.awareness.setLocalStateField('cursor', { anchor: 1, head: 1 });
		}
		// The server's clock runs in real time here, and its timer writes the delayed log entries when due.
		await Bun.sleep(1000 / KEYS_PER_SECOND);
	}
	await until(() => b.text.toString() === a.text.toString(), 5000);
	const elapsed = (Date.now() - started) / 1000;
	const after = core.meter.report(1)[0];
	sql.run = run;
	const used = { requests: after.requests - before.requests, messages: after.messages - before.messages, writes: after.writes - before.writes };
	const perHour = (n: number) => Math.round((n * 3600) / elapsed);
	// Not in the local count: an index row for each log row written or deleted, the log's sequence row, the
	// note-sources index row (written twice by a replace); each delayed log entry's alarm, a request and a row.
	const unseenRows = 2 * seen.logInserts + seen.logDeletes + 2 * seen.sources + seen.logInserts;
	const requests = perHour(used.requests + used.messages / 20 + seen.logInserts);
	const writes = perHour(used.writes + unseenRows) + 60;
	console.log(`${typists} typing ${elapsed.toFixed(1)} s:`, used, seen, `→ an hour: ${requests} requests, ${writes} rows written`);
	// Nothing lost: the stored note reads back whole.
	const id = laptop.engine.fileIdOf('Typing.md')!;
	core.notes.forget(id);
	expect(core.segments.text(id)).toBe(a.text.toString());
	a.close();
	b.close();
	await world.settle();
	return { requests, writes, used, seen };
}

test('one person typing for an hour stays within the budget, the log cycle included', async () => {
	const r = await measure(1);
	expect(r.seen.logInserts).toBeGreaterThanOrEqual(1);
	expect(r.requests).toBeLessThan(BUDGET.requests);
	expect(r.writes).toBeLessThan(BUDGET.writes);
	// Every device has the text once its log entry was due.
	await until(() => phone.fs.text('Typing.md') === laptop.fs.text('Typing.md'), 5000);
}, 90_000);

test("two people typing together for an hour stay within each person's budget", async () => {
	const r = await measure(2);
	expect(r.requests).toBeLessThan(2 * BUDGET.requests);
	expect(r.writes).toBeLessThan(2 * BUDGET.writes);
	// The note's last source is stored at most every half minute, not each batch.
	expect(r.seen.sources).toBeLessThanOrEqual(3);
}, 90_000);

test('the meter counts rows written, deletes included', async () => {
	const core = world.server.core(world.vault);
	const before = core.meter.report(1)[0].writes;
	core['sql'].run("INSERT INTO meta (key, value) VALUES ('t1', 'x'), ('t2', 'y'), ('t3', 'z')");
	core['sql'].run("DELETE FROM meta WHERE key IN ('t1', 't2', 't3')");
	expect(core.meter.report(1)[0].writes - before).toBe(6);
});

test('the meter is kept per hour and shown to admins only', async () => {
	const hours = await laptop.engine.api.usage();
	expect(hours[0].requests).toBeGreaterThan(0);
	expect(hours[0].billable).toBeGreaterThanOrEqual(hours[0].requests);
	const refused = await basia.engine.api.usage().catch((e) => e);
	expect(refused.code).toBe('forbidden');
});

import { afterEach, expect, test } from 'bun:test';
import type { Sql } from '../src/core/sql';
import { online, World } from './harness';

/** What every request to a vault reads before it does anything of its own, and what a device's mark does as somebody types. */
let world: World;
afterEach(() => world.stop());

test('no request reads the row of every file, nor does the alarm that is set after it, nor a device’s mark', async () => {
	world = new World();
	const laptop = await world.setup('Ada');
	await online(laptop);
	for (let i = 0; i < 5; i++) laptop.fs.put(`Notes/${i}.md`, `${i}\n`);
	await world.settle(2);
	const core = world.server.core(world.vault) as unknown as { sql: Sql; tick(): void; nextDue(): number | null; applyMark(device: string, n: number): void };
	const { sql } = core;
	const all = sql.all;
	const asked = new Map<string, unknown[]>();
	const during = (work: () => void) => {
		asked.clear();
		sql.all = ((query: string, ...args: never[]) => (asked.set(query, args), all.call(sql, query, ...args))) as Sql['all'];
		try {
			work();
		} finally {
			sql.all = all;
		}
		// How SQLite says it goes about each. A SCAN is every row, by way of an index too, and so is a SEARCH with no index named.
		return [...asked].map(([query, args]) => ({ query, plan: all.call(sql, `EXPLAIN QUERY PLAN ${query}`, ...(args as never[])).map((row) => String((row as { detail: string }).detail)) }));
	};
	for (const [when, column, index, plans] of [
		['tick', 'log_due', 'log_due', during(() => core.tick())],
		['nextDue', 'log_due', 'log_due', during(() => void core.nextDue())],
		['mark', 'wait_device', 'wait_mark', during(() => core.applyMark(laptop.info.deviceId, 1))]
	] as const) {
		const due = plans.filter(({ query }) => query.includes(`${column} `) && query.includes('FROM files WHERE'));
		expect([when, due.length]).toEqual([when, 1]);
		expect(due[0].plan.join(' ')).toContain(`INDEX files_${index}`);
		expect([when, plans.filter(({ plan }) => plan.some((step) => /^(SCAN (files|f)\b|SEARCH (files|f)\b(?!.* USING ))/.test(step)))]).toEqual([when, []]);
	}
});

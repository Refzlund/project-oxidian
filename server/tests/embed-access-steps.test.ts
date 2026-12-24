import { expect, test } from 'bun:test';
import { SyncError } from '@oxidian/protocol';
import { PRIVATE, updatedVault, type UpdatedVault } from './updated-vault';

/**
 * What it costs to work out who gets the files that notes embed (src/core/embed-access.ts, agent-privacy.ts), counted in what the vault is
 * asked for (`Meter.asked`) and not in time.
 */

/** A folder with two pictures of a name, one in a Private note, an open note that means the other, and a picture in both notes. */
const folder = (name: string) => ({
	[`n0n/One/${name}.png`]: 'PNG one',
	[`n0n/Two/${name}.png`]: 'PNG two',
	'n0n/n0n both.png': 'PNG both',
	'n0n/Diary.md': `${PRIVATE}![[n0n/One/${name}.png]] ![[n0n both.png]]\n`,
	'n0n/Trip.md': `![[${name}.png]] ![[n0n both.png]]\n`
});
/** The two have a name of their own in each folder, or the same in all of them. */
const [OWN, SAME] = [folder('n0n'), folder('same')];

/** A vault of so many folders alike. The first is made as devices make them, the others are rows as theirs. */
function folders(count: number, agents = 1, files = OWN): UpdatedVault {
	const v = updatedVault();
	for (let i = 0; i < agents; i++) v.agent(`Agent ${i}`);
	v.put(files);
	const tables = { files: 'file_id', access: 'file_id', embeds: 'note_id', embed_access: 'file_id' };
	const rows = Object.entries(tables).flatMap(([table, id]) => v.sql.all<Record<string, unknown>>(`SELECT * FROM ${table}`).map((row) => ({ table, id, row })));
	v.sql.tx(() => {
		for (let i = 1; i < count; i++)
			for (const { table, id, row } of rows) {
				const copy = Object.fromEntries(Object.entries(row).map(([column, value]) => [column, column === id ? `${value} ${i}` : typeof value === 'string' ? value.replaceAll('n0n', `n${i}n`) : value]));
				v.sql.run(`INSERT INTO ${table} (${Object.keys(copy).join(', ')}) VALUES (${Object.keys(copy).map(() => '?').join(', ')})`, ...(Object.values(copy) as string[]));
			}
	});
	v.restart();
	return v;
}
const limits = (v: UpdatedVault) => v.sql.all('SELECT f.path, e.level, e.pending, e.held FROM embed_access e JOIN files f ON f.file_id = e.file_id ORDER BY f.path');

/** What all steps after the update ask for, for each folder. */
function perFolder(count: number, agents?: number, files?: typeof OWN): number {
	const v = folders(count, agents, files);
	v.update();
	let asked = 0;
	for (let step = v.step(); step !== null; step = v.step()) asked += step;
	expect(limits(v)).toHaveLength(count);
	return asked / count;
}

test('the steps after an update ask as little for a picture in a large vault as in a small one, and with many agents as with one', () => {
	const few = perFolder(20);
	expect(perFolder(400)).toBeLessThan(few * 1.1);
	expect(perFolder(20, 8)).toBeLessThan(few * 1.1);
	expect(few).toBeLessThan(80);
	// Many of one name, that as many notes embed.
	expect(perFolder(200, 1, SAME)).toBeLessThan(perFolder(40, 1, SAME) * 1.1);
});

test('no question of theirs that comes again reads through a whole table', () => {
	const v = folders(20);
	v.update();
	const asked = new Map<string, number>();
	const { all } = v.sql;
	v.sql.all = (query, ...params) => {
		asked.set(query, (asked.get(query) ?? 0) + 1);
		return all.call(v.sql, query, ...params) as never;
	};
	v.restart();
	while (v.step() !== null);
	const often = [...asked].filter(([, times]) => times > 5).map(([query]) => query);
	expect(often.length).toBeGreaterThan(3);
	const plans = often.flatMap((query) => all.call(v.sql, `EXPLAIN QUERY PLAN ${query}`, ...(query.match(/\?/g) ?? []).map(() => '')) as { detail: string }[]);
	// (There are only ever a few people.)
	expect(plans.map((p) => p.detail).filter((detail) => detail.startsWith('SCAN') && !detail.startsWith('SCAN people'))).toEqual([]);
});

test('a step ends once it has asked for enough, and the next goes on from there, also when the server starts again after each', () => {
	const v = folders(60);
	v.update();
	const whole = v.step()!;
	expect(v.step()).toBeNull();
	const all = limits(v);

	const enough = 100;
	const steps = (after: () => void): number[] => {
		v.update();
		const asked: number[] = [];
		for (let step = v.step(enough); step !== null; step = v.step(enough)) {
			asked.push(step);
			// Each works out one name at least.
			if (asked.length > 60) throw new Error('It doesn’t get on');
			after();
		}
		expect(limits(v)).toEqual(all);
		return asked;
	};
	// (The first also reads which files there are.)
	const [first, ...others] = steps(() => {});
	expect(others.length).toBeGreaterThan(15);
	expect(Math.max(...others)).toBeLessThan(2 * enough);
	expect(first).toBeLessThan(whole / 2);
	steps(v.restart);
});

test('a request runs one step of a large vault’s, and no more', () => {
	const v = folders(700);
	v.update();
	const counts: number[] = [];
	while (counts.at(-1) !== 700) {
		v.core.tick();
		counts.push(limits(v).length);
		if (counts.length > 20) throw new Error('It doesn’t get on');
	}
	expect(counts.length).toBeGreaterThan(1);
	expect(counts[0]).toBeGreaterThan(100);
});

test('what an agent reads costs as little for a file in a large vault as in a small one, also before every picture has been worked out', () => {
	const perFile = (count: number, updated: boolean, files: typeof OWN) => {
		const v = folders(count, 1, files);
		const agent = v.agent('Claude');
		if (updated) v.update();
		else while (v.step() !== null);
		const { meter } = v.core as unknown as { meter: { asked: number } };
		const before = meter.asked;
		// The picture that each folder's open note means, and the one in both notes.
		expect(v.pictures(agent)).toHaveLength(2 * count);
		return (meter.asked - before) / count;
	};
	for (const updated of [false, true]) {
		expect(perFile(400, updated, OWN)).toBeLessThan(perFile(20, updated, OWN) * 1.1);
		expect(perFile(200, updated, SAME)).toBeLessThan(perFile(40, updated, SAME) * 1.1);
	}
}, 20_000);

test('an agent gets a picture by the notes that surely mean it, as others of its name come, go and move', () => {
	// (Alone: with others, what they may read decides too.)
	const v = updatedVault(true);
	const agent = v.agent('Claude');
	v.put({ 'One/p.png': 'PNG one', 'Diary.md': `${PRIVATE}![[p.png]]\n`, 'Trip.md': '![[p.png]]\n' });
	expect(v.pictures(agent)).toEqual(['One/p.png']);
	v.put({ 'Two/p.png': 'PNG two' });
	expect(v.pictures(agent)).toEqual([]);
	v.move('Two/p.png', 'Two/q.png');
	expect(v.pictures(agent)).toEqual(['One/p.png']);
	v.move('Two/q.png', 'Two/p.png');
	expect(v.pictures(agent)).toEqual([]);
	v.move('Two/p.png', null);
	expect(v.pictures(agent)).toEqual(['One/p.png']);
	// One that comes and is undone, after the vault was looked at with it there.
	const { files } = v.core as unknown as { files: { afterWrite: () => void } };
	const { afterWrite } = files;
	let meanwhile: string[] = [];
	files.afterWrite = () => {
		meanwhile = v.pictures(agent);
		throw new SyncError('bad-request');
	};
	expect(() => v.put({ 'Two/p.png': 'PNG two' })).toThrow();
	files.afterWrite = afterWrite;
	expect(meanwhile).not.toContain('One/p.png');
	expect(v.pictures(agent)).toEqual(['One/p.png']);
});

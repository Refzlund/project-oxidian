import { afterAll, beforeAll, expect, test } from 'bun:test';
import { FACTS_READER } from '@oxidian/metadata';
import type { VaultCore } from '../src/core/vault';
import { online, World, type TestDevice } from './harness';

/**
 * What one step of the facts re-read (facts-reread.ts) costs in a vault with many attachments, when the notes'
 * facts differ from what they were only in the reader version stamped on them (`reader`), as every note's did after
 * the stamp arrived. A review measured 2.5–4.7 s a step at 200 attachments: each note's sharing worked out again,
 * and an embed then reached every attachment its owner has (sharing.ts `resolve`).
 */
let world: World;
let laptop: TestDevice;
let core: VaultCore;

type Db = { all<T>(q: string, ...a: unknown[]): T[]; run(q: string, ...a: unknown[]): unknown };
type Pass = { finished: boolean; retried: boolean; step(): number; pending(): boolean };
const inside = () => core as unknown as { sql: Db; factsReread: Pass };

const ATTACHMENTS = 200;
const NOTES = 20;

beforeAll(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	for (const name of ['Basia', 'Carl']) {
		const d = await world.join(await laptop.engine.api.invite('person'), name, `${name}'s laptop`, name);
		await online(d);
	}
	for (let i = 0; i < ATTACHMENTS; i++) laptop.fs.put(`Att/a${String(i).padStart(3, '0')}.png`, `PNG ${i}`);
	// Each note embeds one picture by its bare name, and one by its path.
	for (let i = 0; i < NOTES; i++) laptop.fs.put(`Notes/N${i}.md`, `---\nn: ${i}\n---\n![[a${String(i).padStart(3, '0')}.png]] ![[Att/a${String(100 + i).padStart(3, '0')}.png]]\n`);
	await world.settle();
	core = world.server.core(world.vault);
	// Two hundred uploads: past the 5-second default on a busy machine.
}, 120_000);
afterAll(() => world.stop());

test('a step whose notes changed only their reader stamp stores the stamp, tells subscriptions, and works no sharing out', () => {
	const db = inside().sql;
	const notes = () => db.all<{ file_id: string; facts: string }>("SELECT file_id, facts FROM files WHERE kind = 'note' AND deleted = 0 AND path LIKE 'Notes/%'");
	expect(notes().length).toBe(NOTES);
	// As kept before the stamp: the same facts, no `reader`.
	db.run("UPDATE files SET facts = json_remove(facts, '$.reader') WHERE kind = 'note'");
	expect(notes().every((n) => !('reader' in JSON.parse(n.facts)))).toBe(true);
	const access = () => db.all('SELECT * FROM access ORDER BY file_id, person_id');
	const accessBefore = access();

	db.run("DELETE FROM meta WHERE key = 'facts_read'");
	Object.assign(inside().factsReread, { finished: false, retried: false });
	const queries = { all: 0, run: 0, accessReads: 0 };
	const all = db.all.bind(db);
	const run = db.run.bind(db);
	db.all = <T>(q: string, ...a: unknown[]): T[] => {
		queries.all++;
		if (q.includes('FROM access')) queries.accessReads++;
		return all<T>(q, ...a);
	};
	db.run = (q: string, ...a: unknown[]) => {
		queries.run++;
		return run(q, ...a);
	};
	let changed = 0;
	const started = performance.now();
	try {
		while (inside().factsReread.pending()) changed += inside().factsReread.step();
	} finally {
		db.all = all;
		db.run = run;
	}
	const ms = performance.now() - started;

	expect(changed).toBe(0);
	expect(notes().every((n) => JSON.parse(n.facts).reader === FACTS_READER)).toBe(true);
	expect(access()).toEqual(accessBefore);
	// Sharing never asked: no person's access to any file was read.
	expect(queries.accessReads).toBe(0);
	// Measured on this machine, the pass over these 20 notes: 106 statements and 7 ms. With sharing worked out
	// again for each note: 846 (200 reads of access); with that and every embed reaching all 200 attachments as
	// it did before (sharing.ts `resolve`): 35 484 (9 640 reads of access), 1.2 s.
	expect(queries.all + queries.run).toBeLessThan(NOTES * 20);
	expect(ms).toBeLessThan(2000);
});

test('subscriptions hear of a note whose facts gained only their reader stamp: a lenient view stops reading it as unread', async () => {
	const db = inside().sql;
	db.run("UPDATE files SET facts = json_remove(facts, '$.reader') WHERE kind = 'note'");
	const paths = (items: { path: string }[]) => items.map((i) => i.path).sort();
	// Facts from another reader read as unread: unsure of `n`, a lenient view shows every note.
	const first = await laptop.engine.api.subscribe({ id: 'n0', filter: 'file.inFolder("Notes") && note["n"] == 0', props: ['n'], lenient: true });
	expect(first.items.length).toBe(NOTES);

	db.run("DELETE FROM meta WHERE key = 'facts_read'");
	Object.assign(inside().factsReread, { finished: false, retried: false });
	while (inside().factsReread.pending()) inside().factsReread.step();
	const after = await laptop.engine.api.subscription('n0');
	expect(paths(after.items)).toEqual(['Notes/N0.md']);
});

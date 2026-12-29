import { expect, test } from 'bun:test';
import type { Principal, SubscriptionSpec } from '@oxidian/protocol';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';
import { noteOf } from './agent-harness';

/**
 * Files whose wait is over open one after another. People are told what is so at the end of that round (src/core/sharing.ts `tick`).
 */
function vault() {
	const clock = { now: 1_800_000_000_000 };
	const sql = bunSql();
	const core = new VaultCore(sql, { conns: () => [], now: () => clock.now, noteLogMs: 0 });
	const as = (made: { personId: string; deviceId: string }): Principal => ({ vault: 'v', person: made.personId, device: made.deviceId });
	const anna = as(core.setup('Anna', 'Laptop', 'A'));
	const basia = as(core.claim(core.invite(anna, 'person'), 'Basia', 'Phone', 'B'));
	const made = ([result]: ReturnType<VaultCore['commit']>) => {
		if (!result.ok) throw new Error(result.code);
		return result.fileId;
	};
	const note = (path: string, text: string, by = anna) => made(core.commit(by, [{ op: 'note', path, update: noteOf(text), mtime: 1 }]));
	const picture = (path: string, by = anna) => {
		const content = `${path} of ${by.person}`;
		core.chunkPresent(by, `chunk of ${content}`, content.length);
		return made(core.commit(by, [{ op: 'put', path, base: null, hash: content, size: content.length, mtime: 1, chunks: [{ hash: `chunk of ${content}`, size: content.length }] }]));
	};
	/** Everything that waits is due at once. */
	const round = () => {
		clock.now += 3_600_000;
		core.tick();
	};
	let read = 0;
	/** What Basia is told since the last time she asked: by file, and what of it. */
	const told = () => {
		const page = core.changes(basia, read);
		read = page.next;
		return page.entries.map((e): [string, string] => [e.action === 'hidden' ? e.fileId : e.file.fileId, e.action]);
	};
	const has = (fileId: string) => core.snapshot(basia).files.some((file) => file.fileId === fileId);
	// Two notes show a picture of this name, and only one of them is for others.
	note('Trip.md', '![[photo.png]]\n');
	note('Diary.md', '---\nPrivate: true\n---\n![[photo.png]]\n');
	round();
	told();
	return { core, clock, anna, basia, note, picture, round, told, has };
}

const PICTURES: SubscriptionSpec = { id: 'pictures', filter: 'file.ext == "png" && file.inFolder("One")', lenient: true };
const inView = (v: ReturnType<typeof vault>) => v.core.subscription(v.basia, 'pictures').items.map((item) => item.path);

test('what stays open is told of, and whoever asks again goes on where they were', () => {
	const v = vault();
	const mine = v.picture('One/other.png');
	v.picture('One/photo.png');
	v.picture('Two/photo.png', v.basia);
	v.round();
	expect(v.has(mine)).toBe(true);
	expect(v.told().filter(([fileId]) => fileId === mine)).toEqual([[mine, 'put'], [mine, 'put']]);
	expect(v.told()).toEqual([]);
	const later = v.note('Later.md', 'Text');
	v.round();
	expect(v.told()).toContainEqual([later, 'note']);
});

test('what they had is shut as ever', () => {
	const v = vault();
	v.core.subscribe(v.basia, PICTURES);
	const mine = v.picture('One/photo.png');
	v.round();
	expect(v.has(mine)).toBe(true);
	v.told();
	expect(inView(v)).toEqual(['One/photo.png']);
	v.picture('Two/photo.png', v.basia);
	v.round();
	expect(v.has(mine)).toBe(false);
	expect(v.told()).toContainEqual([mine, 'hidden']);
	expect(inView(v)).toEqual([]);
});

test('where one that is due fails, a view knows of those before it', () => {
	const v = vault();
	v.core.subscribe(v.basia, PICTURES);
	const [first, second] = [v.picture('One/first.png'), v.picture('One/second.png')];
	const { files } = v.core as unknown as { files: { touchClashes(fileId: string, at: string, person: string): void } };
	const touch = files.touchClashes.bind(files);
	files.touchClashes = (fileId, at, person) => {
		if (fileId === second) throw new Error('made up');
		touch(fileId, at, person);
	};
	expect(v.round).toThrow('made up');
	files.touchClashes = touch;
	expect([first, second].map(v.has)).toEqual([true, false]);
	expect(inView(v)).toEqual(['One/first.png']);
});

test('notes are read again first: what waited goes by what they say then', () => {
	const v = vault();
	type Read = { facts: string };
	const { segments, sql, factsReread } = v.core as unknown as { segments: { create(...of: unknown[]): Read }; sql: { run(query: string): void }; factsReread: object };
	const create = segments.create.bind(segments);
	segments.create = (...of) => {
		const read = create(...of);
		return { ...read, facts: JSON.stringify({ ...JSON.parse(read.facts), properties: {} }) };
	};
	const note = v.note('Plan.md', '---\nPrivate: true\n---\n![[plan.png]]\n');
	segments.create = create;
	v.round();
	const mine = v.picture('One/plan.png');
	sql.run("DELETE FROM meta WHERE key = 'notes_read'");
	Object.assign(factsReread, { finished: false, retried: false });
	v.round();
	expect([note, mine].map(v.has)).toEqual([false, false]);
	expect(v.told().filter(([file]) => file === mine)).toEqual([]);
});

import { afterEach, beforeEach, expect, setDefaultTimeout, test } from 'bun:test';
import { LIMITS, SyncError } from '@oxidian/protocol';
import type { Ports } from '@oxidian/sync-client';
import { offline, online, until, World, type TestDevice } from './harness';
import { killedAtEveryStep, pairingOf, startFrom, stateOf, type DeviceState } from './kill-at-every-step';

/**
 * What the server refuses in a note is kept aside, and the server's own copy takes its place in the note. Whenever Obsidian ends on
 * the way, and whatever another program writes meanwhile, the words are on the disk or in the store at each moment.
 */
// Well past what each takes, for a busy computer.
setDefaultTimeout(120_000);
const UNSAVED = '.oxidian/unsaved/';
const NOTE = 'Site/n.md';

let world: World;
let arthur: TestDevice;
let basia: TestDevice;

beforeEach(async () => {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	await until(() => [arthur, basia].every((d) => d.engine.connected));
	arthur.fs.put(NOTE, 'one\n');
	await world.settle();
	expect(basia.fs.text(NOTE)).toBe('one\n');
});
afterEach(() => world.stop());

/** What she may do in the folder from now on. */
const may = (level: 'read' | 'hidden') => arthur.engine.api.setRules([{ id: 'basia', filter: 'file.inFolder("Site")', who: [basia.info.personId], level }]);
const mayOnlyRead = () => may('read');

/** Her device as Obsidian left it, the folder closed to her since: `typed` is in the note's document alone (typed last, never saved), `saved` in its file. */
async function endedWith({ typed, saved }: { typed?: string; saved?: string }): Promise<DeviceState> {
	const note = typed === undefined ? null : (await basia.engine.openNote(NOTE))!;
	if (note) await until(() => note.answered === true);
	const inside = basia.engine as unknown as { conn: { stop(): void }; notes: { saved(): Promise<void> } };
	inside.conn.stop();
	if (note) note.text.insert(note.text.length, typed!);
	await inside.notes.saved();
	const state = stateOf(basia);
	// (Closed to her before she stops: what waits is sent then.)
	await mayOnlyRead();
	await offline(basia);
	if (saved !== undefined) state.files.set(NOTE, { bytes: new TextEncoder().encode(saved), mtime: Date.now() + 5000 });
	return state;
}

for (const [name, left] of [
	['typed last in an open note', { typed: 'hers\n' }],
	['saved in the note by a program', { saved: 'one\nhers\n' }]
] as const)
	test(`refused at the next start, and Obsidian ends at any step of that: what was ${name} is kept aside, once`, async () => {
		const state = await endedWith(left);
		const faults: string[] = [];
		const steps: string[] = [];
		for await (const { run, at } of killedAtEveryStep(state, pairingOf(basia))) {
			if (at === null) steps.push(...run.power.steps);
			const next = startFrom(stateOf(run), pairingOf(basia));
			await next.done();
			await next.engine.syncNow();
			await next.engine.stop();
			const kept = [...next.fs.files.keys()].filter((path) => next.fs.text(path)?.includes('hers'));
			if (kept.join() !== `${UNSAVED}${NOTE}` || next.fs.text(kept[0]) !== 'one\nhers\n') faults.push(`${at}: ${JSON.stringify(kept.map((path) => [path, next.fs.text(path)]))}`);
			if (next.fs.text(NOTE) !== 'one\n') faults.push(`${at}: the note is ${JSON.stringify(next.fs.text(NOTE))}`);
		}
		expect(faults).toEqual([]);
		// (The moment it's about is among them.)
		expect(steps).toContain(`writeText ${UNSAVED}${NOTE}`);
		expect(arthur.fs.text(NOTE)).toBe('one\n');
	});

test('another program saves the note again while the server is asked for its copy: that is kept aside too', async () => {
	await mayOnlyRead();
	const { api } = basia.engine;
	const real = api.noteState.bind(api);
	let again = false;
	// (The whole of it, as it's asked for when the note starts over.)
	api.noteState = async (key, has) => {
		if (has === 'AA==' && !again) {
			again = true;
			basia.fs.put(NOTE, 'one\nhers\nand more of hers\n');
		}
		return real(key, has);
	};
	basia.fs.put(NOTE, 'one\nhers\n');
	basia.engine.fileChanged(NOTE);
	await until(() => again);
	await basia.engine.idle();
	await basia.engine.syncNow();
	// (Told of are the words that were refused, not the other program's.)
	expect(basia.events.flatMap((e) => (e.type === 'refused' ? [basia.fs.text((e.value as { copy: string }).copy)] : []))).toEqual(['one\nhers\n']);
	const aside = [...basia.fs.files.keys()].filter((path) => path.startsWith(UNSAVED)).map((path) => basia.fs.text(path));
	expect(aside.sort()).toEqual(['one\nhers\n', 'one\nhers\nand more of hers\n']);
	expect(basia.fs.text(NOTE)).toBe('one\n');
	expect(arthur.fs.text(NOTE)).toBe('one\n');
});

/** Her note is open, and closed to her now; `meanwhile` runs as her words, refused, are first written aside. */
async function refusedWhileOpen(meanwhile: (note: NonNullable<Awaited<ReturnType<typeof basia.engine.openNote>>>) => void | Promise<void>) {
	const note = (await basia.engine.openNote(NOTE))!;
	await until(() => note.answered === true);
	await mayOnlyRead();
	const { fs } = basia;
	const real = fs.writeText.bind(fs);
	let times = 0;
	fs.writeText = async (path, text) => {
		if (path.startsWith(UNSAVED) && times++ === 0) await meanwhile(note);
		return real(path, text);
	};
	note.text.insert(note.text.length, 'he');
	await until(() => times > 0);
	await basia.engine.idle();
	return note;
}
const aside = () => [...basia.fs.files.keys()].filter((path) => path.startsWith(UNSAVED)).map((path) => [path.slice(UNSAVED.length), basia.fs.text(path)]);

test('she types on while her words are written aside: one copy, with all of them', async () => {
	const note = await refusedWhileOpen((open) => open.text.insert(open.text.length, 'rs\n'));
	expect(note.text.toString()).toBe('one\n');
	expect(aside()).toEqual([[NOTE, 'one\nhers\n']]);
	note.release();
});

test("the copy can't be written: her words stay in the note, and come aside at a later pass", async () => {
	const note = await refusedWhileOpen(() => {
		throw new Error('The disk is full');
	});
	await basia.engine.syncNow();
	await basia.engine.idle();
	expect([note.text.toString(), aside()]).toEqual(['one\n', [[NOTE, 'one\nhe']]]);
	note.release();
});

test('she closes the note just then, saved before its last words: one copy, with all of them', async () => {
	const note = await refusedWhileOpen((open) => {
		basia.fs.put(NOTE, 'one\nh');
		basia.engine.fileChanged(NOTE);
		open.release();
	});
	await world.settle();
	expect(note.text.toString()).toBe('one\n');
	expect([basia.fs.text(NOTE), aside()]).toEqual(['one\n', [[NOTE, 'one\nhe']]]);
});

test('typed in two goes, both refused: dealt with, they hold up nothing else of hers', async () => {
	const note = await refusedWhileOpen(() => {});
	const inside = basia.engine as unknown as { notes: { handle(message: object): void } };
	inside.notes.handle({ t: 'error', file: basia.engine.fileIdOf(NOTE), code: 'forbidden' });
	await basia.engine.idle();
	expect(aside()).toEqual([[NOTE, 'one\nhe']]);
	// (A new file waits on the server for this device's word on what it has sent.)
	basia.fs.put('new.png', 'a picture');
	basia.engine.fileChanged('new.png');
	await until(() => arthur.fs.files.has('new.png'));
	note.release();
});

test('the same words refused twice are kept once, and both times it says where', async () => {
	await mayOnlyRead();
	const said: unknown[] = [];
	basia.engine.on('refused', ({ path, code, copy }) => said.push([path, code, copy]));
	for (const time of [1, 2]) {
		basia.fs.put(NOTE, 'one\nhers\n');
		basia.engine.fileChanged(NOTE);
		await until(() => said.length === time);
		await basia.engine.idle();
		expect(basia.fs.text(NOTE)).toBe('one\n');
	}
	expect(said).toEqual(Array(2).fill([NOTE, 'forbidden', `${UNSAVED}${NOTE}`]));
	expect(aside()).toEqual([[NOTE, 'one\nhers\n']]);
});

test('she pastes too much while sync is busy with something else, and Obsidian ends before it comes to that: it is kept aside at the next start', async () => {
	const pasted = `hers ${'y'.repeat(LIMITS.segmentHardCap)}\n`;
	const note = (await basia.engine.openNote(NOTE))!;
	await until(() => note.answered === true);
	const inside = basia.engine as unknown as { conn: { stop(): void }; enqueue(work: () => Promise<void>): void; notes: { markEveryMs: number; refused(fileId: string, code: string): void; saved(): Promise<void> } };
	inside.notes.markEveryMs = 0;
	let done = () => {};
	inside.enqueue(() => new Promise((resolve) => (done = resolve)));
	const { refused } = inside.notes;
	let isRefused = false;
	inside.notes.refused = (fileId, code) => {
		refused(fileId, code);
		isRefused = true;
	};
	note.text.insert(note.text.length, pasted);
	await until(() => isRefused);
	// (Longer than the count of what was sent waits.)
	await Bun.sleep(1000);
	await inside.notes.saved();
	inside.conn.stop();
	const state = stateOf(basia);

	const next = startFrom(state, pairingOf(basia));
	await next.done();
	await next.engine.stop();
	done();
	expect([...next.fs.files.keys()].filter((path) => next.fs.text(path)?.includes('hers'))).toEqual([`${UNSAVED}${NOTE}`]);
});

/** What the server refuses her next waits its turn behind other work of sync's: `isRefused` resolves once it does, and `go` has its turn come. */
function waitsItsTurn(): { isRefused(): Promise<void>; go(): void } {
	const inside = basia.engine as unknown as { enqueue(work: () => Promise<void>): void; notes: { refused(fileId: string, code: string): void } };
	const { refused } = inside.notes;
	let isRefused = false;
	let go = () => {};
	inside.notes.refused = (fileId, code) => {
		inside.notes.refused = refused;
		inside.enqueue(() => new Promise((resolve) => (go = resolve)));
		refused(fileId, code);
		isRefused = true;
	};
	return { isRefused: () => until(() => isRefused), go: () => go() };
}

test('she renames the note while its refusal waits its turn: the words she typed last are kept aside', async () => {
	const note = (await basia.engine.openNote(NOTE))!;
	await until(() => note.answered === true);
	await mayOnlyRead();
	const turn = waitsItsTurn();
	note.text.insert(note.text.length, 'hers\n');
	await turn.isRefused();
	await basia.fs.rename(NOTE, 'Site/m.md');
	basia.engine.fileRenamed(NOTE, 'Site/m.md');
	turn.go();
	await basia.engine.idle();
	expect(aside()).toEqual([[NOTE, 'one\nhers\n']]);
	expect(note.text.toString()).toBe('one\n');
	note.release();
});

test('a program saves far too much in a note, and she renames it while that refusal waits its turn: it is kept aside, and the note is at its new name, as everybody has it', async () => {
	const saved = `one\nhers ${'y'.repeat(LIMITS.segmentHardCap)}\n`;
	const turn = waitsItsTurn();
	basia.fs.put(NOTE, saved);
	basia.engine.fileChanged(NOTE);
	await turn.isRefused();
	await basia.fs.rename(NOTE, 'Site/m.md');
	basia.engine.fileRenamed(NOTE, 'Site/m.md');
	turn.go();
	await world.settle();
	expect(aside().map(([path, text]) => [path, text === saved])).toEqual([[NOTE, true]]);
	for (const { fs } of [arthur, basia]) expect([...fs.files.keys()].filter((path) => path.startsWith('Site/')).map((path) => [path, fs.text(path)?.slice(0, 20)])).toEqual([['Site/m.md', 'one\n']]);
});

for (const [then, level] of [['closed to her', 'hidden'], ['still open to her to read', 'read']] as const)
	for (const ends of [false, true])
		test(`she renames the note while its refusal waits, and it is ${then} by its turn${ends ? ', Obsidian having ended and started again' : ''}: the words are kept aside`, async () => {
			const note = (await basia.engine.openNote(NOTE))!;
			await until(() => note.answered === true);
			await mayOnlyRead();
			const turn = waitsItsTurn();
			note.text.insert(note.text.length, 'hers\n');
			await turn.isRefused();
			await may(level);
			await basia.fs.rename(NOTE, 'Site/m.md');
			basia.engine.fileRenamed(NOTE, 'Site/m.md');
			const inside = basia.engine as unknown as { conn: { stop(): void }; notes: { saved(): Promise<void> } };
			await inside.notes.saved();
			let { fs } = basia;
			if (ends) {
				const state = stateOf(basia);
				inside.conn.stop();
				const next = startFrom(state, pairingOf(basia));
				await next.done();
				await next.engine.stop();
				({ fs } = next);
			}
			turn.go();
			if (!ends) await basia.engine.syncNow();
			// (The server tells of the move first then, and it is that file by its new name.)
			expect([...fs.files.keys()].filter((path) => fs.text(path)?.includes('hers'))).toEqual([UNSAVED + (ends && level === 'hidden' ? 'Site/m.md' : NOTE)]);
			note.release();
		});

test('she renames the note while its refusal waits, and Obsidian ends; another program saves it by its new name, and it is closed to her: both are still there', async () => {
	const inside = basia.engine as unknown as { conn: { stop(): void }; notes: { saved(): Promise<void>; texts(fileId: string): Promise<{ length: number; insert(at: number, text: string): void }[]> } };
	const [text] = await inside.notes.texts(basia.engine.fileIdOf(NOTE)!);
	await mayOnlyRead();
	const turn = waitsItsTurn();
	text.insert(text.length, 'hers\n');
	await turn.isRefused();
	await may('hidden');
	await basia.fs.rename(NOTE, 'Site/m.md');
	basia.engine.fileRenamed(NOTE, 'Site/m.md');
	await inside.notes.saved();
	const state = stateOf(basia);
	inside.conn.stop();
	state.files.set('Site/m.md', { bytes: new TextEncoder().encode('one\nby a program\n'), mtime: Date.now() + 5000 });
	const next = startFrom(state, pairingOf(basia));
	await next.done();
	await next.engine.stop();
	turn.go();
	const texts = [...next.fs.files.keys()].map((path) => next.fs.text(path));
	for (const kept of ['one\nhers\n', 'one\nby a program\n']) expect(texts.filter((held) => held === kept)).toHaveLength(1);
});

test('most of the vault is taken away while the refusal waits its turn, and she has it come again: her words are kept aside, and the note is there', async () => {
	const others = Array.from({ length: 40 }, (_, i) => `Mine/${i}.md`);
	for (const path of ['Kept.md', ...others]) basia.fs.put(path, `{"mine": "${path}"}\n`);
	await world.settle();
	const note = (await basia.engine.openNote(NOTE))!;
	await until(() => note.answered === true);
	await mayOnlyRead();
	const asked: number[] = [];
	basia.engine.on('paused', ({ deletes }) => void (deletes && asked.push(deletes)));
	const turn = waitsItsTurn();
	note.text.insert(note.text.length, 'hers\n');
	await turn.isRefused();
	for (const path of [NOTE, ...others]) basia.fs.files.delete(path);
	turn.go();
	await basia.engine.syncNow();
	await until(() => asked.length > 0);
	expect(aside()).toEqual([[NOTE, 'one\nhers\n']]);
	note.release();
	await basia.engine.bringBack();
	await basia.engine.syncNow();
	expect([basia.fs.text(NOTE), others.filter((path) => basia.fs.files.has(path)).length]).toEqual(['one\n', 40]);
	expect(aside()).toEqual([[NOTE, 'one\nhers\n']]);
});

test('she deletes the note in Obsidian while its refusal waits its turn: it went with what was in it, and nothing comes aside', async () => {
	await mayOnlyRead();
	const turn = waitsItsTurn();
	basia.fs.put(NOTE, 'one\nhers\n');
	basia.engine.fileChanged(NOTE);
	await turn.isRefused();
	(basia.engine as unknown as { ports: Ports }).ports.deletedBy = () => 'here';
	await basia.fs.remove(NOTE, false);
	basia.engine.fileDeleted(NOTE);
	turn.go();
	await basia.engine.idle();
	expect(aside()).toEqual([]);
});

test('closed to her, and the server fails as it is asked what became of the note: the words count as not sent, and are kept aside at the next start when Obsidian ends then', async () => {
	const inside = basia.engine as unknown as { conn: { stop(): void }; pullNow(): Promise<void>; refusing: Set<string>; notes: { markEveryMs: number; made: number; markSent: number; saved(): Promise<void>; texts(fileId: string): Promise<{ length: number; insert(at: number, text: string): void }[]> } };
	inside.notes.markEveryMs = 0;
	let failed = 0;
	inside.pullNow = async () => {
		failed++;
		throw new SyncError('server-error', 503);
	};
	const [text] = await inside.notes.texts(basia.engine.fileIdOf(NOTE)!);
	await may('hidden');
	text.insert(text.length, 'hers\n');
	await until(() => failed > 0 && inside.refusing.size === 0);
	// (Longer than the count of what was sent waits.)
	await Bun.sleep(1000);
	expect(inside.notes.markSent).toBeLessThan(inside.notes.made);
	await inside.notes.saved();
	const state = stateOf(basia);
	inside.conn.stop();
	const next = startFrom(state, pairingOf(basia));
	await next.done();
	await next.engine.stop();
	expect([...next.fs.files.keys()].filter((path) => next.fs.text(path)?.includes('hers'))).toEqual([`${UNSAVED}${NOTE}`]);
});

test('the disk is full for some passes: no empty copies are left of the tries, and with room again there is one, with her words', async () => {
	const { fs } = basia;
	const real = fs.writeText.bind(fs);
	let [isFull, tries] = [true, 0];
	// As a disk does it: the file is there, and empty.
	fs.writeText = async (path, text) => {
		if (!isFull) return real(path, text);
		tries++;
		await real(path, '');
		throw new Error('no room');
	};
	await mayOnlyRead();
	fs.put(NOTE, 'one\nhers\n');
	basia.engine.fileChanged(NOTE);
	await until(() => tries > 0);
	await basia.engine.idle();
	for (let i = 0; i < 3; i++) await basia.engine.syncNow();
	expect(tries).toBeGreaterThan(1);
	expect([fs.text(NOTE), aside()]).toEqual(['one\nhers\n', []]);
	isFull = false;
	await basia.engine.syncNow();
	await basia.engine.idle();
	expect([fs.text(NOTE), aside()]).toEqual(['one\n', [[NOTE, 'one\nhers\n']]]);
});

test('she types on while her words are written aside, and there is no room for the rest: a later pass keeps all of them, in one copy', async () => {
	const { fs } = basia;
	const real = fs.writeText.bind(fs);
	let writes = 0;
	fs.writeText = async (path, text) => {
		const isFull = path.startsWith(UNSAVED) && ++writes === 2;
		await real(path, isFull ? '' : text);
		if (isFull) throw new Error('no room');
	};
	const note = await refusedWhileOpen((open) => open.text.insert(open.text.length, 'rs\n'));
	await until(() => writes > 1);
	await basia.engine.syncNow();
	await basia.engine.idle();
	expect([note.text.toString(), aside()]).toEqual(['one\n', [[NOTE, 'one\nhers\n']]]);
	note.release();
});

test('her words are refused in two goes, and the file of her open note has only the first of them by then: one copy, with all of them', async () => {
	const note = await refusedWhileOpen((open) => {
		basia.fs.put(NOTE, 'one\nh');
		basia.engine.fileChanged(NOTE);
		open.text.insert(open.text.length, 'rs\n');
		const inside = basia.engine as unknown as { notes: { handle(message: object): void } };
		inside.notes.handle({ t: 'error', file: basia.engine.fileIdOf(NOTE), code: 'forbidden' });
	});
	expect(aside()).toEqual([[NOTE, 'one\nhers\n']]);
	note.release();
});

test('the same words are refused again, and she changes them at that moment: the copy from before stays as it was, and there is one of the new ones', async () => {
	await mayOnlyRead();
	const { fs } = basia;
	fs.put(NOTE, 'one\nhers\n');
	basia.engine.fileChanged(NOTE);
	await until(() => aside().length > 0);
	await basia.engine.idle();

	const note = (await basia.engine.openNote(NOTE))!;
	await until(() => note.answered === true);
	const real = fs.readText.bind(fs);
	let times = 0;
	fs.readText = async (path) => {
		// (Looked at: whether it is what is to be kept now.)
		if (path.startsWith(UNSAVED) && times++ === 0) note.text.delete(4, 4);
		return real(path);
	};
	note.text.insert(note.text.length, 'hers\n');
	await until(() => times > 0);
	await basia.engine.idle();
	expect(aside().sort()).toEqual([[`Site/n 2.md`, 'one\n\n'], [NOTE, 'one\nhers\n']]);
	note.release();
});

test("the note went with an emptied vault, and can't be put back yet: her words in it, refused meanwhile, are kept aside", async () => {
	const state = await endedWith({ typed: 'hers\n' });
	// (She asked for all of it to come again, and Obsidian ended.)
	state.data.set('device-take-back', [basia.engine.fileIdOf(NOTE)]);
	state.files.delete(NOTE);
	const next = startFrom(state, pairingOf(basia));
	const real = next.fs.writeText.bind(next.fs);
	next.fs.writeText = async (path, text) => {
		if (path === NOTE) throw new Error('The folder is locked');
		return real(path, text);
	};
	await next.done();
	await next.engine.idle();
	await next.engine.stop();
	expect([...next.fs.files.keys()].filter((path) => next.fs.text(path)?.includes('hers'))).toEqual([`${UNSAVED}${NOTE}`]);
});

/** Starts her device on what Obsidian left, with its welcome there before anything is read of what others did, and lets it finish. */
async function startsAgain(state: DeviceState) {
	const next = startFrom(state, pairingOf(basia));
	const inside = next.engine as unknown as { pullNow(...asked: unknown[]): Promise<void> };
	const pull = inside.pullNow.bind(inside);
	inside.pullNow = async (...asked) => {
		await until(() => next.engine.connected, 10_000);
		await Bun.sleep(50);
		return pull(...asked);
	};
	await next.done();
	await next.engine.syncNow();
	await next.engine.stop();
	return [...next.fs.files.keys()].filter((path) => path.startsWith(UNSAVED)).map((path) => [path.slice(UNSAVED.length), next.fs.text(path)]);
}

test('closed to her while the disk is full, and Obsidian ends: with room again at the next start, her words are kept aside', async () => {
	const inside = basia.engine as unknown as { conn: { stop(): void }; enqueue(work: () => Promise<void>): void; refusing: Set<string>; notes: { markEveryMs: number; saved(): Promise<void>; texts(fileId: string): Promise<{ length: number; insert(at: number, text: string): void }[]> } };
	inside.notes.markEveryMs = 0;
	const [text] = await inside.notes.texts(basia.engine.fileIdOf(NOTE)!);
	const real = basia.fs.writeText.bind(basia.fs);
	let tries = 0;
	basia.fs.writeText = async (path, written) => {
		if (!path.startsWith(UNSAVED)) return real(path, written);
		tries++;
		throw new Error('no room');
	};
	// (Sync is busy, and hears of it by the refusal first.)
	let go = () => {};
	inside.enqueue(() => new Promise((resolve) => (go = resolve)));
	await may('hidden');
	text.insert(text.length, 'hers\n');
	await until(() => inside.refusing.size > 0);
	go();
	await until(() => tries > 0);
	await basia.engine.idle();
	// (The count of what was sent goes out meanwhile: what else is new here doesn't wait for this note.)
	await Bun.sleep(1000);
	await inside.notes.saved();
	const state = stateOf(basia);
	inside.conn.stop();
	expect(await startsAgain(state)).toEqual([[NOTE, 'one\nhers\n']]);
});

test('typed last in an open note, refused at the next start, and Obsidian ends on the way; closed to her by the start after it: kept aside, once', async () => {
	const state = await endedWith({ typed: 'hers\n' });
	const ended: [string | null, DeviceState][] = [];
	// (The steps that change what is known of her words.)
	for await (const { run, at } of killedAtEveryStep(state, pairingOf(basia))) if (!at || /unsaved|doc:|only-here|edited-notes|tree:/.test(at)) ended.push([at, stateOf(run)]);
	await may('hidden');
	const faults: string[] = [];
	for (const [at, left] of ended) {
		const kept = await startsAgain(left);
		if (JSON.stringify(kept) !== JSON.stringify([[NOTE, 'one\nhers\n']])) faults.push(`${at}: ${JSON.stringify(kept)}`);
	}
	expect(faults).toEqual([]);
});

test('saved by a program while Obsidian was closed, which ends again as it reads that in; closed to her by the start after it: kept aside, once', async () => {
	const state = await endedWith({ saved: 'one\nhers\n' });
	const run = startFrom(state, pairingOf(basia), { kill: { what: 'set edit-mark', nth: 1 } });
	await run.done();
	run.kill();
	await may('hidden');
	// (What everybody had before may be kept beside it, where Obsidian ended before the note's own document was saved again.)
	expect((await startsAgain(stateOf(run))).map(([, text]) => text).filter((text) => text?.includes('hers'))).toEqual(['one\nhers\n']);
});

for (const [what, now] of [['an older copy of it is put back', 'one\n\n'], ['another program writes it anew', 'one\nby a program\n']] as const)
	test(`saved without a connection and read in, and Obsidian ends; ${what}, and it is closed to her by the next start: her words are kept aside too`, async () => {
		const inside = basia.engine as unknown as { conn: { stop(): void }; tree: { get(path: string): { hash: string } }; notes: { saved(): Promise<void> } };
		const { hash } = inside.tree.get(NOTE);
		inside.conn.stop();
		basia.fs.put(NOTE, 'one\nhers\n');
		basia.engine.fileChanged(NOTE);
		await until(() => inside.tree.get(NOTE).hash !== hash);
		await inside.notes.saved();
		const state = stateOf(basia);
		// (Closed to her before she stops: what waits is sent then.)
		await may('hidden');
		await offline(basia);
		state.files.set(NOTE, { bytes: new TextEncoder().encode(now), mtime: Date.now() + 5000 });
		expect((await startsAgain(state)).map(([, text]) => text).sort()).toEqual([now, 'one\nhers\n'].sort());
	});

test('the note is back as everybody has it in her open tab, she types on in it without a connection, and it is closed to her then: both are kept aside', async () => {
	await mayOnlyRead();
	basia.fs.put(NOTE, 'one\nhers\n');
	const turn = waitsItsTurn();
	basia.engine.fileChanged(NOTE);
	await turn.isRefused();
	const note = (await basia.engine.openNote(NOTE))!;
	turn.go();
	await until(() => note.text.toString() === 'one\n');
	await basia.engine.idle();
	const { conn } = basia.engine as unknown as { conn: { start(): void; stop(): void } };
	conn.stop();
	note.text.insert(note.text.length, 'and later\n');
	await may('hidden');
	conn.start();
	await until(() => basia.engine.connected, 20_000);
	await basia.engine.syncNow();
	expect(aside().sort()).toEqual([['Site/n 2.md', 'one\nand later\n'], [NOTE, 'one\nhers\n']]);
});

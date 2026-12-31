import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import type { SocketLike } from '@oxidian/sync-client';
import type { CommitOp } from '@oxidian/protocol';
import { tab } from './gone-meanwhile';
import { online, until, World, type TestDevice } from './harness';

/**
 * A note is deleted that a tab was only just opening, or has just opened. What somebody else wrote in it was read here once the tab shows it, and not
 * before: while it opens, the tab still has the text of the file.
 */
setDefaultTimeout(60_000);
let world: World;
afterEach(() => world?.stop());

const PLAN = 'Work/plan.md';
const [OLD, NEW] = ['first\nsecond\n', 'first\nsecond\nTHIRD\n'];

/** What comes over a device's socket is kept back while `held`. */
function line() {
	const at = { held: false, waits: [] as (() => void)[], opened: false };
	return {
		at,
		letThrough(): void {
			at.held = false;
			for (const give of at.waits.splice(0)) give();
		},
		options: {
			socket: (url: string): SocketLike => {
				const ws = new WebSocket(url) as unknown as SocketLike;
				const own: SocketLike = {
					get binaryType() {
						return ws.binaryType;
					},
					set binaryType(type) {
						ws.binaryType = type;
					},
					get readyState() {
						return ws.readyState;
					},
					send: (data) => ws.send(data),
					close: (code, reason) => ws.close(code, reason),
					onopen: null,
					onmessage: null,
					onclose: null,
					onerror: null
				};
				ws.onopen = (e) => own.onopen?.(e);
				ws.onclose = (e) => own.onclose?.(e);
				ws.onerror = (e) => own.onerror?.(e);
				ws.onmessage = (e) => {
					if (typeof e.data === 'string' && e.data.includes('"t":"opened"')) at.opened = true;
					const give = () => own.onmessage?.(e);
					if (at.held) at.waits.push(give);
					else give();
				};
				return own;
			}
		}
	};
}

async function writes(d: TestDevice, text: string): Promise<void> {
	d.fs.put(PLAN, text);
	d.engine.fileChanged(PLAN);
	await d.engine.syncNow();
	await d.engine.idle();
}

/** Two devices of hers: the other has `OLD` in its file, and hasn't been told of `NEW` yet. */
async function two(options: Parameters<World['join']>[4] = {}) {
	world = new World(undefined, false, { noteLogMs: undefined });
	const laptop = await world.setup('Ada');
	for (const path of [PLAN, 'a.md', 'b.md', 'c.md']) laptop.fs.put(path, 'first\n');
	await online(laptop);
	await world.settle(2);
	const other = await world.join(await laptop.engine.api.invite('device'), 'Ada', 'Ada’s desktop', undefined, options);
	await online(other);
	await world.settle(3);
	const { fileId } = (await laptop.engine.api.snapshot()).files.find((f) => f.path === PLAN)!;
	/** What each delete that goes to the server is answered. */
	const answers: (string | true)[] = [];
	const { api } = other.engine;
	const commit = api.commit.bind(api);
	api.commit = async (ops: CommitOp[], ...more) => {
		const results = await commit(ops, ...more);
		for (const [i, op] of ops.entries()) if (op.op === 'delete') answers.push(results[i].ok || results[i].code);
		return results;
	};
	const { notes } = other.engine as unknown as { notes: { sync(fileId: string): Promise<unknown>; text(fileId: string): Promise<string>; drop(fileId: string): Promise<void> } };
	const tells = async () => {
		await writes(laptop, OLD);
		await other.engine.syncNow();
		await until(() => other.fs.text(PLAN) === OLD);
		await writes(laptop, NEW);
		expect(other.fs.text(PLAN)).toBe(OLD);
	};
	const gone = (path = PLAN) => {
		other.fs.files.delete(path);
		other.engine.fileDeleted(path);
	};
	/** Something else has the engine's turn until the returned one is called: no file is written, and no delete sent. */
	const busy = () => {
		let go = () => {};
		(other.engine as unknown as { enqueue(task: () => Promise<void>): void }).enqueue(() => new Promise<void>((resolve) => (go = resolve)));
		return () => go();
	};
	const through = async () => {
		await other.engine.idle();
		await other.engine.syncNow();
		await world.settle(3);
	};
	return { laptop, other, fileId, answers, notes, tells, gone, busy, through };
}

test('deleted while a tab was opening it, words that came with the opening stay, and it goes once they were here', async () => {
	const { at, letThrough, options } = line();
	const { laptop, other, fileId, answers, notes, tells, gone, busy, through } = await two(options);
	await tells();
	at.held = true;
	at.opened = false;
	const opening = other.engine.openNote(PLAN);
	await until(() => at.opened);
	const go = busy();
	gone();
	// (They are in the note's document before the delete is made up, and the tab has shown nothing of them.)
	letThrough();
	await until(async () => (await notes.text(fileId)) === NEW);
	go();
	(await opening)?.release();
	await through();
	for (const d of [laptop, other]) expect(d.fs.text(PLAN)).toBe(NEW);
	expect(answers).toEqual(['conflict']);
	gone();
	await through();
	for (const d of [laptop, other]) expect(d.fs.text(PLAN)).toBeUndefined();
	expect(answers).toEqual(['conflict', true]);
});

for (const does of ['read in', 'typed in'] as const)
	for (const isKnown of [true, false])
		test(`${does} a tab and deleted, it goes at once, though its file never had ${isKnown ? 'what came before it was opened' : 'anything of it: it was known from a list'}`, async () => {
			const { laptop, other, fileId, answers, notes, tells, gone, busy, through } = await two();
			if (isKnown) await tells();
			else await notes.drop(fileId);
			const go = busy();
			if (isKnown) await notes.sync(fileId);
			const open = await tab(other, PLAN);
			const text = open.note.text.toString();
			expect(text).toBe(isKnown ? NEW : 'first\n');
			if (does === 'typed in') open.type(`${text}typed here\n`);
			gone();
			open.close();
			go();
			await through();
			for (const d of [laptop, other]) expect(d.fs.text(PLAN)).toBeUndefined();
			expect(answers).toEqual([true]);
		});

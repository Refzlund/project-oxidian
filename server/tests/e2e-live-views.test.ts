import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { joinTexts, Y } from '@oxidian/notes';
import { LIVE_OPS_KEY, LiveText, type ArrivedOp, type LiveTextView } from '@oxidian/sync-client';
import { setInput } from '../../plugin/src/features/sheets/edit';
import { readSheetNote, sheetBlock } from '../../plugin/src/features/sheets/format';
import { mergeSheets } from '../../plugin/src/features/sheets/merge';
import type { Spreadsheet } from '../../plugin/src/features/sheets/model';
import { OwnChanges } from '../../plugin/src/features/sheets/own-changes';
import { insertLines } from '../../plugin/src/features/sheets/structure';
import { parseCell } from '../../plugin/src/features/sheets/address';
import { offline, online, until, World, type TestDevice } from './harness';

/**
 * Spreadsheets and drawings are notes shown as something else than text, each record (a cell, a shape) one line.
 * `RecordView` stands in for such a view: a model of `key=value` lines and a structural merge like the real ones
 * (`mergeSheets`, `mergeDrawings`): per record, a record only this side changed keeps this side's version.
 * Bound live, two people's changes reach each other as they happen and neither undoes the other's.
 */
class RecordView implements LiveTextView {
	model = new Map<string, string>();
	base = '';
	unsent = false;
	live: LiveText | null = null;
	/** Texts handed in by the binding, for checking what the view saw. */
	seen: string[] = [];

	static parse(text: string): Map<string, string> {
		const m = new Map<string, string>();
		for (const line of text.split('\n')) {
			const at = line.indexOf('=');
			// The first line for a key wins, as the real formats read it (a repeated cell or id is dropped).
			if (at > 0 && !m.has(line.slice(0, at))) m.set(line.slice(0, at), line.slice(at + 1));
		}
		return m;
	}

	static write(m: Map<string, string>): string {
		return [...m].map(([k, v]) => `${k}=${v}\n`).join('');
	}

	/** @description A local edit, as a cell typed or a shape moved: sent at once. */
	set(key: string, value: string): void {
		this.model.set(key, value);
		this.unsent = true;
		this.live?.changed();
	}

	text(): string {
		return RecordView.write(this.model);
	}

	incoming(text: string): boolean {
		this.seen.push(text);
		const theirs = RecordView.parse(text);
		if (!this.unsent) {
			this.model = theirs;
			this.base = text;
			return false;
		}
		const base = RecordView.parse(this.base);
		const merged = new Map<string, string>();
		for (const key of new Set([...theirs.keys(), ...this.model.keys()])) {
			const ours = this.model.get(key);
			const value = ours === base.get(key) ? theirs.get(key) : ours;
			if (value !== undefined) merged.set(key, value);
		}
		this.model = merged;
		this.base = text;
		return RecordView.write(merged) !== text;
	}

	sent(text: string): void {
		this.base = text;
		this.unsent = false;
	}
}

let world: World;
let laptop: TestDevice;
let basia: TestDevice;

beforeAll(async () => {
	world = new World();
	// The plugin's own gathering, not the tests' 0: the delays measured are the real ones.
	world.liveBatchMs = LIMITS.liveBatchMs;
	laptop = await world.setup('Arthur');
	await online(laptop);
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	await until(() => laptop.engine.connected && basia.engine.connected);
});
afterAll(() => world.stop());

/** Both people's views of one note, bound live. */
async function bothOpen(path: string, text: string) {
	laptop.fs.put(path, text);
	await world.settle();
	const views = [new RecordView(), new RecordView()];
	const [a, b] = await Promise.all([laptop.engine.openNote(path), basia.engine.openNote(path)]);
	views[0].live = new LiveText(a!, views[0]);
	views[1].live = new LiveText(b!, views[1]);
	await until(() => views[0].text() === text && views[1].text() === text);
	return { a: views[0], b: views[1], close: () => views.forEach((v) => v.live!.close()) };
}

describe('views bound live (spreadsheets, drawings)', () => {
	test("one person's change shows in the other's view at once, not after a save or a log cycle", async () => {
		const { a, b, close } = await bothOpen('Sheet.md', 'A1=1\nA2=2\n');
		const started = performance.now();
		a.set('A1', '10');
		await until(() => b.model.get('A1') === '10', 2000);
		const took = performance.now() - started;
		console.log(`a change reached the other view in ${took.toFixed(0)} ms`);
		// Locally the network is free: what's left is the gathering and the server.
		expect(took).toBeLessThan(LIMITS.liveBatchMs + 400);
		close();
	});

	test('two people changing different records at the same moment keep both changes', async () => {
		const { a, b, close } = await bothOpen('Both.md', 'A1=1\nA2=2\nA3=3\n');
		a.set('A1', 'from Arthur');
		b.set('A3', 'from Basia');
		a.set('A4', 'new from Arthur');
		b.set('A5', 'new from Basia');
		await until(() => a.text() === b.text() && a.model.size === 5, 3000);
		expect(a.model.get('A1')).toBe('from Arthur');
		expect(a.model.get('A3')).toBe('from Basia');
		expect(b.model.get('A4')).toBe('new from Arthur');
		expect(b.model.get('A5')).toBe('new from Basia');
		expect(a.model.get('A2')).toBe('2');
		close();
	});

	test('two people changing the same record at the same moment end up with one of the two, whole', async () => {
		const { a, b, close } = await bothOpen('Same.md', 'x=40\ny=1\n');
		a.set('x', '25');
		b.set('x', '70');
		const shared = () => joinTexts(a.live!.note.segments());
		await until(() => a.text() === b.text() && shared() === joinTexts(b.live!.note.segments()) && shared().split('\n').filter((l) => l.startsWith('x=')).length === 2, 3000);
		// Both versions are in the note as whole lines, letters never mixed (`4025`, `2570`)...
		expect(shared().split('\n').filter((l) => l.startsWith('x=')).sort()).toEqual(['x=25', 'x=70']);
		// ...and both people read the same one: the first.
		expect(a.model.get('x')).toBe(shared().split('\n').find((l) => l.startsWith('x='))!.slice(2));
		expect(a.model.get('y')).toBe('1');
		// The next edit writes the note from the model: one line for x again.
		a.set('z', '3');
		await until(() => shared().split('\n').filter((l) => l.startsWith('x=')).length === 1, 3000);
		close();
	});

	test('a quick run of changes from both sides converges, every change kept', async () => {
		const { a, b, close } = await bothOpen('Burst.md', '');
		for (let i = 0; i < 20; i++) {
			a.set(`a${i}`, String(i));
			b.set(`b${i}`, String(i));
			await Bun.sleep(7);
		}
		await until(() => a.text() === b.text() && a.model.size === 40, 5000);
		close();
	});

	test('what was changed before the view was bound goes in, merged with what the document has', async () => {
		laptop.fs.put('Early.md', 'A1=1\nA2=2\n');
		await world.settle();
		const b = new RecordView();
		b.live = new LiveText((await basia.engine.openNote('Early.md'))!, b);
		await until(() => b.text() === 'A1=1\nA2=2\n');
		// Arthur's view had a change made before its binding: it keeps it and sends it.
		const a = new RecordView();
		a.model = RecordView.parse('A1=1\nA2=2\n');
		a.base = 'A1=1\nA2=2\n';
		a.model.set('A2', 'typed early');
		a.unsent = true;
		a.live = new LiveText((await laptop.engine.openNote('Early.md'))!, a);
		await until(() => b.model.get('A2') === 'typed early', 2000);
		a.live.close();
		b.live.close();
	});
});

describe('the level arriving after binding', () => {
	test('a reader who opened a note offline is told it is read-only once the server answers', async () => {
		await laptop.engine.api.setRules([{ id: 'ro', filter: 'file.inFolder("Shared")', who: 'everyone', level: 'read' }]);
		laptop.fs.put('Shared/Plan.md', 'A1=1\n');
		await world.settle();
		expect(basia.fs.text('Shared/Plan.md')).toBe('A1=1\n');
		try {
			await offline(basia);
			const note = (await basia.engine.openNote('Shared/Plan.md'))!;
			// Offline, nothing has said otherwise yet: the note is bound as if it could be edited.
			expect(note.level).toBe('edit');
			const changes: string[] = [];
			note.onLevel?.(() => changes.push(note.level));
			await online(basia);
			await until(() => changes.length > 0, 3000);
			expect(changes).toEqual(['read']);
			note.close();
		} finally {
			if (!basia.online) await online(basia);
			await laptop.engine.api.setRules([]);
		}
	});
});

/**
 * A spreadsheet view as the plugin's binds live, without Obsidian: the real model, merge and own-change keeping
 * (`own-changes.ts`), as `SheetView` uses them (`#takeIn`, `liveOps`, `liveSent`), over a note holding only the
 * sheet's block.
 */
class SheetLiveView implements LiveTextView {
	model: Spreadsheet;
	base: string;
	unsent = false;
	live: LiveText | null = null;
	readonly own = new OwnChanges();
	readonly notices: string[] = [];

	constructor(text: string) {
		this.model = readSheetNote(text).spreadsheet;
		this.base = text;
		this.own.reset(this.model);
	}

	static note(spreadsheet: Spreadsheet): string {
		return `---\noxidian-sheet: true\n---\n${sheetBlock(spreadsheet)}\n`;
	}

	/** @description A change made here, through what the session's `apply` does: kept, then sent at once. */
	apply(change: (s: Spreadsheet) => Spreadsheet): void {
		this.model = change(this.model);
		this.own.changed(this.model);
		this.unsent = true;
		this.live?.changed();
	}

	/** A cell's input, by its address. */
	input(cell: string): string | undefined {
		return this.model.cells.find((c) => c.cell === cell)?.input;
	}

	text(): string {
		return SheetLiveView.note(this.model);
	}

	incoming(text: string, ops?: readonly ArrivedOp[]): boolean {
		const fix = ops ? this.own.arrived(ops, text) : null;
		const theirs = fix?.theirs ?? readSheetNote(text).spreadsheet;
		let next = this.unsent ? mergeSheets(readSheetNote(this.base).spreadsheet, this.model, theirs).spreadsheet : theirs;
		if (fix) {
			const placed = this.own.place(fix, next);
			next = placed.spreadsheet;
			this.notices.push(...placed.notices);
			this.unsent = true;
		}
		this.model = next;
		this.own.seen(next);
		this.base = text;
		return this.unsent && this.text() !== text;
	}

	sent(text: string): void {
		this.base = text;
		this.unsent = false;
		this.own.sent();
	}

	ops() {
		return this.own.take();
	}
}

describe('a spreadsheet’s structural changes beside the text, through the server', () => {
	test('a cell committed while the other person inserts a row above it ends beside its record on both, and the change is kept by the server', async () => {
		const names = Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`A${n}`, `name${n}`]));
		const start = SheetLiveView.note(Object.entries(names).reduce((s, [cell, input]) => setInput(s, 's1', parseCell(cell)!, input), readSheetNote('').spreadsheet));
		laptop.fs.put('Race.md', start);
		await world.settle();
		const [noteA, noteB] = await Promise.all([laptop.engine.openNote('Race.md'), basia.engine.openNote('Race.md')]);
		const a = new SheetLiveView(start);
		const b = new SheetLiveView(start);
		a.live = new LiveText(noteA!, a);
		b.live = new LiveText(noteB!, b);
		const shared = (v: SheetLiveView) => joinTexts(v.live!.note.segments());
		await until(() => shared(a) === start && shared(b) === start);

		// At the same moment: Arthur inserts a row at row 3; Basia types beside name5.
		a.apply((s) => insertLines(s, 's1', 'row', 2, 1));
		b.apply((s) => setInput(s, 's1', { row: 4, col: 1 }, 'for name5'));
		await until(() => shared(a) === shared(b) && a.input('B6') === 'for name5' && b.input('B6') === 'for name5', 5000);
		for (const view of [a, b]) {
			expect(view.input('A6')).toBe('name5');
			expect(view.input('B5')).toBeUndefined();
		}
		expect([...a.notices, ...b.notices]).toEqual([]);

		// The server applied the update the change came in: its document holds the entry, and still does once the note is
		// compacted and read back from storage.
		const notes = world.server.core(world.vault).notes;
		const fileId = noteA!.fileId;
		const stored = () => {
			const doc = new Y.Doc();
			Y.applyUpdate(doc, notes.state(fileId, Y.encodeStateVector(new Y.Doc())).update);
			return (doc.getArray(LIVE_OPS_KEY).toArray() as { op: { kind: string; at: number } }[]).map((entry) => entry.op);
		};
		expect(stored()).toContainEqual(expect.objectContaining({ kind: 'lines', at: 2 }));
		const host = notes as unknown as { compact(id: string, entry: unknown): void; load(id: string): unknown };
		host.compact(fileId, host.load(fileId));
		notes.forget(fileId);
		expect(stored()).toContainEqual(expect.objectContaining({ kind: 'lines', at: 2 }));
		a.live!.close();
		b.live!.close();
	});
});

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { joinTexts, Y } from '@oxidian/notes'
import { LIVE_OPS_KEY, LiveText, type ArrivedOp, type LiveTextView } from '@oxidian/sync-client'
import { online, until, World, type TestDevice } from '../../../../server/tests/harness'
import { parseCell } from './address'
import { setInput } from './edit'
import { readSheetNote, sheetBlock } from './format'
import { mergeSheets } from './merge'
import type { Spreadsheet } from './model'
import { OwnChanges } from './own-changes'
import { insertLines } from './structure'

/*
	A spreadsheet's structural changes carried beside its text (`live-ops`), through the REAL sync server: two
	engines, each bound live as the plugin binds a spreadsheet view. Kept in the plugin, not the server's tests:
	the server never imports the plugin (Sync (architecture) → Dependencies point one way).
*/

let world: World
let laptop: TestDevice
let basia: TestDevice

beforeAll(async () => {
	world = new World()
	laptop = await world.setup('Arthur')
	await online(laptop)
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia')
	await online(basia)
	await until(() => laptop.engine.connected && basia.engine.connected)
})
afterAll(() => world.stop())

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
			this.notices.push(...placed.notices.map((notice) => notice.message));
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

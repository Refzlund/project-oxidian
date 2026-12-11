import { expect, test } from 'bun:test';
import { textOf, Y } from '@oxidian/notes';
import { toBase64, type CommitOp, type Principal, type SubscriptionSpec } from '@oxidian/protocol';
import { newInkNote, parseInkDay, addStrokes } from '@oxidian/drawing/ink-day';
import type { StrokeElement } from '@oxidian/drawing/model';
import { callCore } from '../src/core/rpc';
import { VaultCore, COMMAND_KEEP_MS } from '../src/core/vault';
import { PAGE_BYTES } from '../src/core/subscriptions';
import { bunSql } from '../src/local/bun-sql';

/**
 * The companion app at the size of a real calendar: 2,000 event notes and 200 days of handwriting. Registering
 * its subscriptions must take under 2 seconds, and no answer page may pass 2 MB (the rest follows by cursor).
 */

const DAY = 86_400_000;

/** A vault with one person, and their full device's principal. */
function vault(now: () => number): { core: VaultCore; p: Principal } {
	const core = new VaultCore(bunSql(), { conns: () => [], now, noteLogMs: 0 });
	const joined = callCore(core, 'setup', ['Arthur', 'Laptop', 'AAAA', 'home']) as { ok: true; value: { personId: string; deviceId: string } };
	return { core, p: { vault: 'home', person: joined.value.personId, device: joined.value.deviceId } };
}

const noteOp = (path: string, text: string): CommitOp => {
	const doc = new Y.Doc();
	textOf(doc).insert(0, text);
	const op: CommitOp = { op: 'note', path, update: toBase64(Y.encodeStateAsUpdate(doc)), mtime: 1 };
	doc.destroy();
	return op;
};

/** A day of handwriting: `n` strokes of 60 points each, as the phone writes them. */
function inkText(date: string, n: number, seed: number): string {
	let s = seed;
	const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
	const strokes: StrokeElement[] = Array.from({ length: n }, (_, i) => ({
		id: `s${seed}x${i}`,
		type: 'stroke',
		x: Math.round(rnd() * 900) / 10,
		y: Math.round(rnd() * 2000) / 10,
		w: 20,
		h: 10,
		size: 2,
		points: Array.from({ length: 60 }, (_, k) => [Math.round(k * 33) / 100, Math.round(rnd() * 1000) / 100, Math.round(rnd() * 100) / 100])
	}));
	return newInkNote(date, addStrokes({ ...parseInkDay(''), day: [100, 240] }, strokes));
}

/** Commits notes in batches of 200, as a device would. */
function commitAll(core: VaultCore, p: Principal, ops: CommitOp[]): void {
	for (let i = 0; i < ops.length; i += 200) {
		const results = core.commit(p, ops.slice(i, i + 200));
		expect(results.every((r) => r.ok)).toBe(true);
	}
}

/** Every page of an answer, by following its cursor. */
function allPages(core: VaultCore, p: Principal, first: { items: unknown[]; cursor?: string }, id: string): { items: unknown[]; pages: number; largest: number } {
	let page = first;
	const items = [...page.items];
	let pages = 1;
	let largest = JSON.stringify(first).length;
	while (page.cursor) {
		page = core.subscription(p, id, page.cursor);
		items.push(...page.items);
		pages++;
		largest = Math.max(largest, JSON.stringify(page).length);
	}
	return { items, pages, largest };
}

test('2,000 events and 200 Ink notes: registering takes under 2 s, and every page is under 2 MB', () => {
	let now = Date.UTC(2026, 11, 11, 12);
	const { core, p } = vault(() => now);
	const ops: CommitOp[] = [];
	ops.push(noteOp('Places/Work.md', '---\nLocation: Østergade 11G, 5492 Vissenbjerg\n---\n'));
	for (let i = 0; i < 2000; i++) {
		const day = new Date(now - 380 * DAY + i * 4 * 3600_000).toISOString().slice(0, 16);
		const props = [
			`Start: ${day}`,
			`End: ${day.slice(0, 11)}23:00`,
			'Reminders:\n  - 10 minutes before',
			i % 10 === 0 ? 'Location: "[[Work]]"' : `Location: Street ${i}, 5000 Odense`,
			i % 20 === 0 ? 'Repeat: every week' : null
		].filter(Boolean);
		ops.push(noteOp(`Calendar/Entries/Event ${i}.md`, `---\n${props.join('\n')}\n---\nNotes for event ${i}.\n`));
	}
	for (let i = 0; i < 200; i++) {
		const date = new Date(now - i * DAY).toISOString().slice(0, 10);
		ops.push(noteOp(`Calendar/Ink/${date}.md`, inkText(date, 25, i + 1)));
	}
	commitAll(core, p, ops);
	now += 31_000;
	core.tick();

	const calendar: SubscriptionSpec = {
		id: 'calendar',
		filter: 'file.inFolder("Calendar") && (Start >= today() - "400d" || Repeat)',
		props: ['Start', 'End', 'Title', 'Repeat', 'Repeat Until', 'Repeat Pauses', 'Repeat Changes', 'Reminders', 'Location', 'Calendar', 'Color', 'Time Zone', 'Ink'],
		zone: 'Europe/Copenhagen'
	};
	let t = performance.now();
	const first = core.subscribe(p, calendar);
	const calendarMs = performance.now() - t;
	const cal = allPages(core, p, first, 'calendar');

	const ink: SubscriptionSpec = { id: 'ink', filter: 'file.inFolder("Calendar/Ink") && Ink == true', props: ['Start'], text: true };
	t = performance.now();
	const inkFirst = core.subscribe(p, ink);
	const inkMs = performance.now() - t;
	const inks = allPages(core, p, inkFirst, 'ink');
	const inkSizes = inks.items.map((i) => (i as { text?: string }).text?.length ?? 0);

	console.log(
		[
			'',
			'  companion scale (2,000 events + 200 Ink notes)',
			`  calendar subscription: ${calendarMs.toFixed(0).padStart(5)} ms  first page ${(JSON.stringify(first).length / 1024).toFixed(0)} KB  ${cal.items.length} items in ${cal.pages} page(s)`,
			`  ink subscription:      ${inkMs.toFixed(0).padStart(5)} ms  first page ${(JSON.stringify(inkFirst).length / 1024).toFixed(0)} KB  ${inks.items.length} items in ${inks.pages} page(s), each note ~${(inkSizes[0] / 1024).toFixed(0)} KB`,
			''
		].join('\n')
	);

	// Every event of the last 400 days and every repeating one, and all 200 Ink days (each with its text).
	expect(cal.items.length).toBe(2200);
	expect(new Set(cal.items.map((i) => (i as { fileId: string }).fileId)).size).toBe(2200);
	expect(cal.items.filter((i) => (i as { linkedLocation?: unknown }).linkedLocation).length).toBe(200);
	expect(inks.items.length).toBe(200);
	expect(inkSizes.every((n) => n > 20_000)).toBe(true);
	expect(calendarMs).toBeLessThan(2000);
	expect(inkMs).toBeLessThan(2000);
	expect(Math.max(cal.largest, inks.largest)).toBeLessThan(2 * 1024 * 1024);
	// The Ink answer can't fit one page, so it's paged.
	expect(inks.pages).toBeGreaterThan(1);
	expect(inks.largest).toBeLessThan(PAGE_BYTES + 300 * 1024);
});

test('a cursor from an older version of the answer is refused, so the device starts over', () => {
	let now = Date.UTC(2026, 11, 11, 12);
	const { core, p } = vault(() => now);
	const filler = 'y'.repeat(60 * 1024);
	commitAll(
		core,
		p,
		Array.from({ length: 40 }, (_, i) => noteOp(`Lists/n${i}.md`, `${filler}\n`))
	);
	now += 31_000;
	core.tick();
	const first = core.subscribe(p, { id: 'lists', filter: 'file.inFolder("Lists")', text: true });
	expect(first.cursor).toBeDefined();
	expect(JSON.stringify(first).length).toBeLessThan(1024 * 1024);
	commitAll(core, p, [noteOp('Lists/new.md', 'new\n')]);
	const stale = callCore(core, 'subscription', [p, 'lists', first.cursor]);
	expect(stale).toEqual({ ok: false, code: 'conflict' });
	expect(callCore(core, 'subscription', [p, 'lists', 'nonsense'])).toEqual({ ok: false, code: 'bad-request' });
});

test('command ids are kept 7 days, then forgotten by the tick', () => {
	let now = Date.UTC(2026, 11, 11, 12);
	const { core, p } = vault(() => now);
	const cmd = { t: 'add-note' as const, id: 'once', folder: 'Calendar', name: 'Dentist' };
	const first = core.widgetCommand(p, cmd);
	// Within the week: the same id answers as before (no path-taken: nothing is made again).
	now += COMMAND_KEEP_MS - 1000;
	core.tick();
	expect(core.widgetCommand(p, cmd)).toEqual(first);
	// After it: the id is forgotten, so the command runs again (and meets the note it made).
	now += 2000;
	core.tick();
	expect(callCore(core, 'widgetCommand', [p, cmd])).toEqual({ ok: false, code: 'path-taken' });
});

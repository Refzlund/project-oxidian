import { expect, test } from 'bun:test';
import { ClientMessage, CommitRequest, ERROR_MESSAGES, FindNotesAnswerSchema, InviteRequest, LIMITS, MarkRequest, NoteTextsRequest, parse, ReminderStatusAnswerSchema, ReminderStatusRequest, statusFor, SubscriptionAnswerSchema, SubscriptionSchema, WidgetCommandSchema } from './index';
import { protocolJsonSchema } from '../scripts/json-schema';

const cmd = (value: unknown) => parse(WidgetCommandSchema, value);

test('every widget command takes an optional id of at most 64 characters', () => {
	expect(cmd({ t: 'add-task', id: 'a1', fileId: 'f', text: 'x' })).toMatchObject({ id: 'a1' });
	expect(cmd({ t: 'add-task', fileId: 'f', text: 'x' })).not.toBeNull();
	expect(cmd({ t: 'delete-note', id: 'x'.repeat(65), fileId: 'f' })).toBeNull();
	expect(cmd({ t: 'delete-note', id: '', fileId: 'f' })).toBeNull();
});

test('set-properties: values of each kind, lists item by item, and what the device last saw', () => {
	const ok = cmd({
		t: 'set-properties',
		fileId: 'f',
		set: { Start: '2026-12-11T10:00', Count: 3, Done: true, Gone: null, Reminders: ['10 minutes before'] },
		remove: ['End'],
		add: { 'Repeat Pauses': ['2026-12-25'] },
		drop: { 'Repeat Changes': ['x'] },
		expect: { Start: '2026-12-11T09:00' }
	});
	expect(ok).not.toBeNull();
	expect(cmd({ t: 'set-properties', fileId: 'f', set: { Start: { nested: 1 } } })).toBeNull();
	expect(cmd({ t: 'set-properties', fileId: 'f', add: { Pauses: 'not a list' } })).toBeNull();
});

test('add-note needs a name or a title, and takes list properties', () => {
	expect(cmd({ t: 'add-note', folder: 'Calendar', title: 'Gym', properties: { Reminders: ['a', 'b'] } })).not.toBeNull();
	expect(cmd({ t: 'add-note', folder: 'Calendar', title: '' })).not.toBeNull();
	expect(cmd({ t: 'add-note', folder: 'Calendar', name: 'Gym' })).not.toBeNull();
	expect(cmd({ t: 'add-note', folder: 'Calendar' })).toBeNull();
});

test('ink: a day, strokes with ids, and an optional day height', () => {
	const stroke = { id: 'abcd1234', type: 'stroke', x: 1, y: 2, w: 3, h: 4, points: [[0, 0, 0.5]], size: 2 };
	const parsed = cmd({ t: 'ink', day: '2026-12-11', height: 240, add: [stroke], remove: ['zz'] });
	// Strokes keep every field the drawing format has, not only the ones checked here.
	expect(parsed).toMatchObject({ add: [stroke] });
	expect(cmd({ t: 'ink', day: '11-12-2026' })).toBeNull();
	expect(cmd({ t: 'ink', day: '2026-12-11', add: [{ ...stroke, type: 'rectangle' }] })).toBeNull();
	expect(cmd({ t: 'ink', day: '2026-12-11', height: 0 })).toBeNull();
});

test("a phone's invite with or without the folders older Obsidian sends; find-notes pages; the reminder request", () => {
	expect(parse(InviteRequest, { kind: 'widget' })).toEqual({ kind: 'widget' });
	expect(parse(InviteRequest, { kind: 'widget', folders: ['Lists'] })).toEqual({ kind: 'widget', folders: ['Lists'] });
	const note = { fileId: 'f', path: 'A/b.md', basename: 'b' };
	expect(parse(FindNotesAnswerSchema, { notes: [note], more: true, next: 'c' })).toEqual({ notes: [note], more: true, next: 'c' });
	// An older server's answer: no `next`.
	expect(parse(FindNotesAnswerSchema, { notes: [note], more: true })).toEqual({ notes: [note], more: true });
	expect(parse(ReminderStatusRequest, { on: true, plannedUntil: null })).not.toBeNull();
	expect(parse(ReminderStatusRequest, { on: true, plannedUntil: 1.5 })).toBeNull();
});

test("a phone's report names the calendar views whose reminder rules it rings; what isn't right there is unknown", () => {
	const report = (ruleViews: unknown) => parse(ReminderStatusRequest, { on: true, plannedUntil: 5, ruleViews });
	const views = [{ base: 'People/Family.base', view: 'Birthdays' }];
	expect(report(views)).toEqual({ on: true, plannedUntil: 5, ruleViews: views });
	expect(report([])).toEqual({ on: true, plannedUntil: 5, ruleViews: [] });
	const longest = { base: 'x'.repeat(1024), view: 'x'.repeat(500) };
	expect(report(Array.from({ length: 50 }, () => longest))?.ruleViews).toHaveLength(50);
	// An app before this says nothing; a wrong list is as good as none, and the rest of the report still counts.
	expect(parse(ReminderStatusRequest, { on: true, plannedUntil: 5 })?.ruleViews).toBeUndefined();
	const wrong = [null, 'all', [{ base: 'a.base' }], [{ base: '', view: 'A' }], [{ base: 'a.base', view: '' }], [{ ...longest, base: 'x'.repeat(1025) }], [{ ...longest, view: 'x'.repeat(501) }], Array.from({ length: 51 }, () => longest)];
	for (const list of wrong) {
		const read = report(list);
		expect(read).toMatchObject({ on: true, plannedUntil: 5 });
		expect(read?.ruleViews).toBeUndefined();
	}
	// A server's answer about a phone that said, and about one that didn't.
	const phone = { deviceId: 'p', name: 'Phone', on: true, plannedUntil: 5, at: 1 };
	expect(parse(ReminderStatusAnswerSchema, { phones: [{ ...phone, ruleViews: views }, phone] })?.phones.map((p) => p.ruleViews)).toEqual([views, undefined]);
});

test('a subscription names at most 10 location properties, each 1 to 200 characters', () => {
	const sub = (locationProps: unknown) => parse(SubscriptionSchema, { id: 's', filter: 'true', locationProps });
	expect(sub(['Place', 'Location'])).toMatchObject({ locationProps: ['Place', 'Location'] });
	expect(sub([])).toMatchObject({ locationProps: [] });
	expect(parse(SubscriptionSchema, { id: 's', filter: 'true' })).not.toHaveProperty('locationProps');
	expect(sub(Array.from({ length: 10 }, (_, i) => `P${i}`))).not.toBeNull();
	expect(sub(Array.from({ length: 11 }, (_, i) => `P${i}`))).toBeNull();
	expect(sub(['Place', ''])).toBeNull();
	expect(sub(['x'.repeat(200)])).not.toBeNull();
	expect(sub(['x'.repeat(201)])).toBeNull();
	expect(sub('Place')).toBeNull();
});

test('a subscription may be lenient; an old one without the key, and its answer without skipped, still parse', () => {
	const view = { id: 'v-1', filter: { and: ['file.ext == "md"', 'formula.age > 3'] }, lenient: true };
	expect(parse(SubscriptionSchema, view)).toMatchObject({ lenient: true });
	expect(parse(SubscriptionSchema, { ...view, lenient: 'yes' })).toBeNull();
	expect(parse(SubscriptionSchema, { id: 's', filter: 'true' })).not.toHaveProperty('lenient');
	const answer = { id: 's', version: 1, items: [] };
	expect(parse(SubscriptionAnswerSchema, answer)).toEqual(answer);
	expect(parse(SubscriptionAnswerSchema, { ...answer, skipped: ['formula.age > 3'] })).toMatchObject({ skipped: ['formula.age > 3'] });
	expect(parse(SubscriptionAnswerSchema, { ...answer, skipped: [3] })).toBeNull();
});

test('a lenient subscription may name its base by path; an old one without the key still parses', () => {
	const view = { id: 'v-1', filter: 'formula.age > 3', lenient: true, base: 'Info/People/Family.base' };
	expect(parse(SubscriptionSchema, view)).toMatchObject({ base: 'Info/People/Family.base' });
	expect(parse(SubscriptionSchema, { id: 's', filter: 'true', lenient: true })).not.toHaveProperty('base');
	expect(parse(SubscriptionSchema, { ...view, base: 'Info/People/Family.BASE' })).toMatchObject({ base: 'Info/People/Family.BASE' });
	for (const bad of ['', '/Family.base', 'a/../Family.base', 3, 'x'.repeat(1025), 'Info/People/Family.md', 'Family.base.md']) expect(parse(SubscriptionSchema, { ...view, base: bad })).toBeNull();
});

test('a subscription may ask for its notes\' text fingerprints; an old one without the key still parses', () => {
	const sub = { id: 'h-1', filter: 'true', props: ['Title'] };
	expect(parse(SubscriptionSchema, { ...sub, textHash: true })).toMatchObject({ textHash: true });
	expect(parse(SubscriptionSchema, sub)).not.toHaveProperty('textHash');
	expect(parse(SubscriptionSchema, { ...sub, textHash: 'yes' })).toBeNull();
});

test("'changed' is a refusal of its own, answered 409", () => {
	expect(ERROR_MESSAGES.changed).toBeTruthy();
	expect(statusFor('changed')).toBe(409);
});

test('schema.json is up to date with the schemas', async () => {
	const written = await Bun.file(new URL('../schema.json', import.meta.url)).text();
	expect(written).toBe(protocolJsonSchema());
	const defs = JSON.parse(written).$defs;
	expect(Object.keys(defs)).toContain('WidgetCommand');
	expect(defs.WidgetCommand.oneOf.map((o: { properties: { t: { const: string } } }) => o.properties.t.const)).toEqual([
		'toggle-task',
		'add-task',
		'add-note',
		'set-properties',
		'delete-note',
		'ink'
	]);
});

test('notes/texts: a note small enough to send always fits an empty answer, and an answer stays far under the 32 MiB RPC limit', () => {
	// The route has no "first note always goes in" exception: it relies on this.
	expect(LIMITS.noteTextsNoteMax).toBeLessThanOrEqual(LIMITS.noteTextsBytes);
	// An answer carries at most the budget of text, as base64 (4 characters per 3 bytes).
	expect((LIMITS.noteTextsBytes * 4) / 3).toBeLessThan(16 * 1024 * 1024);
	expect(parse(NoteTextsRequest, { ids: Array.from({ length: LIMITS.noteTextsBatch }, () => 'a') })).not.toBeNull();
	expect(parse(NoteTextsRequest, { ids: Array.from({ length: LIMITS.noteTextsBatch + 1 }, () => 'a') })).toBeNull();
});

test("a mark and a commit name the start of sync they're from by a plain word, or not at all; an edit mark says no more than that", () => {
	for (const said of [{}, { run: 'aZ09_-start' }, { run: 'aZ09_-start', caughtUp: true }]) {
		expect(parse(MarkRequest, { n: 1, ...said })).toEqual({ n: 1, ...said });
		expect(parse(ClientMessage, { t: 'mark', n: 1, ...said })).toEqual({ t: 'mark', n: 1, ...said });
	}
	const ops = [{ op: 'delete', fileId: 'a', base: 1 }];
	expect(parse(CommitRequest, { ops, marker: 0, run: 'start' })).toMatchObject({ run: 'start' });
	expect(parse(CommitRequest, { ops })).not.toHaveProperty('run');
	for (const run of ['~start', '', 7, 'x'.repeat(200)]) expect([parse(MarkRequest, { n: 1, run }), parse(CommitRequest, { ops, run })]).toEqual([null, null]);
});

test('notes/states: a note small enough to send always fits an empty answer, or it would be put off for ever', () => {
	expect(LIMITS.noteStatesNoteMax).toBeLessThanOrEqual(LIMITS.noteStatesBytes);
});

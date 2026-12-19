import { expect, test } from 'bun:test';
import { readFacts } from '@oxidian/metadata';
import { applyPatch, type PropertyPatch } from '@oxidian/calendar';
import { editProperties, editsHold, yamlString, type PropertyEdits } from '../src/core/frontmatter-edit';

/** Applies `edits` to a note's text, as the vault does (last change first). */
function edit(text: string, edits: PropertyEdits): string {
	const changes = editProperties(text, edits);
	if (changes === 'unreadable') throw new Error('unreadable');
	let out = text;
	for (const c of changes) out = out.slice(0, c.at) + c.insert + out.slice(c.at + c.remove);
	return out;
}

const props = (text: string) => {
	const r = readFacts('n.md', text);
	if (!r.ok) throw new Error(JSON.stringify(r.error));
	return r.value.properties;
};

/**
 * The property-level oracle: whatever the lines look like, the note must READ as `applyPatch` says, so the
 * server's text edits and the plugin's `processFrontMatter` agree on meaning.
 */
function agrees(text: string, patch: PropertyEdits): string {
	// applyPatch's own types take text and lists; the reading it checks is the same for numbers and true/false.
	const full = { set: {}, remove: [], add: {}, drop: {}, ...patch } as PropertyPatch;
	const out = edit(text, full);
	const expected = structuredClone(props(text));
	applyPatch(expected, full);
	const norm = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v.map(String) : v]));
	expect(norm(props(out))).toEqual(norm(expected));
	return out;
}

const EVENT = `---
# planning
Start: 2026-12-11T10:00 # moved from 9
end: 2026-12-11T11:00
Title: "Lunch w/ Oliver: the sequel"
Repeat: every week on Friday
Repeat Pauses:
  - 2026-12-25
  # christmas
  - 2027-01-01
Reminders: [10 minutes before, "1 hour before"]
Location: "[[Work]]"
tags:
- calendar
---
Body text: stays.
- [ ] a task
`;

test('setting one property changes only its line, keeping its spelling and its comment', () => {
	const out = agrees(EVENT, { set: { start: '2026-12-12T10:00' } });
	expect(out).toBe(EVENT.replace('Start: 2026-12-11T10:00 # moved from 9', 'Start: 2026-12-12T10:00 # moved from 9'));
});

test('a set value YAML could misread is quoted; one that is safe stays plain', () => {
	const out = agrees(EVENT, { set: { Title: 'Gym #2', 'New one': 'a: b', Count: 3, Done: true, Empty: null, Plain: 'Østergade 5' } });
	expect(out).toContain('Title: "Gym #2"\n');
	expect(out).toContain('New one: "a: b"\nCount: 3\nDone: true\nEmpty:\nPlain: Østergade 5\n---\n');
	expect(yamlString('#4f6bed')).toBe('"#4f6bed"');
	expect(yamlString('a #b')).toBe('"a #b"');
	expect(yamlString('[[Work]]')).toBe('"[[Work]]"');
	expect(yamlString('true')).toBe('"true"');
	expect(yamlString('10')).toBe('"10"');
	expect(yamlString('2026-12-11')).toBe('2026-12-11');
	expect(yamlString('line\nbreak "q"')).toBe('"line\\nbreak \\"q\\""');
});

test('removing a property takes all its lines and nothing else', () => {
	const out = agrees(EVENT, { remove: ['repeat pauses', 'TAGS'] });
	expect(out).toBe(EVENT.replace('Repeat Pauses:\n  - 2026-12-25\n  # christmas\n  - 2027-01-01\n', '').replace('tags:\n- calendar\n', ''));
});

test('adding a list item appends one line in the list own style; a flow list stays a flow list', () => {
	const block = agrees(EVENT, { add: { 'Repeat Pauses': ['2027-02-05'] } });
	expect(block).toBe(EVENT.replace('  - 2027-01-01\n', '  - 2027-01-01\n  - 2027-02-05\n'));
	const flow = agrees(EVENT, { add: { reminders: ['1 day before', '10 minutes before'] } });
	expect(flow).toContain('Reminders: [10 minutes before, "1 hour before", 1 day before]\n');
	// Column-0 dashes are kept for that list.
	expect(agrees(EVENT, { add: { tags: ['work'] } })).toContain('tags:\n- calendar\n- work\n---');
});

test('two devices adding different pauses, one after the other, both keep theirs', () => {
	const first = edit(EVENT, { add: { 'Repeat Pauses': ['2027-03-05'] } });
	const both = edit(first, { add: { 'Repeat Pauses': ['2027-03-12'] } });
	expect(props(both)['Repeat Pauses']).toEqual(['2026-12-25', '2027-01-01', '2027-03-05', '2027-03-12']);
	// The second edit is a pure insertion: it never touches the first device's line.
	const c = editProperties(first, { add: { 'Repeat Pauses': ['2027-03-12'] } }) as { remove: number }[];
	expect(c.every((x) => x.remove === 0)).toBe(true);
});

test('dropping an item matches its value however it is quoted; the comment between items stays', () => {
	const out = agrees(EVENT, { drop: { 'Repeat Pauses': ['2027-01-01'], reminders: ['1 hour before'] } });
	expect(out).toContain('Repeat Pauses:\n  - 2026-12-25\n  # christmas\nReminders: [10 minutes before]\n');
	// The last item gone: the property goes, as applyPatch does.
	expect(agrees(EVENT, { drop: { tags: ['calendar'] } })).not.toContain('tags');
});

test('dropping the only item and adding another keeps the property where it was', () => {
	const note = '---\nStart: 2026-01-02\nRepeat Changes:\n  - 2026-01-09 to 2026-01-10\nTitle: x\n---\n';
	const out = agrees(note, { drop: { 'Repeat Changes': ['2026-01-09 to 2026-01-10'] }, add: { 'Repeat Changes': ['2026-01-09 at 10:00-11:00'] } });
	expect(out).toBe('---\nStart: 2026-01-02\nRepeat Changes:\n  - 2026-01-09 at 10:00-11:00\nTitle: x\n---\n');
});

test('setting a list keeps the list style it had; a scalar that gets an item becomes a list', () => {
	expect(agrees(EVENT, { set: { Reminders: ['None'] } })).toContain('Reminders: [None]\n');
	expect(agrees(EVENT, { set: { 'repeat pauses': ['2028-01-01'] } })).toContain('Repeat Pauses:\n  - 2028-01-01\nReminders');
	expect(agrees(EVENT, { add: { Repeat: ['x'] } })).toContain('Repeat:\n  - every week on Friday\n  - x\n');
	expect(agrees(EVENT, { set: { Location: '[[Home]]' } })).toContain('Location: "[[Home]]"\n');
});

test('CRLF notes stay CRLF; a note without frontmatter gets one; an unclosed one is refused', () => {
	const crlf = EVENT.replace(/\n/g, '\r\n');
	const out = agrees(crlf, { set: { Start: '2026-12-13' }, add: { 'Repeat Pauses': ['2027-04-02'], New: ['a'] } });
	expect(out).toContain('Start: 2026-12-13 # moved from 9\r\n');
	expect(out).toContain('  - 2027-01-01\r\n  - 2027-04-02\r\n');
	expect(out).toContain('New:\r\n  - a\r\n---\r\n');
	expect(out.replace(/\r\n/g, '')).not.toContain('\n');
	expect(edit('Just text\n', { set: { Start: '2026-12-11' } })).toBe('---\nStart: 2026-12-11\n---\nJust text\n');
	expect(edit('Just text\n', { remove: ['Start'] })).toBe('Just text\n');
	expect(editProperties('---\nStart: x\nno end\n', { set: { Start: 'y' } })).toBe('unreadable');
});

test('block text and quoted keys are found; a set of the same value changes nothing', () => {
	const note = '---\n"Start Date": 2026-01-01\nNotes: |\n  line one\n  line two\nAfter: 1\n---\n';
	expect(agrees(note, { set: { 'start date': '2026-02-02' } })).toBe('---\n"Start Date": 2026-02-02\nNotes: |\n  line one\n  line two\nAfter: 1\n---\n');
	expect(agrees(note, { remove: ['Notes'] })).toBe('---\n"Start Date": 2026-01-01\nAfter: 1\n---\n');
	expect(editProperties(note, { set: { After: 1 } })).toEqual([]);
});

test('lines a person wrote around the edit keep every character', () => {
	const notes = [
		EVENT,
		'---\naliases: [Office, "HQ, main"]\nLocation: Østergade 11G, 5492 Vissenbjerg # home\nLocation Coordinates: 55.1, 10.1 #abcd1234\n---\n',
		'---\ntype: Task\nstatus: Backlog\nblocked by:\n  - "[[Subscribe to notes by filter]]"\n  - "[[Calendar engine with repeating events]]"\nstart time:\ndone time:\n---\n# x\n'
	];
	for (const note of notes) {
		// Every line of the original but the one set is still there, in order.
		const before = note.split('\n').filter((l) => !/^status:/.test(l));
		const out = agrees(note, { set: { status: 'Done' }, add: { 'blocked by': ['[[New]]'] } });
		let j = 0;
		for (const line of out.split('\n')) if (j < before.length && line === before[j]) j++;
		expect(before.slice(j)).toEqual([]);
		expect(out).toContain('status: Done\n');
	}
});

test('a text YAML 1.2 reads as a number is quoted: octal, hexadecimal, infinity, NaN', () => {
	for (const s of ['0o17', '0x1F', '.inf', '-.Inf', '+.INF', '.nan', '.NaN']) {
		expect(yamlString(s)).toBe(`"${s}"`);
		expect(props(`---\nk: ${yamlString(s)}\n---\n`).k).toBe(s);
	}
	expect(agrees(EVENT, { set: { Code: '0x1F' } })).toContain('Code: "0x1F"\n');
});

test('every result is read back: an edit that would break the YAML or change what it does not name is refused', () => {
	const nested = '---\nStart: 2026-12-05\nPlace:\n  city: Aarhus\nTitle: a long\n  title\nTags: [x]\n---\nBody\n';
	// Beside YAML the line editor doesn't model, an edit that reads right goes through.
	expect(agrees(nested, { set: { Start: '2026-12-06' }, add: { Tags: ['y'] } })).toBe(nested.replace('2026-12-05', '2026-12-06').replace('[x]', '[x, y]'));
	// On it: orphaned lines (invalid YAML), or a value continued on the next line that the set would join.
	expect(editProperties(nested, { remove: ['Place'] })).toBe('unreadable');
	expect(editProperties(nested, { set: { Place: 'Odense' } })).toBe('unreadable');
	expect(editProperties(nested, { set: { Title: 'short' } })).toBe('unreadable');
	expect(editProperties(nested, { add: { Place: ['x'] } })).toBe('unreadable');
	// A frontmatter that isn't YAML, or isn't a mapping, is never edited.
	expect(editProperties('---\na: 1\na: 2\n---\n', { set: { b: 'x' } })).toBe('unreadable');
	expect(editProperties('---\njust text\n---\n', { set: { b: 'x' } })).toBe('unreadable');
	// A property in YAML the line editor doesn't read (an explicit key) can't be removed by it: refused, not ignored.
	expect(editProperties('---\n? Start\n: 1\nEnd: 2\n---\n', { remove: ['Start'] })).toBe('unreadable');
	expect(agrees('---\n? Start\n: 1\nEnd: 2\n---\n', { remove: ['End'] })).toBe('---\n? Start\n: 1\n---\n');
});

test('the frontmatter is where Obsidian finds it', () => {
	// `...` doesn't close it: the editor works up to the next line starting `---`. A property added there would
	// follow the YAML's end `...`, a second YAML document, which Obsidian refuses: so the edit is.
	expect(agrees('---\nStart: x\n...\n---\nBody\n', { set: { Start: 'y' } })).toBe('---\nStart: y\n...\n---\nBody\n');
	expect(editProperties('---\nStart: x\n...\n---\nBody\n', { set: { End: 'y' } })).toBe('unreadable');
	// `--- ` with a space opens none: a new frontmatter goes before it.
	expect(edit('--- \nStart: x\n---\n', { set: { Start: 'y' } })).toBe('---\nStart: y\n---\n--- \nStart: x\n---\n');
	// A line breaking on a lone `\r` isn't edited.
	expect(editProperties('---\rStart: x\r---\r', { set: { Start: 'y' } })).toBe('unreadable');
});

test('editsHold: a change to a property the command does not name is refused, though the YAML stays valid', () => {
	const text = '---\nA: 1\nB: 2\n---\n';
	// As if the editor, setting A, had also rewritten B's line (last change first).
	const setA = { at: text.indexOf('A: 1') + 3, remove: 1, insert: '5' };
	const alsoB = { at: text.indexOf('B: 2') + 3, remove: 1, insert: '3' };
	expect(editsHold(text, [alsoB, setA], { set: { A: 5 } })).toBe(false);
	expect(editsHold(text, [setA], { set: { A: 5 } })).toBe(true);
	expect(editsHold(text, [alsoB, setA], { set: { A: 5, B: 3 } })).toBe(true);
});

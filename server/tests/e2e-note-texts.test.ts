import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { applyChange } from '@oxidian/notes';
import { fromBase64, LIMITS, type NoteTextsAnswer } from '@oxidian/protocol';
import { Api, claimInvite, generateKeys, keysFrom } from '@oxidian/sync-client';
import { offline, online, until, World, type TestDevice } from './harness';

/*
	The setup program downloads a vault's notes before Obsidian opens through `POST notes/texts`, and hands the
	engine a list of what it wrote; the engine later trusts those files only if they are byte for byte what it
	would have written itself. So every note shape here is written by a real engine on a device that joins (Basia),
	and the route's bytes must equal that device's disk bytes exactly.

	→ GOTCHA: both devices read notes as Obsidian's `adapter.read` does, keeping a leading BOM. `MemoryFs.readText`
	  decodes with a plain TextDecoder, which strips it, so a BOM-led note would otherwise never reach the server
	  with its BOM (Arthur's device) and would read back as an edit on the joining device.
*/

let world: World;
let arthur: TestDevice;
let phone: TestDevice;
let basia: TestDevice;
/** A widget key of Arthur's (its folder: Lists), which may never read whole notes. */
let widget: Api;
const core = () => world.server.core(world.vault);
const idOf = (d: TestDevice, path: string) => (d.store.data.get(`tree:${path}`) as { fileId: string }).fileId;
const serverText = (fileId: string) => core().segments.text(fileId);

/** Reads text as Obsidian's `adapter.read` does: UTF-8 with a leading BOM kept. */
function keepBom(d: TestDevice): void {
	const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
	d.fs.readText = async (path: string) => {
		const file = d.fs.files.get(path);
		if (!file) throw new Error(`no such file: ${path}`);
		return decoder.decode(file.bytes);
	};
}

/** A signed-in `POST notes/texts` as Basia's device, returning the raw response. */
async function noteTexts(ids: unknown, token?: string | null): Promise<Response> {
	const bearer = token === undefined ? await (basia.engine.api as unknown as { session(): Promise<string> }).session() : token;
	return fetch(`${world.server.url}/api/vaults/${world.vault}/notes/texts`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
		body: JSON.stringify({ ids })
	});
}
const answerFor = async (ids: string[]) => (await (await noteTexts(ids)).json()) as NoteTextsAnswer;

const line = (i: number) => `${String(i).padStart(6, '0')} ${'lorem ipsum dolor sit amet '.repeat(3)}\n`;
/** A note a widget command writes a lone surrogate into (inside the widget key's folder). */
const SURROGATE = 'Lists/Surrogate.md';
const lines = (from: number, n: number) => Array.from({ length: n }, (_, i) => line(from + i)).join('');

/** Notes put on Arthur's disk as they are, by path. */
const SHAPES: Record<string, string> = {
	'Empty.md': '',
	'Newline.md': '\n',
	'A.md': 'a',
	'A newline.md': 'a\n',
	'Crlf.md': 'one\r\ntwo\r\n',
	'Lone cr.md': 'one\rtwo\r',
	'Mixed.md': 'a\r\nb\nc\rd\n\r\n',
	'Bom.md': '\uFEFF# Title\r\nbody\n',
	'Frontmatter.md': '---\ntitle: Kumquat\ntags: [a, b]\n---\nbody\n',
	'Tabs.md': '\tindented  \ntrailing \t\n  \n',
	'Emoji.md': '\u{1F600} astral \u{1D11E} and a family \u{1F468}\u200D\u{1F469}\u200D\u{1F467}\n',
	'Combining.md': 'e\u0301 n\u0303 \u00C5 vs A\u030A\n',
	'Nul.md': 'a\u0000b\n'
};
/** Every note compared, with the property that makes its case what it says it is (checked on the server's text). */
const PREMISES: Record<string, (text: string) => boolean> = {
	...Object.fromEntries(Object.entries(SHAPES).map(([path, text]) => [path, (t: string) => t === text])),
	[SURROGATE]: (t) => t.includes('half a pair \uFFFD here') && !/[\uD800-\uDFFF]/.test(t),
	'Big.md': (t) => t.length > 1_200_000,
	'Merged.md': (t) => t.includes('ARTHUR') && t.includes('PHONE'),
	'Restored.md': (t) => t === 'first\n'
};

beforeAll(async () => {
	world = new World();
	arthur = await world.setup('Arthur');
	keepBom(arthur);
	await online(arthur);
	phone = await world.join(await arthur.engine.api.invite('device'), 'Arthur', "Arthur's phone");
	keepBom(phone);
	await online(phone);
	for (const [path, text] of Object.entries(SHAPES)) arthur.fs.put(path, text);
	arthur.fs.put(SURROGATE, '# Tasks\n- [ ] milk\n');
	arthur.fs.put('Big.md', lines(0, 13_000));
	arthur.fs.put('Merged.md', 'line one\nline two\nline three\n');
	arthur.fs.put('Restored.md', 'first\n');
	await world.settle();

	// A lone surrogate sent as JSON text (a widget command) never reaches a server note as one: the server edits a
	// scratch copy and applies the change as a Yjs update, whose UTF-8 encoding turns it into U+FFFD, as it does for
	// an editor's insert. So the route's base64 guards a case no note reaches today; the bytes must agree anyway.
	const widgetKeys = keysFrom(await generateKeys());
	const widgetInfo = await claimInvite(fetch, world.server.url, world.vault, { code: await arthur.engine.api.invite('widget', false, ['Lists']), deviceName: 'Widgets' }, widgetKeys);
	widget = new Api(fetch, widgetInfo, widgetKeys, Date.now);
	await widget.widgetCommand({ t: 'add-task', fileId: idOf(arthur, SURROGATE), text: 'half a pair \uD800 here' });
	await world.settle();

	// Grown past three quarters of the hard cap in one edit, with the device's own split refused: the server splits.
	const bigId = idOf(arthur, 'Big.md');
	const segmentsBefore = core().segments.layout(bigId).keys.length;
	const notes = (arthur.engine as unknown as { notes: { api: { proposeLayout: (...x: unknown[]) => Promise<unknown> }; isLive(id: string): boolean } }).notes;
	const propose = notes.api.proposeLayout;
	notes.api.proposeLayout = async () => {
		throw new Error('the device does not split in this test');
	};
	const big = (await arthur.engine.openNote('Big.md'))!;
	await until(() => notes.isLive(bigId));
	applyChange(big.segments(), big.segments()[0].length, big.segments()[0].length, lines(100_000, 6000), 'editor');
	await until(() => core().segments.layout(bigId).keys.length > segmentsBefore, 10_000);
	notes.api.proposeLayout = propose;
	big.close();

	// Edited on two devices while both were offline, then merged.
	await offline(arthur);
	await offline(phone);
	arthur.fs.put('Merged.md', 'line one ARTHUR\nline two\nline three\n');
	phone.fs.put('Merged.md', 'line one\nline two\nline three PHONE\n');
	await online(arthur);
	await world.settle();
	await online(phone);
	await world.settle();

	// Restored from its history.
	world.server.advance(11 * 60_000);
	arthur.fs.put('Restored.md', 'second\n');
	await world.settle();
	const restoredId = idOf(arthur, 'Restored.md');
	const kept = (await arthur.engine.api.noteVersions(restoredId)).versions.at(-1)!;
	await arthur.engine.api.restoreNote(restoredId, kept.n);
	await world.settle();

	// Access cases: hidden from Basia, deleted, a file kept whole.
	arthur.fs.put('Secret.md', '---\nPrivate: true\n---\ntamarillo\n');
	arthur.fs.put('Pic.png', 'PNG bytes');
	arthur.fs.put('Gone.md', 'about to go\n');
	await world.settle();

	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	keepBom(basia);
	await online(basia);
	await world.settle();
}, 60_000);

afterAll(() => world.stop());

describe('the bytes are what a joining engine writes', () => {
	test('every note shape: the server holds the shape it names', () => {
		for (const [path, holds] of Object.entries(PREMISES)) expect([path, holds(serverText(idOf(arthur, path)))]).toEqual([path, true]);
		// The big note is in segments, one of them made by the server's own split.
		expect(core().segments.layout(idOf(arthur, 'Big.md')).keys.length).toBeGreaterThanOrEqual(3);
	});

	test("every note shape: the route's bytes equal Basia's disk bytes exactly", async () => {
		const paths = Object.keys(PREMISES);
		const ids = paths.map((p) => idOf(basia, p));
		const answer = await answerFor(ids);
		expect(answer.missing).toEqual([]);
		expect(answer.large).toEqual([]);
		expect(answer.later).toEqual([]);
		expect(answer.notes.map((n) => n.fileId)).toEqual(ids);
		const snapshot = await basia.engine.api.snapshot();
		for (const [i, path] of paths.entries()) {
			const note = answer.notes[i];
			const disk = basia.fs.files.get(path)!.bytes;
			expect([path, Buffer.from(fromBase64(note.utf8)).equals(Buffer.from(disk))]).toEqual([path, true]);
			expect(note.version).toBe(snapshot.files.find((f) => f.fileId === note.fileId)!.version);
		}
	});

	test("Node's UTF-8 (Obsidian's writeFile) encodes each server text as the route does", async () => {
		const ids = Object.keys(PREMISES).map((p) => idOf(basia, p));
		for (const note of (await answerFor(ids)).notes) {
			expect(Buffer.from(serverText(note.fileId), 'utf8').equals(Buffer.from(fromBase64(note.utf8)))).toBe(true);
		}
		// And for a lone surrogate, which no note above can hold: both write EF BF BD.
		expect([...Buffer.from('a\uD800b', 'utf8')]).toEqual([...new TextEncoder().encode('a\uD800b')]);
		expect([...new TextEncoder().encode('\uD800')]).toEqual([0xef, 0xbf, 0xbd]);
	});
});

describe('access, batching and refusals', () => {
	test("a note hidden from the caller, a deleted note, a file kept whole and an unknown id are missing", async () => {
		const gone = idOf(arthur, 'Gone.md');
		await arthur.fs.remove('Gone.md', false);
		await world.settle();
		const secret = idOf(arthur, 'Secret.md');
		const pic = idOf(basia, 'Pic.png');
		const shown = idOf(basia, 'A.md');
		const answer = await answerFor([secret, gone, pic, 'no-such-id', shown]);
		expect(answer.missing).toEqual([secret, gone, pic, 'no-such-id']);
		expect(answer.notes.map((n) => n.fileId)).toEqual([shown]);
		expect(JSON.stringify(answer)).not.toContain(Buffer.from('tamarillo').toString('base64').slice(0, 8));
	});

	test('a note over the cap is listed as large and never sent; an answer stops at the byte budget and lists the rest as later', async () => {
		// Exactly the cap: lines of 1,024 bytes. Two of them are exactly the budget.
		const atCap = (letter: string) => `${letter.repeat(1023)}\n`.repeat(LIMITS.noteTextsNoteMax / 1024);
		arthur.fs.put('Cap A.md', atCap('a'));
		arthur.fs.put('Cap B.md', atCap('b'));
		// One byte over, so long it is never loaded whole; and over in bytes only (three-byte characters, fewer of them).
		arthur.fs.put('Over.md', atCap('c') + 'c');
		arthur.fs.put('Euro.md', ('€'.repeat(99) + '\n').repeat(7_100));
		await world.settle();
		const [capA, capB, over, euro, small] = ['Cap A.md', 'Cap B.md', 'Over.md', 'Euro.md', 'A.md'].map((path) => idOf(basia, path));
		const bytesOf = (id: string) => new TextEncoder().encode(serverText(id)).length;
		expect([bytesOf(capA), bytesOf(capB), bytesOf(over)]).toEqual([LIMITS.noteTextsNoteMax, LIMITS.noteTextsNoteMax, LIMITS.noteTextsNoteMax + 1]);
		expect(bytesOf(capA) + bytesOf(capB)).toBe(LIMITS.noteTextsBytes);
		expect(serverText(euro).length).toBeLessThan(LIMITS.noteTextsNoteMax);
		expect(bytesOf(euro)).toBeGreaterThan(LIMITS.noteTextsNoteMax);

		const full = await answerFor([capA, capB, small]);
		expect([full.notes.map((n) => n.fileId), full.large, full.later]).toEqual([[capA, capB], [], [small]]);
		expect(Buffer.from(fromBase64(full.notes[0].utf8)).equals(Buffer.from(basia.fs.files.get('Cap A.md')!.bytes))).toBe(true);

		const overBudget = await answerFor([small, capA, capB]);
		expect([overBudget.notes.map((n) => n.fileId), overBudget.later]).toEqual([[small, capA], [capB]]);

		const large = await answerFor([over, euro, small]);
		expect([large.notes.map((n) => n.fileId), large.large, large.later, large.missing]).toEqual([[small], [over, euro], [], []]);
	});

	test('a note stored in segments is known as large after reading only as many of them as it takes', async () => {
		// Three times the cap, so the cap is passed long before the last segment.
		arthur.fs.put('Huge.md', `${'h'.repeat(1023)}\n`.repeat((3 * LIMITS.noteTextsNoteMax) / 1024));
		await world.settle();
		const hugeId = idOf(basia, 'Huge.md');
		const notes = core().segments['notes'] as unknown as { text(key: string): string };
		const keys = core().segments.layout(hugeId).keys;
		const lengths = keys.map((key) => notes.text(key).length);
		const whole = serverText(hugeId);
		expect(keys.length).toBeGreaterThan(3);

		const read = notes.text.bind(notes);
		let reads = 0;
		// Counted on the instance; deleting the own property afterwards brings back the class's method.
		notes.text = (key) => {
			reads++;
			return read(key);
		};
		try {
			// Longer than either of the first two segments, shorter than both together: known after exactly two.
			expect(core().segments.textUpTo(hugeId, Math.max(lengths[0], lengths[1]))).toBeNull();
			expect(reads).toBe(2);
			reads = 0;
			expect(core().segments.textUpTo(hugeId, whole.length)).toBe(whole);
			expect(reads).toBe(keys.length);
			// The route itself stops early too.
			reads = 0;
			expect((await answerFor([hugeId])).large).toEqual([hugeId]);
			expect(reads).toBeGreaterThan(0);
			expect(reads).toBeLessThan(keys.length);
		} finally {
			delete (notes as { text?: unknown }).text;
		}
	});

	test('a widget key may not read whole notes', async () => {
		const token = await (widget as unknown as { session(): Promise<string> }).session();
		const res = await noteTexts([idOf(arthur, SURROGATE)], token);
		expect([res.status, ((await res.json()) as { error?: string }).error]).toEqual([403, 'forbidden']);
	});

	test('a repeated id is answered once', async () => {
		const id = idOf(basia, 'A.md');
		expect((await answerFor([id, id])).notes.map((n) => n.fileId)).toEqual([id]);
	});

	test(`more than ${LIMITS.noteTextsBatch} ids, none, or a malformed one is refused; ${LIMITS.noteTextsBatch} is fine`, async () => {
		const id = idOf(basia, 'A.md');
		expect((await noteTexts(Array.from({ length: LIMITS.noteTextsBatch + 1 }, () => id))).status).toBe(400);
		expect((await noteTexts([])).status).toBe(400);
		expect((await noteTexts(['../x'])).status).toBe(400);
		expect((await noteTexts(Array.from({ length: LIMITS.noteTextsBatch }, () => id))).status).toBe(200);
	});

	test('without a session token it is refused', async () => {
		expect((await noteTexts([idOf(basia, 'A.md')], null)).status).toBe(401);
		expect((await noteTexts([idOf(basia, 'A.md')], 'not-a-token')).status).toBe(401);
	});
});

import { afterEach, beforeEach, expect, test } from 'bun:test';
import { textOf, Y } from '@oxidian/notes';
import { fromBase64, toBase64 } from '@oxidian/protocol';
import { offline, online, until, World, type TestDevice } from './harness';

/*
	A note edited in thousands of sessions, closed on this device. What is missing here is asked for with what is here, and
	that has an entry for each session: written out it is longer than an address may be. Cloudflare then answers without
	the header a web page needs to read the answer, which to the device is as if there were no connection.
*/

/** The longest address Cloudflare promises to take, in letters. */
const LONGEST = 16_384;
const SESSIONS = 2500;
const PATH = 'Notes/To do.md';
const EMPTY = toBase64(Y.encodeStateVector(new Y.Doc()));

let world: World;
let arthur: TestDevice;
let basia: TestDevice;
/** The addresses her device asked at. */
let asked: string[];
/** What of the note her device sent the server: each update, base64. */
let sent: string[];

/** The server behind Cloudflare. */
const behindCloudflare = (addresses: string[], updates: string[] = []) =>
	(async (url: string, init?: RequestInit) => {
		addresses.push(url);
		if (init?.method === 'POST' && url.includes('/notes/')) updates.push((JSON.parse(init.body as string) as { update: string }).update);
		if (url.length > LONGEST) throw new TypeError('Failed to fetch');
		return fetch(url, init);
	}) as typeof fetch;

beforeEach(async () => {
	world = new World();
	asked = [];
	sent = [];
	arthur = await world.setup('Arthur', { fetch: behindCloudflare([]) });
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia', { fetch: behindCloudflare(asked, sent) });
	await online(basia);
	await until(() => arthur.engine.connected && basia.engine.connected);
}, 30_000);
afterEach(() => world.stop());

/** The server's whole document of a note, by its id or a segment's key. */
async function onServer(key: string): Promise<Y.Doc> {
	const doc = new Y.Doc();
	Y.applyUpdate(doc, fromBase64((await arthur.engine.api.noteState(key, EMPTY)).update));
	return doc;
}
/** What her device keeps of it. */
function kept(key: string): Y.Doc {
	const doc = new Y.Doc();
	Y.applyUpdate(doc, basia.store.data.get(`doc:${key}`) as Uint8Array);
	return doc;
}
const idOf = () => arthur.engine.fileIdOf(PATH)!;
const clientOf = (session: number) => 1_000_000_000 + session * 1_000_003;

/** Has someone else's device edit the note in session `n`: `edit` gets the whole text. */
async function inSession(n: number, edit: (text: Y.Text, doc: Y.Doc) => void): Promise<void> {
	const doc = await onServer(idOf());
	const before = Y.encodeStateVector(doc);
	doc.clientID = clientOf(n);
	edit(textOf(doc), doc);
	await arthur.engine.api.noteUpdate(idOf(), toBase64(Y.encodeStateAsUpdate(doc, before)));
}

/** The note, edited in all those sessions: a line in each, some of them taken out again. Everyone has it. */
async function edited(start: string): Promise<void> {
	arthur.fs.put(PATH, start);
	await world.settle(2);
	await inSession(0, (text, doc) => {
		for (let i = 0; i < SESSIONS; i++) {
			doc.clientID = clientOf(i);
			text.insert(text.length, `- [ ] ${i}${' again'.repeat(i % 7)}\n`);
			if (i % 5 === 4) text.delete(text.length - 12, 6);
		}
	});
	await world.settle(2);
	// It is what this is about: with every session in it, the address would be too long.
	expect(encodeURIComponent(toBase64(Y.encodeStateVector(kept(idOf())))).length).toBeGreaterThan(LONGEST);
	expect(basia.fs.text(PATH)).toBe(textOf(await onServer(idOf())).toString());
	asked.length = 0;
	sent.length = 0;
}

/** Both have the server's text, her device its whole document, and nothing was too long, told, or left to do. */
async function expectSame(): Promise<string> {
	const whole = await onServer(idOf());
	const hers = kept(idOf());
	const text = textOf(whole).toString();
	expect(basia.fs.text(PATH)).toBe(text);
	expect(arthur.fs.text(PATH)).toBe(text);
	expect(textOf(hers).toString()).toBe(text);
	expect(Y.equalSnapshots(Y.snapshot(hers), Y.snapshot(whole))).toBe(true);
	expectWell();
	return text;
}
function expectWell(): void {
	expect(Math.max(...asked.map((a) => a.length))).toBeLessThanOrEqual(8000);
	expect([...arthur.fs.files.keys(), ...basia.fs.files.keys()].filter((p) => /conflict/.test(p))).toEqual([]);
	expect([...arthur.events, ...basia.events]).toEqual([]);
	expect([basia.engine.progress.state, basia.engine.progress.incomplete.failed]).toEqual(['idle', 0]);
}
/** The vectors her device asked with. */
const vectors = () => asked.flatMap((a) => (a.includes('?sv=') ? [Y.decodeStateVector(fromBase64(decodeURIComponent(a.split('?sv=')[1])))] : []));

test("someone else's change arrives in the closed note, one by a session left out of the address too, and so do other files", async () => {
	await edited('To do\n');
	// The one with the least text writes and takes out more: a device left on since.
	const sessions = Y.decodeStateVector(Y.encodeStateVector(kept(idOf())));
	const least = Array.from({ length: SESSIONS }, (_, n) => n).sort((a, b) => sessions.get(clientOf(a))! - sessions.get(clientOf(b))!)[0];
	await inSession(least, (text) => {
		text.insert(6, 'its new line\n');
		text.delete(text.toString().indexOf('- [ ] 1200'), '- [ ] 1200'.length);
	});
	// And a new one only takes something out.
	await inSession(SESSIONS + 1, (text) => text.delete(text.toString().indexOf('- [ ] 1300'), '- [ ] 1300'.length));
	arthur.fs.put('Notes/Other.md', 'Another note\n');
	await world.settle(3);

	const text = await expectSame();
	expect(text.startsWith('To do\nits new line\n')).toBe(true);
	expect(text).not.toMatch(/\[ \] 1[23]00/);
	expect(basia.fs.text('Notes/Other.md')).toBe('Another note\n');
	const [vector] = vectors();
	expect(vector.has(clientOf(least))).toBe(false);
	expect(vector.size).toBeGreaterThan(500);
}, 60_000);

test('what she wrote in the closed note with no connection is kept and goes up', async () => {
	await edited('To do\n');
	await offline(basia);
	basia.fs.put(PATH, `${basia.fs.text(PATH)}hers, at the end\n`.replace('- [ ] 1500 again again\n', ''));
	await inSession(3, (text) => text.insert(6, 'his, at the top\n'));
	await online(basia);
	await world.settle(3);

	const text = await expectSame();
	expect(text.startsWith('To do\nhis, at the top\n')).toBe(true);
	expect(text.endsWith('hers, at the end\n')).toBe(true);
	expect(text).not.toContain('[ ] 1500');
	expect(vectors().every((v) => v.size < SESSIONS)).toBe(true);
}, 60_000);

test("her own change, and one that isn't there, aren't taken for someone else's: nothing is written, counted or told", async () => {
	await edited('To do\n');
	const text = `${basia.fs.text(PATH)}hers\n`;
	const writes: string[] = [];
	for (const name of ['writeText', 'replaceText', 'write', 'rename', 'remove'] as const) {
		const made = basia.fs[name] as (...args: unknown[]) => unknown;
		Object.assign(basia.fs, { [name]: (...args: unknown[]) => (writes.push(`${name} ${args[0]}`), made.apply(basia.fs, args)) });
	}
	const { files } = basia.engine.progress.downloaded;
	basia.fs.put(PATH, text);
	await world.settle(3);
	// Said to have changed, with nothing new in it.
	const entry = { action: 'note', file: await basia.engine.api.file(idOf()) };
	await (basia.engine as unknown as { apply(entry: unknown): Promise<void> }).apply(entry);
	await world.settle(2);

	expect(await expectSame()).toBe(text);
	expect(vectors().length).toBeGreaterThan(0);
	expect(writes.filter((w) => w.endsWith(PATH))).toEqual([]);
	expect(basia.engine.progress.downloaded.files).toBe(files);
}, 60_000);

test('only something taken out, with no connection: it goes up, and nothing else of the note does', async () => {
	await edited('To do\n');
	await offline(basia);
	basia.fs.put(PATH, basia.fs.text(PATH)!.replace('- [ ] 1500 again again\n', ''));
	await online(basia);
	await world.settle(3);

	expect(await expectSame()).not.toContain('[ ] 1500');
	expect(vectors().some((v) => v.size < SESSIONS)).toBe(true);
	expect(sent.length).toBeGreaterThan(0);
	for (const update of sent) expect(Y.decodeUpdate(fromBase64(update)).structs).toEqual([]);
}, 60_000);

// (The server's answer always has all that was ever taken out. Taken for hers, it would be sent back, and refused, each time.)
test("she may only read the note: others' changes arrive, and her device sends nothing of it", async () => {
	await edited('To do\n');
	await arthur.engine.api.setRules([{ id: 'ro', filter: 'file.inFolder("Notes")', who: [basia.info.personId], level: 'read' }]);
	await world.settle(2);
	expect((await basia.engine.api.file(idOf())).level).toBe('read');
	await inSession(3, (text) => {
		text.insert(6, 'his, at the top\n');
		text.delete(text.toString().indexOf('- [ ] 1200'), '- [ ] 1200'.length);
	});
	await world.settle(3);
	await offline(basia);
	await inSession(4, (text) => text.delete(text.toString().indexOf('- [ ] 1300'), '- [ ] 1300'.length));
	await online(basia);
	await world.settle(3);

	const text = await expectSame();
	expect(text.startsWith('To do\nhis, at the top\n')).toBe(true);
	expect(text).not.toMatch(/\[ \] 1[23]00/);
	expect(vectors().some((v) => v.size < SESSIONS)).toBe(true);
	expect(sent).toEqual([]);
}, 60_000);

test('its segment replaced while she had words in it that never went up: they move onto the new ones', async () => {
	const line = (i: number) => `${String(i).padStart(6, '0')} ${'lorem ipsum dolor sit amet '.repeat(3)}\n`;
	const lines = (from: number, n: number) => Array.from({ length: n }, (_, i) => line(from + i)).join('');
	await edited(lines(0, 3500));
	await offline(basia);
	basia.fs.put(PATH, `${basia.fs.text(PATH)}hers, at the end\n`);
	const { segments } = world.server.core(world.vault);
	arthur.fs.put(PATH, lines(900_000, 2600) + arthur.fs.text(PATH));
	await world.settle(1);
	await until(() => segments.layout(idOf()).layout > 0, 15_000);
	await online(basia);
	await world.settle(3);

	const texts = await Promise.all(segments.layout(idOf()).keys.map(async (key) => textOf(await onServer(key)).toString()));
	expect(texts.length).toBeGreaterThan(1);
	const text = texts.join('');
	expect(text.startsWith(line(900_000))).toBe(true);
	expect(text.endsWith('hers, at the end\n')).toBe(true);
	expect(basia.fs.text(PATH)).toBe(text);
	expect(arthur.fs.text(PATH)).toBe(text);
	expect(asked.filter((a) => a.includes('/retired?sv=')).length).toBeGreaterThan(0);
	expectWell();
}, 60_000);

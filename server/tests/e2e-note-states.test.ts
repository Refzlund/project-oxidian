import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { joinTexts, singleLayout, textOf, Y } from '@oxidian/notes';
import { fromBase64, LIMITS, toBase64, type NoteStates, type NoteStatesAnswer } from '@oxidian/protocol';
import { Api, claimInvite, generateKeys, keysFrom } from '@oxidian/sync-client';
import { fileAt, joinAgent, makeAgent, raw, rawAs, sentTo, type AgentDevice } from './agent-harness';
import { online, World, type TestDevice } from './harness';

/**
 * `POST notes/states`: many notes' layouts and whole Yjs states at once, for a device that has nothing of them. Whatever it says of a
 * note has to be what `GET notes/<id>/layout` and `GET notes/<key>` say to the same caller, and it says nothing of any other.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;
let agent: AgentDevice;
/** Another one, that may only read. */
let reader: AgentDevice;
let phone: Api;
/** Every file as its owner sees it, by path. */
let ids: Record<string, string>;

const NOTHING = toBase64(Y.encodeStateVector(new Y.Doc()));
const FILES = {
	'Site/readme.md': '# Site\n',
	'Site/Empty.md': '',
	'Site/Long.md': `${'long line '.repeat(20)}\n`.repeat(3000),
	'Site/logo.png': 'PNG',
	'Site/plan.md': '---\nPrivate: true\n---\ntamarillo\n',
	'Site/.scratch/draft.md': 'given to the agent\n',
	'Site/.other/hush.md': 'loquat\n',
	'Home/diary.md': 'physalis\n',
	'Shut/pay.md': 'rambutan\n'
};
/** What a caller is never to be sent, by who asks. */
const NEVER: Record<string, string[]> = {
	arthur: [],
	basia: ['tamarillo', 'rambutan'],
	agent: ['tamarillo', 'loquat', 'physalis', 'rambutan'],
	reader: ['tamarillo', 'loquat', 'physalis', 'rambutan']
};
const core = () => world.server.core(world.vault);
const notesIn = (host: ReturnType<typeof core>) => host.notes as unknown as { loaded: Map<string, unknown>; forget(key: string): void };

const states = async (d: TestDevice, asked: unknown, most?: unknown) => (await rawAs(world, d, 'POST', 'notes/states', { ids: asked, most })) as { status: number; body: NoteStatesAnswer };
const bytesOf = ({ notes }: NoteStatesAnswer) => notes.flatMap((n) => n.segments).reduce((n, s) => n + fromBase64(s.update).length + fromBase64(s.sv).length, 0);
const textOfStates = ({ segments }: NoteStates) =>
	joinTexts(
		segments.map(({ update }) => {
			const doc = new Y.Doc();
			Y.applyUpdate(doc, fromBase64(update));
			return textOf(doc);
		})
	);


beforeAll(async () => {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	for (const [path, text] of Object.entries(FILES)) arthur.fs.put(path, text);
	await arthur.engine.syncNow();
	await arthur.engine.api.setPathSetting('folder', 'Shut', 'hidden');
	await world.settle();
	agent = await joinAgent(world, await makeAgent(arthur, 'Claude', [{ path: 'Site', level: 'edit' }], { hidden: ['.scratch'] }), [], { hidden: true });
	reader = await joinAgent(world, await makeAgent(arthur, 'Reader', [{ path: 'Site', level: 'read' }]), []);
	const keys = keysFrom(await generateKeys());
	const info = await claimInvite(fetch, world.server.url, world.vault, { code: await arthur.engine.api.invite('widget'), deviceName: 'Phone' }, keys);
	phone = new Api(fetch, info, keys, Date.now);
	ids = Object.fromEntries((await arthur.engine.api.snapshot()).files.map((f) => [f.path, f.fileId]));
}, 60_000);
afterAll(() => world.stop());

describe('who gets what', () => {
	test('each caller gets of each note exactly what asking for it alone gives them, and nothing of any other', async () => {
		const asked = Object.values(ids);
		expect(Object.keys(ids).sort()).toEqual(Object.keys(FILES).sort());
		const got: Record<string, string[]> = {};
		for (const [who, d] of Object.entries({ arthur, basia, agent, reader })) {
			const alone: NoteStates[] = [];
			const refused: string[] = [];
			for (const id of asked) {
				const layout = await rawAs(world, d, 'GET', `notes/${id}/layout`);
				if (layout.status !== 200) {
					expect([id, layout.status]).toEqual([id, 404]);
					refused.push(id);
					continue;
				}
				const segments = await Promise.all((layout.body.keys as string[]).map(async (key) => ({ key, ...(await rawAs(world, d, 'GET', `notes/${key}?sv=${encodeURIComponent(NOTHING)}`)).body })));
				alone.push({ fileId: id, layout: layout.body.layout, segments });
			}
			const before = sentTo(world, d).length;
			const { status, body } = await states(d, asked);
			expect([who, status, body]).toEqual([who, 200, { notes: alone, missing: refused, large: [], later: [] }]);
			const said = sentTo(world, d).slice(before);
			for (const word of ['tamarillo', 'loquat', 'physalis', 'rambutan']) expect([who, word, said.includes(word)]).toEqual([who, word, !NEVER[who].includes(word)]);
			got[who] = Object.keys(ids).filter((path) => alone.some((n) => n.fileId === ids[path])).sort();
		}
		expect(got).toEqual({
			arthur: Object.keys(FILES).filter((path) => path !== 'Site/logo.png').sort(),
			basia: ['Home/diary.md', 'Site/.other/hush.md', 'Site/.scratch/draft.md', 'Site/Empty.md', 'Site/Long.md', 'Site/readme.md'],
			agent: ['Site/.scratch/draft.md', 'Site/Empty.md', 'Site/Long.md', 'Site/readme.md'],
			reader: ['Site/Empty.md', 'Site/Long.md', 'Site/readme.md']
		});
	});

	test('a phone’s limited key, and a request without a session, get nothing', async () => {
		const token = await (phone as unknown as { session(): Promise<string> }).session();
		const asked = { ids: [ids['Site/readme.md']] };
		expect(await raw(world, `Bearer ${token}`, 'POST', 'notes/states', asked)).toEqual({ status: 403, body: { error: 'forbidden' } });
		expect((await raw(world, null, 'POST', 'notes/states', asked)).status).toBe(401);
	});

	test('a note is missing once it is closed to the caller or deleted, and so are all for a device that was removed', async () => {
		const other = await world.join(await arthur.engine.api.invite('person'), 'Cleo', "Cleo's laptop", 'Cleo');
		const { fileId } = await fileAt(arthur, 'Site/readme.md');
		expect((await states(other, [fileId])).body.notes.map(textOfStates)).toEqual(['# Site\n']);
		await arthur.engine.api.setPathSetting('file', fileId, 'hidden');
		expect((await states(other, [fileId])).body).toEqual({ notes: [], missing: [fileId], large: [], later: [] });
		expect((await states(arthur, [fileId])).body.missing).toEqual([]);

		const { fileId: gone, version } = await fileAt(arthur, 'Home/diary.md');
		expect((await arthur.engine.api.commit([{ op: 'delete', fileId: gone, base: version }])).map((r) => r.ok)).toEqual([true]);
		for (const d of [arthur, other]) expect((await states(d, [gone])).body).toEqual({ notes: [], missing: [gone], large: [], later: [] });

		const token = await (other.engine.api as unknown as { session(): Promise<string> }).session();
		await arthur.engine.api.revokeDevice(other.info.deviceId);
		const refused = await raw(world, `Bearer ${token}`, 'POST', 'notes/states', { ids: [ids['Site/Long.md']] });
		expect([refused.status, refused.body.error]).toEqual([403, 'revoked']);
	});
});

describe('how much one answer has', () => {
	test('a note in several segments comes with its layout and all of them; one of too many bytes is named as large and never sent', async () => {
		const line = (letter: string) => `${letter.repeat(1023)}\n`;
		arthur.fs.put('Big/segments.md', line('s').repeat(700));
		arthur.fs.put('Big/over.md', line('o').repeat(LIMITS.noteStatesNoteMax / 1024));
		await world.settle();
		const [parts, over, small] = [(await fileAt(arthur, 'Big/segments.md')).fileId, (await fileAt(arthur, 'Big/over.md')).fileId, ids['Site/Empty.md']];
		const { keys } = core().segments.layout(parts);
		expect([keys.length > 1, core().segments.text(over).length]).toEqual([true, LIMITS.noteStatesNoteMax]);

		const { body } = await states(arthur, [over, parts, small]);
		expect([body.large, body.missing, body.later]).toEqual([[over], [], []]);
		expect(body.notes.map((n) => [n.fileId, n.layout, n.segments.map((s) => s.key)])).toEqual([
			[parts, core().segments.layout(parts).layout, keys],
			[small, singleLayout(small).layout, singleLayout(small).keys]
		]);
		expect(textOfStates(body.notes[0])).toBe(line('s').repeat(700));
	});

	test('an answer ends before the note that would make it too long; that one and every one after it are for later', async () => {
		const each = 300_000;
		const count = Math.ceil(LIMITS.noteStatesBytes / each) + 1;
		const paths = Array.from({ length: count }, (_, i) => `Many/${i}.md`);
		for (const [i, path] of paths.entries()) arthur.fs.put(path, String(i).repeat(each));
		await world.settle();
		const asked = await Promise.all(paths.map(async (path) => (await fileAt(arthur, path)).fileId));
		const got: string[] = [];
		let answers = 0;
		for (let left = asked; left.length; answers++) {
			const { body } = await states(arthur, left);
			expect(bytesOf(body)).toBeLessThanOrEqual(LIMITS.noteStatesBytes);
			expect(body.notes.length).toBeGreaterThan(0);
			got.push(...body.notes.map((n) => n.fileId));
			expect([...got, ...body.later]).toEqual(asked);
			left = body.later;
		}
		expect(answers).toBe(2);
		// (No caller gets more by asking for it.)
		const { body } = await states(arthur, asked, LIMITS.noteStatesBytes * 10);
		expect([bytesOf(body) <= LIMITS.noteStatesBytes, body.later]).toEqual([true, asked.slice(-body.later.length)]);
	});

	test('one whose stored state can’t be read is named as large, and the others come: its own request tells of the failure', async () => {
		arthur.fs.put('Big/gone.md', 'gone\n');
		await world.settle();
		const [gone, small] = [(await fileAt(arthur, 'Big/gone.md')).fileId, ids['Site/readme.md']];
		const { notes, sql } = core() as unknown as { notes: { forget(key: string): void }; sql: { run(query: string, ...args: unknown[]): void } };
		notes.forget(gone);
		sql.run('DELETE FROM note_parts WHERE file_id = ?', gone);
		const { status, body } = await states(arthur, [gone, small]);
		expect([status, body.notes.map((n) => n.fileId), body.large, body.missing, body.later]).toEqual([200, [small], [gone], [], []]);
	});

	test('a caller may want fewer bytes: a note that alone has more is a large one, and those after it come; what no longer has room is for later', async () => {
		const [small, long, last] = [ids['Site/readme.md'], ids['Site/Long.md'], ids['Site/Empty.md']];
		const one = bytesOf((await states(arthur, [small])).body);
		const answer = async (asked: string[], most: number) => {
			const { body } = await states(arthur, asked, most);
			return [body.notes.map((n) => n.fileId), body.large, body.later];
		};
		expect(await answer([small, long, last], one)).toEqual([[small], [long], [last]]);
		expect(await answer([long, small, last], one)).toEqual([[small], [long], [last]]);
		expect(await answer([small, long, last], one - 1)).toEqual([[last], [small, long], []]);
		expect(await answer([long], one)).toEqual([[], [long], []]);
		expect(await Promise.all([0, -1, 1.5, '9', null].map(async (most) => (await states(arthur, [small], most)).status))).toEqual([400, 400, 400, 400, 400]);
	});

	test('after so many large ones the rest is for later, though the answer has room: each was read for nothing', async () => {
		const paths = Array.from({ length: LIMITS.noteStatesLarge + 1 }, (_, i) => `Large/${i}.md`);
		for (const [i, path] of paths.entries()) arthur.fs.put(path, `${String(i).repeat(1023)}\n`.repeat(LIMITS.noteStatesNoteMax / 1024));
		await world.settle();
		const large = await Promise.all(paths.map(async (path) => (await fileAt(arthur, path)).fileId));
		const [small, last] = [ids['Site/Empty.md'], ids['Site/readme.md']];
		const first = (await states(arthur, [small, ...large, last])).body;
		expect([first.notes.map((n) => n.fileId), first.large, first.later]).toEqual([[small], large.slice(0, -1), [large.at(-1)!, last]]);
		const rest = (await states(arthur, first.later)).body;
		expect([rest.notes.map((n) => n.fileId), rest.large, rest.later]).toEqual([[last], [large.at(-1)!], []]);
	});

	test('a repeated id is answered once and an unknown one named as missing; too many, none, or one that is no id are refused', async () => {
		const id = ids['Site/Empty.md'];
		const { body } = await states(arthur, [id, 'nobody', id, ids['Site/logo.png'], 'nobody']);
		expect([body.notes.map((n) => n.fileId), body.missing]).toEqual([[id], ['nobody', ids['Site/logo.png']]]);
		const many = (n: number) => Array.from({ length: n }, () => id);
		expect(await Promise.all([many(LIMITS.noteStatesBatch), many(LIMITS.noteStatesBatch + 1), [], ['../x'], 'all'].map(async (asked) => (await states(arthur, asked)).status))).toEqual([200, 400, 400, 400, 400]);
	});

	test('the notes read for it aren’t kept in the vault’s memory, but for those that were there', async () => {
		const [open, closed] = [ids['Site/Empty.md'], ids['Site/Long.md']];
		const notes = notesIn(core());
		for (const key of [...notes.loaded.keys()]) notes.forget(key);
		core().segments.text(open);
		expect((await states(arthur, [open, closed])).body.notes).toHaveLength(2);
		expect([...notes.loaded.keys()]).toEqual([open]);
	});
});

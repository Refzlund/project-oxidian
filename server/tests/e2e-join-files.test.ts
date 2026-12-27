import { afterAll, beforeAll, expect, test } from 'bun:test';
import { JOIN_CHOICES_PLUGIN, LIMITS, SETUP_OLDEST, type JoinFilesListing, type JoinNestedFolders } from '@oxidian/protocol';
import { online, randomBytes, World, type TestDevice } from './harness';

/**
 * `GET /join/<vault>/<code>/folders?nested=1&files=1`: the setup program's tree with files, so a mode can be chosen
 * per file. The files are filtered exactly as the folders are (what both the joiner and the code's maker may see),
 * and without `files=1` the answer is what it was. The cap's edge is chunk-bundle.test.ts (`joinFiles`).
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;

const PLUGIN = '.obsidian/plugins/project-oxidian';

/** The listing for a code, as its status and body; `userAgent` is who asks. */
async function listing(code: string, query: string, userAgent = 'a test'): Promise<{ status: number; body: JoinNestedFolders & JoinFilesListing & { error?: string } }> {
	const res = await fetch(`${world.server.url}/join/${world.vault}/${code}/folders${query}`, { headers: { 'user-agent': userAgent } });
	return { status: res.status, body: await res.json() };
}
/** The listed files' paths for a code (`?nested=1&files=1`). */
const paths = async (code: string) => (await listing(code, '?nested=1&files=1')).body.files?.map((f) => f.path);

beforeAll(async () => {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person', true), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);

	arthur.fs.put(`${PLUGIN}/main.js`, 'module.exports = class Oxidian {}\n');
	arthur.fs.put(`${PLUGIN}/manifest.json`, JSON.stringify({ id: 'project-oxidian', version: JOIN_CHOICES_PLUGIN }));
	arthur.fs.put('Notes/a.md', 'shared\n');
	arthur.fs.put('Notes/Deep/b.md', 'deeper\n');
	arthur.fs.put('Pics/free.png', randomBytes(3000, 1));
	arthur.fs.put('Top note.md', 'at the top\n');
	// Hidden from everyone by a rule; a private note; shared but hidden from Basia alone; a hidden folder.
	arthur.fs.put('Secret/plans.md', 'no one else\n');
	arthur.fs.put('Diary/today.md', '---\nPrivate: true\n---\ndear diary\n');
	arthur.fs.put('Work/x.md', 'work\n');
	arthur.fs.put('Notes/.cache/c.md', 'cached\n');
	await arthur.engine.api.setRules([
		{ id: 's', filter: 'file.inFolder("Secret")', who: 'everyone', level: 'hidden' },
		{ id: 'w', filter: 'file.inFolder("Work")', who: [basia.info.personId], level: 'hidden' }
	]);
	// Basia's: a private note, and a folder shared with everyone but Arthur.
	basia.fs.put('Therapy/session.md', '---\nPrivate: true\n---\nnotes\n');
	basia.fs.put('NotForArthur/gift.md', 'a surprise\n');
	await basia.engine.api.setRules([{ id: 'n', filter: 'file.inFolder("NotForArthur")', who: [arthur.info.personId], level: 'hidden' }]);
	await world.settle();
	world.server.advance(LIMITS.holdMs + 1000);
});
afterAll(() => world.stop());

test("a new person's code lists the files both the newcomer and the maker may see, with sizes, beside the folders", async () => {
	const { status, body } = await listing(await arthur.engine.api.invite('person'), '?nested=1&files=1');
	expect(status).toBe(200);
	expect(body.files).toEqual([
		{ path: 'Notes/a.md', size: 0 },
		{ path: 'Notes/Deep/b.md', size: 0 },
		{ path: 'Pics/free.png', size: 3000 },
		{ path: 'Top note.md', size: 0 },
		{ path: 'Work/x.md', size: 0 }
	]);
	expect(body.filesTruncated).toBeUndefined();
	// The same folders as without the files, every file's folder among them.
	const without = await listing(await arthur.engine.api.invite('person'), '?nested=1');
	expect(body.folders).toEqual(without.body.folders);
});

test("the files follow the same filter as the folders: the maker's view and the joiner's, per code", async () => {
	// Basia's folder hidden from Arthur isn't in Arthur's person code; her own person code names it.
	expect(await paths(await arthur.engine.api.invite('person'))).not.toContain('NotForArthur/gift.md');
	expect(await paths(await basia.engine.api.invite('person'))).toContain('NotForArthur/gift.md');
	// A device code for one's own device: what that person sees, private notes and their hidden-from-others included.
	expect(await paths(await arthur.engine.api.invite('device'))).toEqual(['Diary/today.md', 'Notes/a.md', 'Notes/Deep/b.md', 'Pics/free.png', 'Secret/plans.md', 'Top note.md', 'Work/x.md']);
	expect(await paths(await basia.engine.api.invite('device'))).toEqual(['Notes/a.md', 'Notes/Deep/b.md', 'NotForArthur/gift.md', 'Pics/free.png', 'Therapy/session.md', 'Top note.md']);
	// Refused as the folders are: a device code made for someone else's device.
	const forBasia = await arthur.engine.api.invite('device', false, undefined, { personId: basia.info.personId });
	expect(await listing(forBasia, '?nested=1&files=1')).toEqual({ status: 403, body: { error: 'forbidden' } as never });
});

test('without files=1 the answer is unchanged; with it, the top-level answer carries the files too', async () => {
	const code = await arthur.engine.api.invite('person');
	const plain = await fetch(`${world.server.url}/join/${world.vault}/${code}/folders?nested=1`);
	expect(Object.keys(await plain.json())).toEqual(['folders']);
	const top = await listing(code, '?files=1');
	expect(top.body.folders.map((f) => f.name)).toEqual(['Notes', 'Pics', 'Work']);
	expect(top.body.files?.map((f) => f.path)).toEqual(['Notes/a.md', 'Notes/Deep/b.md', 'Pics/free.png', 'Top note.md', 'Work/x.md']);
	expect(Object.keys((await listing(code, '')).body)).toEqual(['folders']);
});

test("a setup program too old to show files gets an older server's answer; every other asker gets the files", async () => {
	const code = await arthur.engine.api.invite('person');
	const plain = await listing(code, '?nested=1');
	for (const old of ['oxidian-setup/0.1.0', 'oxidian-setup/0.2.0']) expect(await listing(code, '?nested=1&files=1', old)).toEqual(plain);
	const all = await listing(code, '?nested=1&files=1');
	expect(all.body.files).toHaveLength(5);
	const others = [`oxidian-setup/${SETUP_OLDEST}`, 'oxidian-setup/1000.0.0', 'oxidian-setup', 'oxidian-setup/new', 'Mozilla/5.0', ''];
	for (const other of others) expect(await listing(code, '?nested=1&files=1', other)).toEqual(all);
});

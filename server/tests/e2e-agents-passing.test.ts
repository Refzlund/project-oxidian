import { afterEach, beforeEach, expect, test } from 'bun:test';
import { LIMITS, type AgentFolder } from '@oxidian/protocol';
import type { Sql } from '../src/core/sql';
import type { VaultCore } from '../src/core/vault';
import { commitAs, fileAt, joinAgent, makeAgent, noteOf, rawAs, renameOp, type AgentDevice } from './agent-harness';
import { online, World, type TestDevice } from './harness';

/**
 * What passes on the way: a person editing their own Private note, or moving it, goes through states that say nothing of
 * being Private. Their agents wait those out as other people do (`Kept.until`, kept-closed.ts), or a line cut to be pasted
 * lower down would have sent them the note.
 */
const SITE: AgentFolder[] = [{ path: 'Site', level: 'edit' }];
const QUIET = LIMITS.loosenQuietMs;
const PRIVATE = '---\nPrivate: true\n---\nsecretwords\n';

let world: World;
let laptop: TestDevice;
/** Never worked on anything here. */
let fresh: AgentDevice;
/** Changed every file while it was open: it goes on seeing one that can't be read. */
let worked: AgentDevice;

beforeEach(async () => {
	world = new World(undefined, false);
	laptop = await world.setup('Arthur');
	await online(laptop);
	laptop.fs.put('first.txt', 'first');
	await laptop.engine.syncNow();
});
afterEach(() => world.stop());

const core = (): VaultCore => world.server.core(world.vault);
const sql = (): Sql => (core() as unknown as { sql: Sql }).sql;
const write = async (path: string, text: string) => {
	laptop.fs.put(path, text);
	await laptop.engine.syncNow();
};
const sees = async (d: TestDevice) => (await d.engine.api.snapshot()).files.map((f) => f.path).filter((path) => path.startsWith('Site/')).sort();
/** What each of the two agents sees. */
const both = async () => [await sees(fresh), await sees(worked)];
const pass = (ms: number) => world.server.advance(ms);

/** Two agents with `Site`, and these files in the vault, each changed by one of the agents. */
async function vaultOf(files: Record<string, string>): Promise<void> {
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	await laptop.engine.syncNow();
	pass(LIMITS.holdMs + 1000);
	fresh = await joinAgent(world, await makeAgent(laptop, 'Fresh', SITE));
	worked = await joinAgent(world, await makeAgent(laptop, 'Worked', SITE));
	for (const path of Object.keys(files)) if (path.endsWith('.md')) {
		const { fileId } = await fileAt(laptop, path);
		expect((await rawAs(world, worked, 'POST', `notes/${fileId}`, { update: noteOf(' ') })).status).toBe(200);
	}
	await laptop.engine.syncNow();
	// As it was before that.
	for (const [path, text] of Object.entries(files)) if (path.endsWith('.md')) await write(path, text);
	for (const path of await sees(laptop)) if (!path.endsWith('.md')) sql().run("INSERT INTO agent_files (agent_id, file_id, action, path, first_at, last_at) SELECT agent_id, ?, 'changed', ?, 0, 0 FROM agents WHERE name = 'Worked'", (await fileAt(laptop, path)).fileId, path);
}

test('a Private line cut to be moved, or a character above the frontmatter, opens a note only once it was left quiet', async () => {
	await vaultOf({ 'Site/plan.md': 'plan\n' });
	await write('Site/plan.md', PRIVATE);
	expect(await both()).toEqual([[], []]);

	for (const passing of ['---\nstatus: new\n---\nsecretwords\n', `x${PRIVATE}`]) {
		await write('Site/plan.md', passing);
		expect(await both()).toEqual([[], []]);
		// Typing on in the text itself is an edit too.
		pass(QUIET - 1000);
		await write('Site/plan.md', `${passing}and more\n`);
		pass(QUIET - 1000);
		expect(await both()).toEqual([[], []]);
		// Pasted back: nothing left to open.
		await write('Site/plan.md', PRIVATE);
		pass(10 * QUIET);
		expect(await both()).toEqual([[], []]);
	}

	await write('Site/plan.md', 'secretwords\n');
	const due = core().nextDue()!;
	expect(due - core()['now']()).toBeLessThanOrEqual(QUIET);
	pass(QUIET);
	expect(await both()).toEqual([['Site/plan.md'], ['Site/plan.md']]);
	// It was never someone else's doing: nothing to share, and nothing left kept.
	expect(await laptop.engine.api.heldFiles()).toEqual([]);
	expect(sql().all('SELECT * FROM kept_closed')).toEqual([]);
}, 60_000);

test('a Private note whose frontmatter its owner broke is kept from every agent for as long as that lasts', async () => {
	await vaultOf({ 'Site/plan.md': 'plan\n', 'Site/open.md': 'open\n' });
	// (Where a line of it says so still, it's Private by that, and nothing has to be kept of it.)
	for (const [broken, kept] of [['---\nPrivate: true\ntags: [a\n---\nsecretwords\n', 0], ['---\ntags: [a\n---\nsecretwords\n', 1]] as const) {
		await write('Site/plan.md', PRIVATE);
		await write('Site/plan.md', broken);
		pass(100 * QUIET);
		expect([broken, await both()]).toEqual([broken, [['Site/open.md'], ['Site/open.md']]]);
		// Nor does the vault wake itself up for it: only an edit can end that.
		expect(sql().all<{ n: number }>('SELECT COUNT(*) AS n FROM kept_closed')[0].n).toBe(kept);
		expect(core()['agentPrivacy'].nextDue()).toBeNull();
		await write('Site/plan.md', '---\ntags: [a]\n---\nsecretwords\n');
		expect(await both()).toEqual([['Site/open.md'], ['Site/open.md']]);
		pass(QUIET);
		expect(await both()).toEqual([['Site/open.md', 'Site/plan.md'], ['Site/open.md', 'Site/plan.md']]);
	}

	// One that wasn't Private is only gone from an agent that never worked on it, and back as soon as it's whole.
	await write('Site/open.md', '---\nstatus\n---\nopen\n');
	expect(await both()).toEqual([['Site/plan.md'], ['Site/open.md', 'Site/plan.md']]);
	await write('Site/open.md', '---\nstatus: a\n---\nopen\n');
	expect(await sees(fresh)).toEqual(['Site/open.md', 'Site/plan.md']);

	// Made unreadable by its owner, who knows what it says: once whole and still not Private, as much later.
	await write('Site/new.md', '---\nPrivate: [true\n---\nnewwords\n');
	pass(10 * QUIET);
	await write('Site/new.md', '---\nstatus: b\n---\nnewwords\n');
	expect(await sees(fresh)).toEqual(['Site/open.md', 'Site/plan.md']);
	pass(QUIET);
	expect(await sees(fresh)).toEqual(['Site/new.md', 'Site/open.md', 'Site/plan.md']);
}, 60_000);

test('a Private mark taken off, and a file moved out of a Private folder, open once left quiet, and shared at once', async () => {
	await vaultOf({ 'Site/plan.md': 'plan\n', 'Site/Quiet/in.md': 'in\n', 'Site/Quiet/broken.md': 'b\n', 'Site/Quiet/out.md': 'out\n' });
	const { api } = laptop.engine;
	const { fileId } = await fileAt(laptop, 'Site/plan.md');
	await api.setPathSetting('file', fileId, 'hidden');
	await api.setPathSetting('folder', 'Site/Quiet', 'hidden');
	expect(await both()).toEqual([[], []]);
	// Says so itself, where nobody can read that it does.
	await write('Site/Quiet/broken.md', '---\nPrivate: true\ntags: [a\n---\nb\n');

	await commitAs(world, laptop, await renameOp(laptop, 'Site/Quiet/out.md', 'Site/out.md'));
	await api.setPathSetting('file', fileId, null);
	await api.setPathSetting('folder', 'Site/Quiet', null);
	expect(await both()).toEqual([[], []]);
	pass(QUIET - 1000);
	expect(await both()).toEqual([[], []]);
	pass(1000);
	const open = ['Site/Quiet/in.md', 'Site/out.md', 'Site/plan.md'];
	expect(await both()).toEqual([open, open]);
	expect(sql().all('SELECT * FROM lifted_marks')).toEqual([]);
	pass(10 * QUIET);
	expect(await both()).toEqual([open, open]);

	// "Share now" is no passing edit.
	await write('Site/plan.md', PRIVATE);
	await write('Site/plan.md', 'plan again\n');
	expect(await sees(fresh)).not.toContain('Site/plan.md');
	await api.release(fileId);
	expect(await both()).toEqual([open, open]);
}, 60_000);

test('a picture cut from the only Private note it was in stays kept while its owner may be moving it', async () => {
	await vaultOf({ 'Site/plan.md': 'plan\n', 'Site/drawing.png': 'a drawing' });
	const text = '---\nPrivate: true\n---\n![[drawing.png]]\n';
	await write('Site/plan.md', text);
	expect(await both()).toEqual([[], []]);
	await write('Site/plan.md', '---\nPrivate: true\n---\n');
	expect(await both()).toEqual([[], []]);
	await write('Site/plan.md', text);
	pass(10 * QUIET);
	expect(await both()).toEqual([[], []]);
	await write('Site/plan.md', '---\nPrivate: true\n---\n');
	pass(QUIET);
	// Let go of for good: the one that worked on it sees it again, as before.
	expect(await both()).toEqual([[], ['Site/drawing.png']]);
}, 60_000);

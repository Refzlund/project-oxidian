import { afterEach, expect, test } from 'bun:test';
import type { AgentFolder, Level } from '@oxidian/protocol';
import type { EmbedAccess } from '../src/core/embed-access';
import type { Sql } from '../src/core/sql';
import { makeAgent } from './agent-harness';
import { online, sentText, World, type TestDevice } from './harness';

/** Who gets a file that notes embed, by those notes and by the other files of its name (src/core/embed-access.ts). */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;
afterEach(() => world.stop());

const PRIVATE = '---\nprivate: true\n---\n';
const core = () => world.server.core(world.vault) as unknown as { sql: Sql; sharing: { embedAccess: EmbedAccess } };

async function start(): Promise<void> {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	await online(basia);
	await world.settle(2);
}

const put = (files: Record<string, string>, by = arthur) => Object.entries(files).forEach(([path, text]) => by.fs.put(path, text));
/** Which of these Basia's device has. */
const has = (...paths: string[]) => paths.filter((path) => basia.fs.files.has(path));
/** What the owner is shown Basia has of a file. */
async function shown(path: string): Promise<{ level: Level; pending: Level | null; held: boolean } | undefined> {
	const access = (await arthur.engine.api.sharingTree()).entries.find((f) => f.path === path)?.mine?.access.find((a) => a.person === basia.info.personId);
	return access && { level: access.level, pending: access.pending, held: access.held };
}

test('a note that names a file by its folders decides over one that gives its bare name, when two files have that', async () => {
	await start();
	put({ 'One/photo.png': 'PNG one', 'Two/photo.png': 'PNG two', 'Diary.md': `${PRIVATE}![[One/photo.png]]\n`, 'Trip.md': 'Trip ![[photo.png]]\n' });
	await world.settle();
	expect(has('Trip.md', 'One/photo.png', 'Two/photo.png')).toEqual(['Trip.md', 'Two/photo.png']);
	expect(sentText(world, basia)).not.toContain('PNG one');
	expect(await shown('One/photo.png')).toEqual({ level: 'hidden', pending: null, held: false });
});

test('one file of a name goes by every note that embeds it, and one more of that name by the strictest, until it is gone', async () => {
	await start();
	put({ 'One/photo.png': 'PNG one', 'Diary.md': `${PRIVATE}![[photo.png]]\n`, 'Trip.md': 'Trip ![[photo.png]]\n' });
	await world.settle();
	expect(has('One/photo.png')).toEqual(['One/photo.png']);
	put({ 'Two/photo.png': 'PNG two' });
	await world.settle();
	expect(has('One/photo.png', 'Two/photo.png')).toEqual([]);
	expect(sentText(world, basia)).not.toContain('PNG two');
	// Its owner takes the other away: open again, once that has been so for a while.
	arthur.fs.files.delete('Two/photo.png');
	await arthur.engine.fileDeleted('Two/photo.png');
	await world.settle(1, false);
	expect(has('One/photo.png')).toEqual([]);
	expect(await shown('One/photo.png')).toEqual({ level: 'hidden', pending: 'edit', held: false });
	await world.settle();
	expect(has('One/photo.png')).toEqual(['One/photo.png']);
	// A move of it does the same as making it and taking it away.
	put({ 'Two/other.png': 'PNG three' });
	await world.settle();
	await arthur.fs.rename('Two/other.png', 'Two/photo.png');
	arthur.engine.fileRenamed('Two/other.png', 'Two/photo.png');
	await world.settle();
	expect(has('One/photo.png')).toEqual([]);
});

for (const [what, embed] of [['its folder', '![[Trips/photo.png]]'], ['all its folders', '![[A/Trips/photo.png]]'], ['the way there', '![](../Trips/photo.png)']] as const)
	test(`an embed with ${what} that fits one file works as ever, for a note others may read and for one they may not`, async () => {
		await start();
		put({ 'A/Trips/photo.png': 'PNG a', 'A/Notes/Open.md': `Open ${embed}\n` });
		await world.settle();
		expect(has('A/Trips/photo.png')).toEqual(['A/Trips/photo.png']);
		put({ 'B/Trips/shut.png': 'PNG b', 'B/Notes/Shut.md': `${PRIVATE}${embed.replaceAll('photo', 'shut').replaceAll('A/', 'B/')}\n` });
		await world.settle();
		expect(has('B/Trips/shut.png')).toEqual([]);
		expect(has('A/Trips/photo.png')).toEqual(['A/Trips/photo.png']);
	});

test('its owner opens a file to others by sharing it, whoever else names it in a note', async () => {
	await start();
	put({ 'One/photo.png': 'PNG one', 'Two/photo.png': 'PNG two', 'Diary.md': `${PRIVATE}![[One/photo.png]]\n`, 'Trip.md': 'Trip ![[photo.png]]\n' });
	await world.settle();
	basia.fs.put('Trip.md', 'Trip ![[photo.png]] ![[One/photo.png]]\n');
	await world.settle();
	expect(arthur.fs.text('Trip.md')).toContain('![[One/photo.png]]');
	expect(has('One/photo.png')).toEqual([]);
	expect(await shown('One/photo.png')).toEqual({ level: 'hidden', pending: null, held: true });
	const held = (await arthur.engine.api.heldFiles()).find((f) => f.path === 'One/photo.png');
	expect(held?.reason).toBe('held');
	// Nobody who joins gets it either.
	const carl = await world.join(await arthur.engine.api.invite('person'), 'Carl', 'c', 'Carl');
	await online(carl);
	await world.settle();
	expect([carl.fs.files.has('Trip.md'), carl.fs.files.has('One/photo.png')]).toEqual([true, false]);
	await arthur.engine.api.release(held!.fileId);
	await world.settle();
	expect(has('One/photo.png')).toEqual(['One/photo.png']);
	expect(carl.fs.files.has('One/photo.png')).toBe(true);
});

test('a file goes by its owner’s notes that name it, a while after they do', async () => {
	await start();
	put({ 'One/photo.png': 'PNG one', 'Two/photo.png': 'PNG two', 'Diary.md': `${PRIVATE}![[One/photo.png]]\n`, 'Trip.md': 'Trip ![[photo.png]]\n' });
	await world.settle();
	arthur.fs.files.delete('Diary.md');
	await arthur.engine.fileDeleted('Diary.md');
	await world.settle();
	expect(has('One/photo.png')).toEqual([]);
	put({ 'Trip.md': 'Trip ![[One/photo.png]]\n' });
	await world.settle(1, false);
	expect(has('One/photo.png')).toEqual([]);
	await world.settle();
	expect(has('One/photo.png')).toEqual(['One/photo.png']);
});

test('an agent gets such a file as it gets others of its folder, and no more than its person does', async () => {
	await start();
	const all: AgentFolder[] = [{ path: '', level: 'edit' }];
	const [his, hers] = [await makeAgent(arthur, 'His', all), await makeAgent(basia, 'Hers', all, { includePrivate: true })];
	put({ 'One/photo.png': 'PNG one', 'Two/photo.png': 'PNG two', 'Diary.md': `${PRIVATE}![[One/photo.png]]\n`, 'Trip.md': 'Trip ![[photo.png]]\n' });
	await world.settle();
	const seen = (agentId: string, by: TestDevice) => {
		const { sharing, sql } = core() as unknown as { sharing: { level(reader: unknown, row: unknown): Level }; sql: Sql };
		const agent = (core() as unknown as { people: { agents: { working(): { person: string; agent: { agentId: string } }[] } } }).people.agents.working().find((r) => r.agent.agentId === agentId)!;
		expect(agent.person).toBe(by.info.personId);
		return sql.all<{ path: string }>("SELECT * FROM files WHERE deleted = 0 AND kind = 'blob' ORDER BY path").filter((row) => sharing.level(agent, row) !== 'hidden').map((row) => row.path);
	};
	expect(seen(his.agent.agentId, arthur)).not.toContain('One/photo.png');
	expect(seen(hers.agent.agentId, basia)).toEqual(['Two/photo.png']);
});

test('a note kept as a whole file counts as any other', async () => {
	await start();
	put({ 'One/photo.png': 'PNG one', 'Two/photo.png': 'PNG two', 'Trip.md': 'Trip ![[photo.png]]\n', 'Long.md': `Long ![[One/photo.png]]\n${'x'.repeat(100)}\n` });
	await world.settle();
	expect(has('One/photo.png')).toEqual(['One/photo.png']);
	const { sql, sharing } = core();
	// (What makes a note a whole file is its size. The rest is the same.)
	sql.run("UPDATE files SET kind = 'blob' WHERE path = 'Long.md'");
	const { fileId } = (await arthur.engine.api.snapshot()).files.find((f) => f.path === 'Long.md')!;
	await arthur.engine.api.setPathSetting('file', fileId, 'hidden');
	expect(sql.all("SELECT e.level FROM embed_access e JOIN files f ON f.file_id = e.file_id WHERE f.path = 'One/photo.png'")).toEqual([{ level: 'hidden' }]);
	expect(sharing.embedAccess.nextDue()).toBeNull();
});

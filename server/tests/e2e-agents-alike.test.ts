import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { LIMITS, type AgentFolder } from '@oxidian/protocol';
import { changesBetween, type Look } from '../../packages/cli/src/looks';
import { AgentApi } from '@oxidian/sync-client';
import { fileAt, joinAgent, makeAgent, sentTo, type AgentDevice } from './agent-harness';
import { online, World, type TestDevice } from './harness';

/**
 * An AI with Private files makes a file in a shared folder, which waits for its person, and then deletes one there that is like it, from the same template.
 * The new one is that one, moved, only where nearly all of it is. Else it goes on waiting.
 */

setDefaultTimeout(60_000);

/** As on every machine: many deletes wait to be allowed. */
const BRAKE = { share: LIMITS.agentDeleteBrakeShare, min: LIMITS.agentDeleteBrakeMin, max: LIMITS.agentDeleteBrakeMax };
const LINE = '- From the diary: the zebra account holds twelve thousand.\n';
const report = (day: string, more = '') =>
	`# Report of ${day}\n\nWhat was done on the site, who was there, and what is still open for the next days.\n\n- The scaffolding on the north side stands, and the tiles are ordered.\n- The painter comes once the walls are dry.\n${more}\nNext look: at the end of the week, with the plans and the list of what is missing.\n`;

let world: World;
let ada: TestDevice;
let bob: TestDevice;
let agent: AgentDevice;
afterEach(() => world.stop());

async function begin(): Promise<void> {
	world = new World();
	ada = await world.setup('Ada');
	await online(ada);
	bob = await world.join(await ada.engine.api.invite('person'), 'Bob', 'laptop', 'Bob');
	await online(bob);
	await ada.engine.api.setPathSetting('folder', 'Mine', 'hidden');
	const files = { 'Work/one.md': 'one\n', 'Work/two.md': 'two\n', 'Work/three.md': 'three\n', 'Work/monday.md': report('Monday'), 'Mine/diary.md': `the diary\n${LINE}` };
	for (const [path, text] of Object.entries(files)) ada.fs.put(path, text);
	await world.settle(2);
	const folders = ['Work', 'Mine'].map((path): AgentFolder => ({ path, level: 'edit' }));
	agent = await joinAgent(world, await makeAgent(ada, 'Claude', folders, { includePrivate: true }), ['Work', 'Mine'], { agent: { deleteBrake: BRAKE } });
	await agent.engine.syncNow();
}

/** The AI changes files on its machine, which looks for what is new there. */
async function does(act: (fs: AgentDevice['fs']) => unknown): Promise<void> {
	const look = (): Look => ({
		files: new Map([...agent.fs.files].filter(([path]) => !path.startsWith('.oxidian/')).map(([path, file], ino) => [path, { path, size: file.bytes.length, mtime: file.mtime, ino }])),
		folders: new Map()
	});
	const before = look();
	await act(agent.fs);
	const { changed, deleted } = changesBetween(before, look());
	for (const path of deleted) agent.engine.fileDeleted(path);
	for (const path of changed) agent.engine.fileChanged(path);
	await agent.engine.idle();
	await agent.engine.syncNow();
}

const markIt = async (path: string) => ada.engine.api.setPathSetting('file', (await fileAt(ada, path)).fileId, 'hidden');
const held = async () => (await ada.engine.api.heldFiles()).map(({ path }) => path);
const settled = async () => {
	world.server.advance(31_000);
	await world.settle(3);
};

describe('a new file, and one from the same template that is deleted then', () => {
	for (const isMarked of [false, true])
		test(`with a line of its own it goes on waiting${isMarked ? ', and keeps the mark that its person gave it' : ''}`, async () => {
			await begin();
			await does((fs) => fs.put('Work/tuesday.md', report('Tuesday', LINE)));
			expect(await held()).toEqual(['Work/tuesday.md']);
			if (isMarked) await markIt('Work/tuesday.md');
			await does((fs) => fs.files.delete('Work/monday.md'));
			await settled();
			expect(sentTo(world, bob)).not.toContain('zebra');
			expect([bob.fs.files.has('Work/monday.md'), bob.fs.files.has('Work/tuesday.md')]).toEqual([false, false]);
			expect(ada.fs.text('Work/tuesday.md')).toContain('zebra');
		});

	test('with a line of its own it waits, also when both are done in one step', async () => {
		await begin();
		await does((fs) => {
			fs.put('Work/tuesday.md', report('Tuesday', LINE));
			fs.files.delete('Work/monday.md');
		});
		await settled();
		expect(sentTo(world, bob)).not.toContain('zebra');
		expect(await held()).toEqual(['Work/tuesday.md']);
	});

	test('a file that others see stays theirs when the AI moves it to where a marked one of its person was', async () => {
		await begin();
		ada.fs.put('Work/latest.md', 'a list of her own: bread, lamps and string\n');
		await world.settle(2);
		await agent.engine.syncNow();
		await markIt('Work/latest.md');
		await does((fs) => fs.files.delete('Work/latest.md'));
		await settled();
		await does((fs) => {
			fs.put('Work/latest.md', report('Monday'));
			fs.files.delete('Work/monday.md');
		});
		await settled();
		expect(bob.fs.text('Work/latest.md')).toBe(report('Monday'));
	});

	for (const how of ['deleted', 'renamed', 'renamed and written to'])
		test(`a note has a copy in a folder that keeps exact files, and is ${how} then: the vault has it so, and the copy stays`, async () => {
			await begin();
			await new AgentApi(ada.engine.api).setExact('Work/Kept', true);
			const { fileId } = await fileAt(ada, 'Work/monday.md');
			await does((fs) => fs.put('Work/Kept/monday.md', report('Monday')));
			await does(async (fs) => {
				if (how === 'deleted') return void fs.files.delete('Work/monday.md');
				await fs.rename('Work/monday.md', 'Work/The monday.md');
				if (how !== 'renamed') fs.put('Work/The monday.md', `${report('Monday')}and a line more\n`);
			});
			await settled();
			for (const d of [ada, bob]) expect([d.name, d.fs.files.has('Work/monday.md')]).toEqual([d.name, false]);
			expect(ada.fs.text('Work/Kept/monday.md')).toBe(report('Monday'));
			if (how !== 'deleted') expect((await fileAt(ada, 'Work/The monday.md')).fileId).toBe(fileId);
			expect(await agent.engine.flush()).toMatchObject({ done: true, waiting: [] });
		});

	for (const how of ['by itself', 'with its folder', 'by its person'])
		test(`a file is moved ${how} to where a new one was a moment ago: another like it that is deleted then isn't taken for it`, async () => {
			await begin();
			ada.fs.put('Work/List/plan.md', report('Tuesday'));
			await world.settle(2);
			await agent.engine.syncNow();
			const { fileId } = await fileAt(ada, 'Work/List/plan.md');
			await does((fs) => fs.put('Work/Next/plan.md', 'something else for a moment\n'));
			await does((fs) => fs.files.delete('Work/Next/plan.md'));
			if (how === 'by its person') {
				await ada.fs.rename('Work/List/plan.md', 'Work/Next/plan.md');
				ada.engine.fileRenamed('Work/List/plan.md', 'Work/Next/plan.md');
				await world.settle(2);
				await agent.engine.syncNow();
			} else await does(async (fs) => {
				await fs.rename('Work/List/plan.md', 'Work/Next/plan.md');
				if (how === 'by itself') agent.engine.fileRenamed('Work/List/plan.md', 'Work/Next/plan.md');
				else agent.engine.folderRenamed('Work/List', 'Work/Next');
			});
			expect((await fileAt(ada, 'Work/Next/plan.md')).fileId).toBe(fileId);
			await does((fs) => fs.files.delete('Work/monday.md'));
			await settled();
			expect((await fileAt(ada, 'Work/Next/plan.md')).fileId).toBe(fileId);
			expect(ada.fs.files.has('Work/monday.md')).toBe(false);
		});

	test('nearly the same, it is that one, moved', async () => {
		await begin();
		const { fileId } = await fileAt(ada, 'Work/monday.md');
		await does((fs) => fs.put('Work/tuesday.md', report('Tuesday')));
		await does((fs) => fs.files.delete('Work/monday.md'));
		await settled();
		expect((await fileAt(ada, 'Work/tuesday.md')).fileId).toBe(fileId);
		expect(bob.fs.text('Work/tuesday.md')).toBe(report('Tuesday'));
	});

	test('nearly the same, but marked Private by its person before: that one has the mark then', async () => {
		await begin();
		await does((fs) => fs.put('Work/tuesday.md', report('Tuesday')));
		await markIt('Work/tuesday.md');
		await does((fs) => fs.files.delete('Work/monday.md'));
		await settled();
		expect(bob.fs.files.has('Work/tuesday.md')).toBe(false);
		expect(sentTo(world, bob)).not.toContain('Tuesday');
		expect(ada.fs.text('Work/tuesday.md')).toBe(report('Tuesday'));
	});
});

import { afterEach, describe, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { commitAs, joinAgent, makeAgent, noteOf, rawAs, sentTo } from './agent-harness';
import { online, World, type TestDevice } from './harness';

/**
 * A file becomes visible to an access, and has the name of one that it sees already: one of the two has another name for it from then on,
 * and its machine has to hear of both.
 */
let world: World;
afterEach(() => world.stop());

const FOLDER = [{ path: 'Work', level: 'edit' as const }];

for (const ext of ['md', 'txt'])
	test(`a person and an access make a file of one name before either hears of the other: both have the two by the same names (.${ext})`, async () => {
		world = new World();
		const laptop = await world.setup('Ada');
		laptop.fs.put('Work/rest.md', 'rest\n');
		await online(laptop);
		await world.settle(2);
		const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', FOLDER), ['Work']);
		laptop.fs.put(`Work/x.${ext}`, 'hers\n');
		laptop.engine.fileChanged(`Work/x.${ext}`);
		await laptop.engine.syncNow();
		agent.fs.put(`Work/x.${ext}`, 'its\n');
		await agent.engine.syncNow();
		await world.settle(6);
		const at = (d: TestDevice) => Object.fromEntries([...d.fs.files.keys()].filter((p) => p.startsWith('Work/x')).map((p) => [p, d.fs.text(p)!]));
		expect(at(laptop)).toEqual({ [`Work/x.${ext}`]: 'hers\n', [`Work/x (Ada).${ext}`]: 'its\n' });
		expect(at(agent)).toEqual(at(laptop));
	});

for (const isKept of ['from everybody', 'from the other one'] as const)
	test(`two others have a file of one name, and the first of them was kept ${isKept}: an access has both by their names once it isn’t`, async () => {
		world = new World();
		const ada = await world.setup('Ada');
		await online(ada);
		const people: TestDevice[] = [];
		for (const name of ['Ben', 'Carl']) {
			const d = await world.join(await ada.engine.api.invite('person'), name, 'desk', name);
			await online(d);
			people.push(d);
		}
		const [ben, carl] = people;
		const agent = await joinAgent(world, await makeAgent(ben, 'Claude', FOLDER), ['Work']);
		const quiet = async () => {
			world.server.advance(LIMITS.loosenQuietMs + 1_000);
			await world.settle(2, false);
		};
		const keep = (is: boolean) =>
			isKept === 'from everybody'
				? ada.engine.api.setPathSetting('folder', 'Work', is ? 'hidden' : null)
				: ada.engine.api.setRules(is ? [{ id: 'kept', filter: 'file.inFolder("Work")', who: [carl.info.personId], level: 'hidden' }] : []);
		await keep(true);
		for (const [d, text] of [
			[ada, 'hers\n'],
			[carl, 'his\n']
		] as const) {
			d.fs.put('Work/x.md', text);
			await d.engine.syncNow();
			await quiet();
		}
		const at = (d: TestDevice) => Object.fromEntries([...d.fs.files.keys()].filter((p) => p.startsWith('Work/x')).map((p) => [p, d.fs.text(p)!]));
		// (An access never sees what its maker keeps from somebody here. Its person may.)
		expect(at(agent)).toEqual({ 'Work/x.md': 'his\n' });
		expect(at(ben)).toEqual(isKept === 'from everybody' ? at(agent) : { 'Work/x.md': 'hers\n', 'Work/x (Carl).md': 'his\n' });
		await keep(false);
		await quiet();
		await quiet();
		for (const d of [ben, agent]) expect(at(d)).toEqual({ 'Work/x.md': 'hers\n', 'Work/x (Carl).md': 'his\n' });
	});

for (const ext of ['md', 'txt'])
	test(`a file that is called what another one is shown as there: the access sees it from now on, by its name, and the other one by the next (.${ext})`, async () => {
		world = new World();
		const laptop = await world.setup('Ada');
		laptop.fs.put(`Work/x (Ada).${ext}`, 'called so\n');
		await online(laptop);
		await world.settle(2);
		const ben = await world.join(await laptop.engine.api.invite('person'), 'Ben', 'desk', 'Ben');
		await laptop.engine.api.setRules([{ id: 'kept', filter: `file.name == "x (Ada).${ext}" || file.name == "x (Ada)"`, who: [ben.info.personId], level: 'hidden' }]);
		const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', FOLDER), ['Work']);
		const at = (d: TestDevice) => Object.fromEntries([...d.fs.files.keys()].filter((p) => p.startsWith('Work/x')).map((p) => [p, d.fs.text(p)!]));
		laptop.fs.put(`Work/x.${ext}`, 'hers\n');
		await laptop.engine.syncNow();
		agent.fs.put(`Work/x.${ext}`, 'its\n');
		await agent.engine.syncNow();
		await world.settle(6);
		expect(at(agent)).toEqual({ [`Work/x.${ext}`]: 'hers\n', [`Work/x (Ada).${ext}`]: 'its\n' });
		await laptop.engine.api.setRules([]);
		for (let i = 0; i < 2; i++) {
			world.server.advance(LIMITS.loosenQuietMs + 1_000);
			await world.settle(2, false);
		}
		for (const d of [laptop, agent]) expect(at(d)).toEqual({ [`Work/x.${ext}`]: 'hers\n', [`Work/x (Ada).${ext}`]: 'called so\n', [`Work/x (Ada 2).${ext}`]: 'its\n' });
	});

describe('one of that name that the access may not see', () => {
	/** What the machine is told as Ada's new note is shown to it, where Ben has a note of that name that nobody else sees (`isThere`), or none. */
	async function told(isThere: boolean, shows: (laptop: TestDevice, path: string) => Promise<void>) {
		world = new World();
		const laptop = await world.setup('Ada');
		await online(laptop);
		const ben = await world.join(await laptop.engine.api.invite('person'), 'Ben', 'desk', 'Ben');
		await online(ben);
		const made = await makeAgent(laptop, 'Claude', FOLDER);
		const agent = await joinAgent(world, made, ['Work']);
		await world.settle(2);
		for (const d of [laptop, ben, agent]) {
			d.online = false;
			await d.engine.stop();
		}
		await commitAs(world, ben, { op: 'note', path: `Work/${isThere ? 'x' : 'y'}.md`, update: noteOf('---\nprivate: true\n---\nanvil\n'), mtime: 1 });
		const changes = async (since: number) => (await rawAs(world, agent, 'GET', `changes?since=${since}`)).body as { next: number; entries: { file?: { path: string } }[] };
		const { next: before } = await changes(0);
		await shows(laptop, 'Work/x.md');
		const { entries } = await changes(before);
		const own = world.server.core(world.vault)['sql'].all<{ n: number }>('SELECT COUNT(*) AS n FROM log WHERE seq > ? AND person LIKE ?', before, `%${made.agent.agentId}`)[0].n;
		const said = { own, paths: [...new Set(entries.map((e) => e.file?.path))] };
		expect(sentTo(world, agent)).not.toContain('anvil');
		await world.stop();
		return said;
	}

	const isNew = async (laptop: TestDevice, path: string) => {
		await commitAs(world, laptop, { op: 'note', path, update: noteOf('plum\n'), mtime: 1 });
		world.server.advance(LIMITS.holdMs + 1_000);
		world.server.core(world.vault).tick();
	};
	const isOpened = async (laptop: TestDevice, path: string) => {
		await laptop.engine.api.setPathSetting('folder', 'Work', 'hidden');
		await isNew(laptop, path);
		await laptop.engine.api.setPathSetting('folder', 'Work', null);
		world.server.advance(LIMITS.loosenQuietMs + 1_000);
		world.server.core(world.vault).tick();
	};

	for (const [how, shows] of [
		['as its time to be held back is over', isNew],
		['as its folder is Private no more', isOpened]
	] as const)
		test(`the log has nothing of it for the access, not even one entry more (${how})`, async () => {
			const without = await told(false, shows);
			expect(without).toEqual({ own: 1, paths: ['Work/x.md'] });
			expect(await told(true, shows)).toEqual(without);
		});
});

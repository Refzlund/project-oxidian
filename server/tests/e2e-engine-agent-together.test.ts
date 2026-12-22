import { afterEach, expect, test } from 'bun:test';
import { AgentApi } from '@oxidian/sync-client';
import { joinAgent, makeAgent } from './agent-harness';
import { online, until, World, type TestDevice } from './harness';

/** The engine with the server's own exact folders and claims, together: two machines of an agent and their person. */
let world: World;
afterEach(() => world.stop());

const kinds = async (d: TestDevice) => Object.fromEntries((await d.engine.api.snapshot()).files.map((f) => [f.path, f.kind]));

test('a session log in an exact folder one machine holds: the other waits, takes over, and it stays one file', async () => {
	world = new World();
	const laptop = await world.setup('Ada');
	await online(laptop);
	laptop.fs.put('Work/readme.md', 'read me\n');
	await world.settle(2);
	await until(() => laptop.engine.connected);
	await new AgentApi(laptop.engine.api).setExact('Work/Logs', true);

	const made = await makeAgent(laptop, 'Claude', [{ path: 'Work', level: 'edit' }]);
	const first = await joinAgent(world, made, ['Work']);
	const second = await joinAgent(world, made, ['Work']);
	for (const d of [first, second]) await d.engine.syncNow();
	await first.calls.claim('Work/Logs');
	first.fs.put('Work/Logs/session.md', 'line 1\n');
	expect(await first.engine.flush()).toEqual({ done: true, waiting: [], refused: [], moves: [], stopped: null });
	expect(await kinds(laptop)).toEqual({ 'Work/readme.md': 'note', 'Work/Logs/session.md': 'blob' });
	await second.engine.syncNow();
	expect(second.fs.text('Work/Logs/session.md')).toBe('line 1\n');

	second.fs.put('Work/Logs/session.md', 'line 1\nline 2\n');
	const report = await second.engine.flush();
	expect([report.done, report.waiting.map((f) => f.path)]).toEqual([false, ['Work/Logs/session.md']]);
	expect(report.waiting[0].why).toContain('cloud-1');

	// The first machine is gone; its claim runs out.
	await first.engine.stop();
	first.online = false;
	world.server.advance(6 * 60_000);
	await second.calls.claim('Work/Logs');
	expect((await second.engine.flush()).done).toBe(true);
	await world.settle(2);
	expect(laptop.fs.text('Work/Logs/session.md')).toBe('line 1\nline 2\n');
	expect([...laptop.fs.files.keys()].filter((p) => p.startsWith('Work/Logs/'))).toEqual(['Work/Logs/session.md']);
});

test('its folders changed, a note made Private, and one taken out again reach the machine’s disk', async () => {
	world = new World();
	const laptop = await world.setup('Ada');
	await online(laptop);
	laptop.fs.put('Work/a.md', 'a\n');
	laptop.fs.put('Work/b.md', 'b\n');
	await world.settle(2);
	const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', [{ path: 'Work', level: 'edit' }]), ['Work']);
	await agent.engine.syncNow();
	const here = () => [...agent.fs.files.keys()].filter((p) => p.startsWith('Work/')).sort();
	expect(here()).toEqual(['Work/a.md', 'Work/b.md']);
	laptop.fs.put('Work/a.md', '---\nPrivate: true\n---\na\n');
	await laptop.engine.syncNow();
	await agent.engine.syncNow();
	expect(here()).toEqual(['Work/b.md']);
	laptop.fs.put('Work/a.md', 'a\n');
	await laptop.engine.syncNow();
	world.server.advance(61_000);
	await world.settle(2);
	expect(here()).toEqual(['Work/a.md', 'Work/b.md']);
});

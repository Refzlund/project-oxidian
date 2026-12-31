import { afterEach, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { AgentApi } from '@oxidian/sync-client';
import { commitAs, fileAt, joinAgent, makeAgent, raw, rawAs, renameOp, sentTo, socketOf } from './agent-harness';
import { online, until, World, type TestDevice } from './harness';

/**
 * The promise a person relies on when they hand a workspace out: a path, a name, a text or a person outside its folders never
 * reaches the agent's machine, whatever everyone does in the vault meanwhile. A whole day beside an agent, then a search
 * through every byte the server sent it, over HTTP and its sockets (`sentTo`).
 */
let world: World;
afterEach(() => world.stop());

const FOLDERS = [
	{ path: 'Site', level: 'read' as const },
	{ path: 'Site/Agents/Claude', level: 'edit' as const },
	{ path: 'Site/Clients', level: 'hidden' as const }
];

/** Words that are only in paths, names and texts the agent may not see, each with what would leak it. */
const NEVER: Record<string, string> = {
	Diary: 'a folder outside its own',
	diarywords: 'a note there',
	typedsecret: 'typing in a hidden note, next to one it has open',
	cursorsecret: 'where someone is in a hidden note',
	Farewell: 'where a file of its folders went',
	Clients: 'a folder kept from it inside one it reads',
	Kunder: "that folder's new name",
	acme: 'a file in it',
	clientwords: 'its text',
	salarywords: 'typed after a note was made Private',
	layoffs: 'the name a note had while it was Private',
	Quiet: 'a Private folder a file came out of',
	Zelda: "another person's hidden folder a file went into",
	affair: 'the name it got there',
	myownplan: "its person's Private note, at the same path as another person's",
	'(Basia)': 'the name that clash gives, for its person alone',
	'prod.pem': 'a file holding a login',
	certwords: 'what it holds',
	'.obsidian': 'settings and plugins',
	Tovesen: 'a person whose files are all outside its folders',
	Nightowl: "another agent of its person's, at work outside its folders",
	Rawfiles: 'a folder of exact files there',
	moonlight: 'a lane over what it may not see'
};

/** Checked first, so an empty search can't pass: all of these did reach it. */
const REACHES = ['Site/readme.md', 'typedpublic', 'Site/ideas.md', 'numbers again', 'planofbasia', 'Site/x.md', 'Site/Agents/Claude/notes.md'];

test('a day beside an agent: nothing outside its folders ever reaches its machine', async () => {
	world = new World();
	const laptop = await world.setup('Arthur');
	await online(laptop);
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	const tove = await world.join(await laptop.engine.api.invite('person'), 'Tovesen', 'box', 'Tovesen');
	await online(tove);

	const files: Record<string, string> = {
		'Site/readme.md': '# Site\n',
		'Site/budget.md': 'numbers\n',
		'Site/old.md': 'old\n',
		'Site/Plan.md': '---\nPrivate: true\n---\nmyownplan\n',
		'Site/Clients/acme.md': 'clientwords\n',
		'Site/Quiet/x.md': 'quiet for now\n',
		'Site/Agents/Claude/notes.md': 'start\n',
		'Site/prod.pem': 'certwords',
		'Diary/monday.md': 'diarywords\n',
		'Diary/ideas.md': 'an idea\n',
		'Diary/gone.md': 'soon gone\n',
		'.obsidian/app.json': '{}',
		'.obsidian/plugins/x/main.js': 'code'
	};
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	await laptop.engine.syncNow();
	await laptop.engine.api.setPathSetting('folder', 'Site/Quiet', 'hidden');
	basia.fs.put('Site/Hers.md', 'from Basia\n');
	tove.fs.put('Diary/tove.md', 'hello\n');
	await world.settle();
	basia.fs.put('Site/Plan.md', 'planofbasia\n');
	await basia.engine.api.setPathSetting('folder', 'Zelda', 'hidden');
	await world.settle();
	// The clash is real: its person sees both, one with her name.
	expect(laptop.fs.text('Site/Plan (Basia).md')).toBe('planofbasia\n');

	const made = await makeAgent(laptop, 'Claude', FOLDERS);
	const agent = await joinAgent(world, made, ['Site']);
	await agent.engine.syncNow();
	expect(agent.fs.text('Site/Plan.md')).toBe('planofbasia\n');
	const day = async () => {
		await world.settle(2);
		// Read again from the start too, as a machine that was away does: an old entry is told as things are now.
		await agent.engine.api.changes(0);
	};

	// Files move: into its folders, out of them, and a folder kept from it gets another name.
	expect(await commitAs(world, laptop, await renameOp(laptop, 'Diary/ideas.md', 'Site/ideas.md'), await renameOp(laptop, 'Site/old.md', 'Farewell/bye.md'))).toMatchObject([{ ok: true }, { ok: true }]);
	await day();
	const acme = await renameOp(laptop, 'Site/Clients/acme.md', 'Site/Kunder/acme.md');
	expect(await commitAs(world, laptop, { op: 'folder', from: 'Site/Clients', to: 'Site/Kunder' }, acme)).toMatchObject([{ ok: true }, { ok: true }]);
	await day();

	// A note it reads becomes Private, says more, is called something else for a while, and is shared again.
	laptop.fs.put('Site/budget.md', '---\nPrivate: true\n---\nnumbers\nsalarywords\n');
	await day();
	await commitAs(world, laptop, await renameOp(laptop, 'Site/budget.md', 'Site/layoffs.md'));
	await day();
	await commitAs(world, laptop, await renameOp(laptop, 'Site/layoffs.md', 'Site/budget.md'));
	await world.settle(2);
	laptop.fs.put('Site/budget.md', 'numbers again\n');
	await day();

	// A file comes out of a Private folder, whose mark is then taken away.
	await commitAs(world, laptop, await renameOp(laptop, 'Site/Quiet/x.md', 'Site/x.md'));
	await laptop.engine.api.setPathSetting('folder', 'Site/Quiet', null);
	await day();

	// Another person takes a file of theirs out of everyone's sight; its own person isn't told where to either.
	await commitAs(world, basia, await renameOp(basia, 'Site/Hers.md', 'Zelda/affair.md'));
	await day();
	for (const word of ['Zelda', 'affair']) expect([word, sentTo(world, laptop).includes(word)]).toEqual([word, false]);

	// Deletes, seen and unseen.
	for (const path of ['Diary/gone.md', 'Site/ideas.md']) {
		const { fileId, version } = await fileAt(laptop, path);
		expect(await commitAs(world, laptop, { op: 'delete', fileId, base: version })).toMatchObject([{ ok: true }]);
	}
	await day();

	// Typing in two notes at once: one the agent has open, one it may not see.
	const readme = await fileAt(laptop, 'Site/readme.md');
	const monday = await fileAt(laptop, 'Diary/monday.md');
	const socket = await socketOf(agent);
	socket.send({ t: 'open', file: readme.fileId, sv: 'AA==' });
	socket.send({ t: 'open', file: monday.fileId, sv: 'AA==' });
	await socket.heard('error');
	const open = (await laptop.engine.openNote('Site/readme.md'))!;
	const hidden = (await laptop.engine.openNote('Diary/monday.md'))!;
	hidden.awareness.setLocalStateField('place', { tag: 'cursorsecret' });
	hidden.text.insert(0, 'typedsecret ');
	open.text.insert(0, 'typedpublic ');
	await until(() => sentTo(world, agent).includes('typedpublic'), 10_000);
	open.close();
	hidden.close();
	await day();

	// Out of its sight another agent has a folder to itself, another folder is kept exact, and there is a lane.
	const owl = await joinAgent(world, await makeAgent(laptop, 'Nightowl', [{ path: 'Diary', level: 'edit' }]));
	const calls = new AgentApi(laptop.engine.api);
	await calls.setExact('Diary/Rawfiles', true);
	expect((await owl.calls.claim('Diary')).name).toBe('Nightowl');
	const { laneId } = await calls.openLane({ name: 'moonlight', base: 'Diary' });
	expect((await calls.laneTake(laneId, ['monday.md'])).files).toHaveLength(1);
	await day();

	// Everything it can ask, and a machine that joins at the end of the day.
	for (const rest of ['snapshot', 'agents/me', 'folders', 'lanes', 'notes/find?q=', 'notes/find?q=a&kinds=note,blob', 'device']) await rawAs(world, agent, 'GET', rest);
	const everything = (await laptop.engine.api.snapshot()).files;
	await rawAs(world, agent, 'POST', 'notes/texts', { ids: everything.map((f) => f.fileId) });
	await rawAs(world, agent, 'POST', 'notes/heads', { ids: everything.map((f) => f.fileId) });
	await rawAs(world, agent, 'POST', 'notes/states', { ids: everything.map((f) => f.fileId) });
	for (const f of everything) {
		await rawAs(world, agent, 'GET', `files/${f.fileId}`);
		for (const chunk of f.chunks ?? []) await rawAs(world, agent, 'GET', `chunks/${chunk.hash}`);
	}
	await rawAs(world, agent, 'POST', 'chunks/bundle', { hashes: everything.flatMap((f) => f.chunks ?? []).map((c) => c.hash).slice(0, 32) });
	// The same with the tools, plain and over MCP, and with lanes: its own, and that one.
	const ask = async (tool: string, args: object) => [
		await rawAs(world, agent, 'POST', `agent-tools/${tool}`, args),
		await rawAs(world, agent, 'POST', 'mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } })
	];
	for (const answer of await ask('read', { path: 'Site/readme.md' })) expect(JSON.stringify(answer)).toContain('# Site');
	for (const folder of ['', 'Site', 'Site/Kunder', 'Diary', 'Diary/Rawfiles']) {
		await ask('list', { folder, deep: true, properties: true });
		await ask('search', { folder, query: 'words' });
	}
	const mine = (await agent.calls.openLane({ name: 'mine', base: 'Site' })).laneId;
	expect(await rawAs(world, agent, 'POST', `lanes/${mine}/take`, { paths: ['readme.md'], remove: false })).toMatchObject({ status: 200 });
	for (const { path } of everything) {
		await ask('read', { path });
		if (sentTo(world, agent).includes(path)) continue;
		await ask('write', { path, text: 'mine now' });
		await ask('edit', { path, find: 'words', replace: 'w' });
		await ask('move', { from: path, to: 'Site/Agents/Claude/taken.md' });
		await ask('move', { from: 'Site/Agents/Claude/notes.md', to: path });
		await ask('delete', { path });
		await rawAs(world, agent, 'POST', 'claims', { folder: path.split('/')[0] });
		await rawAs(world, agent, 'POST', `lanes/${mine}/take`, { paths: [path.replace('Site/', '')], remove: false });
		await rawAs(world, agent, 'GET', `lanes/${laneId}/file?path=${encodeURIComponent(path.replace('Diary/', ''))}`);
	}
	await rawAs(world, agent, 'POST', 'lanes', { name: 'moonlight', base: 'Diary' });
	for (const id of [mine, laneId]) {
		await rawAs(world, agent, 'GET', `lanes/${id}/diff`);
		await rawAs(world, agent, 'POST', `lanes/${id}/merge`, {});
	}
	const late = await joinAgent(world, made, ['Site']);
	await late.engine.syncNow();
	await late.engine.api.changes(0);

	for (const machine of [agent, late]) {
		const sent = sentTo(world, machine);
		if (machine === agent) for (const word of REACHES) expect([word, sent.includes(word)]).toEqual([word, true]);
		expect(Object.keys(NEVER).filter((word) => sent.includes(word))).toEqual([]);
		// Nor is any of it on its disk, or in what it was told as it signed in (which the search above doesn't hold).
		const kept = JSON.stringify([[...machine.fs.files.keys()], machine.session]);
		expect(Object.keys(NEVER).filter((word) => kept.includes(word))).toEqual([]);
	}
	expect((await raw(world, null, 'GET', 'snapshot')).status).toBe(401);
}, 120_000);

test('a note’s text from before the agent could read it stays unread after it can', async () => {
	world = new World();
	const laptop = await world.setup('Arthur');
	await online(laptop);
	laptop.fs.put('Site/talk.md', '---\nPrivate: true\n---\nsaid in private\n');
	laptop.fs.put('Site/open.md', 'said in the open\n');
	await world.settle();
	const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', FOLDERS));
	const talk = await fileAt(laptop, 'Site/talk.md');
	const open = await fileAt(laptop, 'Site/open.md');

	// Both notes are stored anew: the parts they had are kept apart a while, for devices with edits to them.
	const core = world.server.core(world.vault) as unknown as { rewriteNote(reader: object, fileId: string, text: string, device: string): void };
	const arthur = { person: laptop.info.personId, admin: true };
	core.rewriteNote(arthur, talk.fileId, 'said to all\n', laptop.info.deviceId);
	core.rewriteNote(arthur, open.fileId, 'said to all\n', laptop.info.deviceId);
	// (Its person may still be moving the `Private` line.)
	await expect(agent.engine.api.file(talk.fileId)).rejects.toMatchObject({ code: 'not-found' });
	world.server.advance(LIMITS.loosenQuietMs);
	expect((await agent.engine.api.file(talk.fileId)).path).toBe('Site/talk.md');

	const retired = (d: TestDevice, id: string) => rawAs(world, d, 'GET', `notes/${id}/retired?sv=AA==`).then((r) => r.status);
	expect(await retired(laptop, talk.fileId)).toBe(200);
	expect(await retired(agent, open.fileId)).toBe(200);
	expect(await retired(agent, talk.fileId)).toBe(404);
	expect(sentTo(world, agent)).toContain('said in the open');
	expect(sentTo(world, agent)).not.toContain('said in private');
}, 60_000);

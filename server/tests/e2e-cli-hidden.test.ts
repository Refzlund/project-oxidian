import { afterEach, expect, test } from 'bun:test';
import { appendFile, mkdir, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AgentApi } from '@oxidian/sync-client';
import { makeAgent } from './agent-harness';
import { linkTo } from './e2e-cli-harness';
import { clearStage, FOLDERS, has, inVault, LONG, newBox, start, world } from './e2e-cli-stage';

/** The built program and the hidden folders its person gave it (`AgentHidden`). */
afterEach(clearStage, LONG);

test(
	'a hidden folder it was given comes down and goes up as any other, and nothing else hidden does; taken back, it goes',
	async () => {
		const { laptop } = await start({ 'Site/Claude/.scratch/plan.md': 'a plan\n', 'Site/Claude/.scratch/.env': 'hush\n', 'Site/Claude/.other/x.md': 'hush\n' });
		const made = await makeAgent(laptop, 'Scratch', FOLDERS, { hidden: ['.scratch'] });
		const box = await newBox();
		const joined = await box.ask('join', linkTo(world, made));
		expect(joined.json).toMatchObject({ ok: true, hidden: ['.scratch'], hiddenExact: false });
		expect((await box.run(['status'])).out).toContain('Hidden folders in those that you may use too, with everything in them: .scratch.');
		expect((await box.ask('add', 'Site/Claude')).json.downloaded.sort()).toEqual(['Site/Claude/.scratch/plan.md', 'Site/Claude/notes.md']);

		await box.put('Site/Claude/.scratch/out/.keep', 'kept\n');
		await appendFile(box.at('Site/Claude/.scratch/plan.md'), 'and more\n');
		expect((await box.ask('flush')).json).toMatchObject({ ok: true });
		await has(laptop, 'Site/Claude/.scratch/out/.keep', 'kept\n');
		await has(laptop, 'Site/Claude/.scratch/plan.md', 'a plan\nand more\n');

		// What isn't given is refused by its name; a link's other end is never looked at.
		await box.put('Site/Claude/.scratch/.env', 'mine\n');
		await box.put('Site/Claude/.other/y.md', 'mine\n');
		await box.put('Site/Claude/.scratch/.ssh/config', 'mine\n');
		await mkdir(join(box.dir, 'outside'));
		await writeFile(join(box.dir, 'outside', 'secret.md'), 'mine\n');
		await symlink(join(box.dir, 'outside'), box.at('Site/Claude/.scratch/away'), process.platform === 'win32' ? 'junction' : 'dir');
		const refused = (await box.ask('flush')).json.refused.map((r: { path: string }) => r.path);
		expect(refused).toEqual(expect.arrayContaining(['Site/Claude/.other/y.md', 'Site/Claude/.scratch/.env', 'Site/Claude/.scratch/.ssh/config']));
		// Nor does a file leave its folder for a closed one.
		await rename(box.at('Site/Claude/.scratch/out/.keep'), box.at('Site/Claude/.other/keep.md'));
		await box.ask('flush');
		expect(await inVault(laptop, 'Site/Claude/')).toEqual(expect.not.arrayContaining(['Site/Claude/.other/keep.md', 'Site/Claude/.other/y.md', 'Site/Claude/.scratch/.ssh/config', 'Site/Claude/.scratch/away/secret.md']));

		// Its person takes the folder back: what is there leaves this machine, and what it had changed isn't lost.
		await writeFile(box.at('.oxidianignore'), '.other/\n.ssh/\n.env\n');
		await new AgentApi(laptop.engine.api).edit(made.agent.agentId, { hidden: [] });
		await appendFile(box.at('Site/Claude/.scratch/plan.md'), 'too late\n');
		const after = await box.ask('flush');
		expect(await box.text('Site/Claude/.scratch/plan.md')).toBeUndefined();
		const kept = (await box.files(box.at('.oxidian/unsaved'))).filter((p) => p.includes('plan'));
		expect(kept).toHaveLength(1);
		expect(await box.text(`.oxidian/unsaved/${kept[0]}`)).toContain('too late\n');
		expect(after.json.hidden ?? (await box.ask('status')).json.hidden).toEqual([]);
		await laptop.engine.syncNow();
		expect(laptop.fs.text('Site/Claude/.scratch/plan.md')).toBe('a plan\nand more\n');
		expect(await box.text('Site/Claude/notes.md')).toBe('start\n');
	},
	LONG
);

test(
	'a hidden folder given by its place, in one the program leaves out: a new file in it goes up, and nothing beside it',
	async () => {
		const { laptop } = await start({ 'Site/Claude/.vscode/.x/plan.md': 'a plan\n', 'Site/Claude/.vscode/settings.json': '{}\n' });
		const made = await makeAgent(laptop, 'Scratch', FOLDERS, { hidden: ['Site/Claude/.vscode/.x'] });
		const box = await newBox();
		await box.ask('join', linkTo(world, made));
		expect((await box.ask('add', 'Site/Claude')).json.downloaded.sort()).toEqual(['Site/Claude/.vscode/.x/plan.md', 'Site/Claude/notes.md']);
		await box.put('Site/Claude/.vscode/.x/new.md', 'a new one\n');
		await box.put('Site/Claude/.vscode/tasks.json', '{}\n');
		expect((await box.ask('flush')).json).toMatchObject({ ok: true, waiting: [], refused: [] });
		await has(laptop, 'Site/Claude/.vscode/.x/new.md', 'a new one\n');
		expect((await inVault(laptop, 'Site/Claude/')).sort()).toEqual(['Site/Claude/.vscode/.x/new.md', 'Site/Claude/.vscode/.x/plan.md', 'Site/Claude/.vscode/settings.json', 'Site/Claude/notes.md']);
	},
	LONG
);

test(
	'a lane lies in a hidden folder when it is asked to, and files there are kept byte for byte when its person chose so',
	async () => {
		const { laptop } = await start();
		const made = await makeAgent(laptop, 'Scratch', FOLDERS, { hidden: ['.scratch'], hiddenExact: true });
		const box = await newBox();
		await box.ask('join', linkTo(world, made));
		await box.ask('add', 'Site/Claude');
		const text = '---\r\nkind: log\r\n---\r\nno end';
		await box.put('Site/Claude/.scratch/day.md', text);
		expect((await box.ask('flush')).json).toMatchObject({ ok: true });
		await has(laptop, 'Site/Claude/.scratch/day.md', text);
		expect((await laptop.engine.api.snapshot()).files.find((f) => f.path === 'Site/Claude/.scratch/day.md')?.kind).toBe('blob');

		expect((await box.ask('lane', 'open', 'tidy', '--base', 'Site/Claude', '--in', 'scratch')).code).not.toBe(0);
		const { opened, lanes } = (await box.ask('lane', 'open', 'tidy', '--base', 'Site/Claude', '--in', '.scratch')).json;
		expect(lanes[0].folder).toMatch(/^Site\/Claude\/\.scratch\/tidy /);
		expect(opened).toBe(box.at(lanes[0].folder));
		await box.ask('lane', 'take', 'tidy', 'notes.md');
		await appendFile(box.at(`${lanes[0].folder}/notes.md`), 'better\n');
		expect((await box.ask('flush')).json).toMatchObject({ ok: true });
		expect((await box.ask('lane', 'merge', 'tidy')).json).toMatchObject({ ok: true, merged: ['notes.md'] });
		await has(laptop, 'Site/Claude/notes.md', 'start\nbetter\n');
	},
	LONG
);

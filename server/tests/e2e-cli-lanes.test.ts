import { afterEach, expect, test } from 'bun:test';
import { appendFile } from 'node:fs/promises';
import { AgentApi } from '@oxidian/sync-client';
import { linkTo } from './e2e-cli-harness';
import { clearStage, front, LONG, newBox, start, world } from './e2e-cli-stage';

/** The built program and lanes that lie beside what they change: its own are here, those of others only when they're asked for. */
afterEach(clearStage, LONG);

test(
	'a folder comes without the lanes in it, a lane says where it was made, and a file is named by where it lies in one',
	async () => {
		const { laptop, made } = await start();
		const calls = new AgentApi(laptop.engine.api);
		const [one, two] = [await newBox(), await newBox()];
		for (const box of [one, two]) await box.ask('join', linkTo(world, made));

		const said = await one.run(['lane', 'open', 'redesign', '--base', 'Site/Claude']);
		const [lane] = await calls.lanes();
		expect(lane.folder).toMatch(/^Site\/Claude\/Lanes\/redesign /);
		expect(said.out).toContain(`Lane "redesign" is open: it changes Site/Claude, and its files are in ${lane.folder}.\n`);
		expect(said.out).toContain(`${one.at(lane.folder)}\n`);
		await one.ask('lane', 'take', 'redesign', 'notes.md');
		await appendFile(one.at(`${lane.folder}/notes.md`), 'better\n');
		expect((await one.ask('flush')).json).toMatchObject({ ok: true });

		// The other machine keeps the folder: not what is proposed there, and is told so.
		const added = (await two.ask('add', 'Site/Claude')).json;
		expect(added).toMatchObject({ ok: true, downloaded: ['Site/Claude/notes.md'], missing: [{ path: 'Site/Claude/Lanes', why: expect.stringContaining('lane list`') }] });
		const { opened, lanes } = (await two.ask('lane', 'open', 'other', '--base', 'Site/Claude')).json;
		expect(opened).toBe(two.at(lanes[0].folder));
		await two.put(`${lanes[0].folder}/extra.md`, 'extra\n');
		await two.put(`${lanes[0].folder}/not yet.md`, 'not yet\n');
		await two.ask('flush');
		expect((await two.vault()).map((p) => p.replace(/(Lanes\/\w+) [\w-]{4}/, '$1'))).toEqual(['Site/Claude/Lanes/other/extra.md', 'Site/Claude/Lanes/other/not yet.md', 'Site/Claude/notes.md']);
		// Merged by its path as the vault has it, which begins as the base's does.
		expect((await two.ask('lane', 'merge', 'other', `${lanes[0].folder}/extra.md`)).json).toMatchObject({ ok: true, merged: ['extra.md'] });
		expect(await two.text('Site/Claude/extra.md')).toBe('extra\n');

		// Asked for, they come; and where the folder was kept first, a lane opened after it brings no others.
		expect((await two.ask('add', 'Site/Claude/Lanes')).json.downloaded).toEqual([`${lane.folder}/notes.md`]);
	},
	LONG
);

test(
	'a lane that is open already is gone on in by the chat that opened it, and by another only on purpose',
	async () => {
		const { made } = await start();
		let untold = false;
		const f = front(world.server.url, { answer: (path, text) => (untold && path.endsWith('/lanes') ? JSON.stringify(JSON.parse(text, (key, value) => (key === 'chats' ? undefined : value))) : text) });
		const box = await newBox();
		await box.ask('join', linkTo(world, made, f.url), 'vault', '--name', 'box', '--chat', 'one', '--chat-name', 'Tidy up');
		const as = async (id: string | null, ...args: string[]) => box.run([...args, '--json', ...(id ? ['--chat', id] : [])]);
		const open = ['lane', 'open', 'redesign', '--base', 'Site/Claude'];
		const { opened } = (await as('one', ...open)).json;

		expect((await as('one', ...open)).json).toMatchObject({ ok: true, opened });
		const other = await as('two', ...open);
		expect(other).toMatchObject({ code: 7, json: { ok: false, code: 'lane-taken', message: 'Lane "redesign" on Site/Claude is open already, opened by chat "Tidy up" (one) on box.' } });
		expect(other.json.hint).toContain('lane open "redesign" --base "Site/Claude" --go-on`');
		// Nor by leaving out which.
		expect(await as('two', 'lane', 'take', 'notes.md')).toMatchObject({ code: 2, json: { hint: expect.stringMatching(/^Open are: "redesign" \(id /) } });
		expect((await as('one', 'lane', 'take', 'notes.md')).json).toMatchObject({ ok: true });
		expect((await as('two', ...open, '--go-on')).json).toMatchObject({ ok: true, opened });
		// Having said so once, it needn't again.
		expect((await as('two', 'lane', 'diff', 'redesign')).json).toMatchObject({ ok: true, files: [{ path: 'notes.md' }] });
		// One that was opened while both were at work here, which is all the server knows.
		await as('two', 'lane', 'open', 'mine', '--base', 'Site/Claude');
		expect((await as('one', 'lane', 'open', 'mine', '--base', 'Site/Claude')).json).toMatchObject({ ok: false, code: 'lane-taken' });
		expect((await as('two', 'lane', 'open', 'mine', '--base', 'Site/Claude')).json).toMatchObject({ ok: true });

		// One that gave no id is told of by its machine, and nobody can say that it's the same.
		expect((await as(null, 'lane', 'open', 'quiet', '--base', 'Site/Claude')).json).toMatchObject({ ok: true });
		expect((await box.run(['lane', 'list', '--chat', 'one'])).out).toContain(', opened by chat "Tidy up" (one) on box (1 file)\n');
		expect((await as(null, 'lane', 'open', 'quiet', '--base', 'Site/Claude')).json.message).toMatch(/opened by (one of these: .*)?a chat on box that didn't say which it is/);

		// As before it was kept who opened one.
		untold = true;
		expect((await as('three', ...open)).json.message).toContain('nobody knows by which chat');
		expect((await box.run(['lane', 'list'])).out).toMatch(/^"redesign" \(id \S+\) changes Site\/Claude, in \S+ \S+, opened by a chat nobody knows \(1 file\)$/m);
	},
	LONG
);

test(
	'two chats with a lane of the same name: each reaches its own by it, and the other\'s only by its id and on purpose',
	async () => {
		const { laptop, made } = await start({ 'Site/Claude/a/one.md': 'one\n', 'Site/Claude/b/two.md': 'two\n' });
		const calls = new AgentApi(laptop.engine.api);
		// (By base, the newest lane on it.)
		const states = async () => Object.fromEntries((await calls.lanes()).reverse().map((l) => [l.base, l.state]));
		const box = await newBox();
		await box.ask('join', linkTo(world, made), 'vault', '--name', 'box', '--chat', 'one');
		const as = async (id: string, ...args: string[]) => (await box.run([...args, '--json', '--chat', id])).json;
		const ids: Record<string, string> = {};
		for (const [chat, base, file] of [['one', 'Site/Claude/a', 'one.md'], ['two', 'Site/Claude/b', 'two.md']]) {
			ids[chat] = (await as(chat, 'lane', 'open', 'fix', '--base', base)).lanes[0].laneId;
			expect(await as(chat, 'lane', 'take', 'fix', file)).toMatchObject({ ok: true, lane: { base } });
		}

		// The newest of that name is the second's. Nobody else, and nobody who doesn't say who they are, gets it by the name.
		for (const [what, ...more] of [['discard'], ['merge'], ['diff'], ['take', 'two.md'], ['remove', 'two.md']]) {
			for (const flag of [[], ['--go-on']]) {
				const refused = await as('three', 'lane', what, 'fix', ...more, ...flag);
				expect(refused).toMatchObject({ ok: false, exit: 7, code: 'lane-taken', message: expect.stringContaining('nothing was done') });
				for (const part of [`(id ${ids.one}) changes Site/Claude/a`, `(id ${ids.two}) changes Site/Claude/b`, 'chat two on box', `lane ${what} --lane=<id> --go-on\``]) expect(refused.hint).toContain(part);
			}
		}
		expect((await box.ask('lane', 'discard', 'fix')).json).toMatchObject({ ok: false, code: 'lane-taken' });
		expect(await as('one', 'lane', 'discard', `--lane=${ids.two}`)).toMatchObject({ ok: false, code: 'lane-taken' });
		expect(await states()).toEqual({ 'Site/Claude/a': 'open', 'Site/Claude/b': 'open' });

		// The first one's own, though it's the older; and it is told which that was.
		const gone = await box.run(['lane', 'discard', 'fix', '--chat', 'one']);
		expect(gone.out).toMatch(new RegExp(`^Discarded: lane "fix" \\(id ${ids.one}\\) changes Site/Claude/a, in Site/Claude/a/Lanes/fix \\S+, opened by chat one on box\\. Site/Claude/a is as it was\\.\\n$`));
		expect(await states()).toEqual({ 'Site/Claude/a': 'discarded', 'Site/Claude/b': 'open' });
		// Its own is gone: the name doesn't slip to the other's now.
		expect(await as('one', 'lane', 'discard', 'fix')).toMatchObject({ ok: false, code: 'lane-taken' });
		expect(await as('one', 'lane', 'discard')).toMatchObject({ ok: false });

		// Nor to its own other one: a word that is no lane isn't left out of account.
		await as('one', 'lane', 'open', 'tidy', '--base', 'Site/Claude/a');
		for (const words of [['fixed'], ['tidy', 'one.md'], ['--lane', 'tidy', 'one.md']]) expect(await as('one', 'lane', 'discard', ...words)).toMatchObject({ ok: false });
		expect((await states())['Site/Claude/a']).toBe('open');
		expect(await as('one', 'lane', 'discard')).toMatchObject({ ok: true, discarded: 'tidy' });

		// Two of one's own: which is asked. And another's by its id, on purpose.
		await as('two', 'lane', 'open', 'fix', '--base', 'Site/Claude/a');
		expect(await as('two', 'lane', 'discard', 'fix')).toMatchObject({ ok: false, exit: 2, code: 'which-lane', hint: expect.stringContaining(ids.two) });
		expect(await as('two', 'lane', 'diff', ids.two)).toMatchObject({ ok: true, lane: { base: 'Site/Claude/b' } });
		expect(await as('one', 'lane', 'discard', `--lane=${ids.two}`, '--go-on')).toMatchObject({ ok: true, discarded: 'fix', lane: { laneId: ids.two } });
		expect((await states())['Site/Claude/b']).toBe('discarded');
	},
	LONG
);

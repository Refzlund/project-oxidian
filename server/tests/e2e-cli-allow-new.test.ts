import { afterEach, expect, test } from 'bun:test';
import { appendFile, rename } from 'node:fs/promises';
import { linkTo } from './e2e-cli-harness';
import { clearStage, inVault, LONG, newBox, start, world } from './e2e-cli-stage';

/** The built program and a new file that may be one that went missing: it says so, and lets go only what is named. */
afterEach(clearStage, LONG);

test(
	'a file changed and moved to another kind of file waits, and goes up as a new one once it\'s named',
	async () => {
		const { laptop, made } = await start({ 'Site/Claude/plan.md': '#draft of what comes first and what comes after that\n', 'Site/Claude/list.md': '#draft eggs, milk, bread and two kinds of cheese\n' });
		await laptop.engine.api.setRules([{ id: 'drafts', filter: 'file.hasTag("draft")', who: 'everyone', level: 'hidden' }]);
		const box = await newBox();
		await box.ask('join', linkTo(world, made), 'vault', '--no-watch');
		await box.ask('add', 'Site/Claude');
		const before = await inVault(laptop, 'Site/');
		for (const name of ['plan', 'list']) {
			await appendFile(box.at(`Site/Claude/${name}.md`), `(${name})\n`);
			await rename(box.at(`Site/Claude/${name}.md`), box.at(`Site/Claude/${name}.txt`));
		}

		const both = [{ path: 'Site/Claude/list.txt', why: expect.stringContaining('It may be "Site/Claude/list.md"') }, { path: 'Site/Claude/plan.txt', why: expect.stringContaining('--allow-new') }];
		const held = await box.ask('flush');
		expect(held).toMatchObject({ code: 5, json: { code: 'not-sent', waiting: both } });
		expect(JSON.stringify(held.json)).not.toMatch(/private|hidden/i);
		// No way to say "all of them": not without a name, nor by a folder's.
		expect((await box.ask('flush', '--allow-new')).code).toBe(2);
		expect((await box.ask('flush', 'Site/Claude/plan.txt')).code).toBe(2);
		expect((await box.ask('flush', '--allow-new', 'Site/Claude')).json).toMatchObject({ waiting: both });
		expect(await inVault(laptop, 'Site/')).toEqual(before);

		expect((await box.ask('flush', '--allow-new', 'Site/Claude/plan.txt')).json).toMatchObject({ waiting: [both[0]] });
		expect(await inVault(laptop, 'Site/')).toEqual(before.map((path) => path.replace('plan.md', 'plan.txt')).sort());
		expect((await box.ask('flush', '--allow-new', 'Site/Claude/none.txt', 'Site/Claude/list.txt')).json).toMatchObject({ ok: true });
	},
	LONG
);

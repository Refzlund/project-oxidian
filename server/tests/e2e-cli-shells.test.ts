import { afterEach, expect, test } from 'bun:test';
import { readdir } from 'node:fs/promises';
import { joinCommands } from '@oxidian/protocol';
import { programText } from './e2e-cli-harness';
import { clearStage, front, LONG, newBox, start, world } from './e2e-cli-stage';

/**
 * The lines an agent is given, pasted as they stand into every shell this computer has.
 */
afterEach(clearStage, LONG);

const SHELLS = (['sh', 'powershell', 'pwsh', 'cmd'] as const).filter((shell) => Bun.which(shell));
const PASTED = SHELLS.flatMap((shell) => (['node', 'bun'] as const).filter((r) => Bun.which(r)).map((runtime) => ({ shell, runtime })));
test.each(PASTED)(
	'the lines an agent is given work as they stand, and let go of the shell: $shell, $runtime',
	async ({ shell, runtime }) => {
		const { made } = await start();
		const f = front(world.server.url, { program: await programText() });
		const box = await newBox(runtime);
		const ran = await box.paste(shell, joinCommands({ server: f.url, vault: world.vault, key: made.key }, runtime));
		expect([ran.code, ran.err]).toEqual([0, '']);
		expect(ran.out).toContain(`appear in ${box.at('').replace(/[\\/]$/, '')}`);
		// What it says to run next is what runs here.
		expect(ran.out).toContain(`\`${runtime} oxidian.mjs ls\``);
		expect(ran.out).not.toContain('`oxidian ');
		expect((await box.paste(shell, [`${runtime} oxidian.mjs ls Site`])).out).toContain('Site/readme.md');
	},
	LONG
);

test(
	'the line that fetches the program fails where there is none, and leaves nothing behind',
	async () => {
		await start();
		const none = await newBox();
		const failed = await none.paste(SHELLS[0], [joinCommands({ server: world.server.url, vault: 'x', key: null }, none.runtime)[0]]);
		expect([failed.code === 0, failed.err.includes('HTTP 404'), await readdir(none.work)]).toEqual([false, true, []]);
	},
	LONG
);

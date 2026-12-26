import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { tab, vaultWith, world, type Vault } from './gone-meanwhile';
import { until } from './harness';

/** Arthur saves a file of Basia's just as his access to it ends. What he wrote is on nobody's device but his: it's kept there, and he is told where. */

setDefaultTimeout(40_000);
afterEach(() => world.stop());

const NOTE = 'Work/Plan.md';
const TABLE = 'Work/Sheet.csv';
const SAVED = 'one\nwhat he just wrote\n';

/** Basia's files in Arthur's vault, on both their devices. */
async function hers(): Promise<Vault & { ids: Record<string, string> }> {
	const vault = await vaultWith({});
	for (const path of [NOTE, TABLE]) vault.basia.fs.put(path, 'one\n');
	await world.settle();
	expect([NOTE, TABLE].map((path) => vault.laptop.fs.text(path))).toEqual(['one\n', 'one\n']);
	const { files } = await vault.basia.engine.api.snapshot();
	return Object.assign(vault, { ids: Object.fromEntries(files.map((file) => [file.path, file.fileId])) });
}

const ENDS = {
	'she keeps the file to herself': ({ basia, ids }, path) => basia.engine.api.setPathSetting('file', ids[path], 'hidden'),
	'she keeps its folder to herself': ({ basia }) => basia.engine.api.setPathSetting('folder', 'Work', 'hidden')
} satisfies Record<string, (vault: Awaited<ReturnType<typeof hers>>, path: string) => Promise<unknown>>;

const kept = ({ laptop: { fs } }: Vault) => Object.fromEntries([...fs.files.keys()].filter((path) => path.startsWith('.oxidian/unsaved/')).map((path) => [path, fs.text(path)]));

describe('what he saved, and the server turned down', () => {
	for (const path of [NOTE, TABLE])
		for (const [how, ends] of Object.entries(ENDS))
			test(`${path}: ${how}`, async () => {
				const vault = await hers();
				const { laptop, net } = vault;
				// What he sends of it gets there once it isn't for him any more.
				let isOver = false;
				let waits = 0;
				net.answer = async (url, init) => {
					if (init?.method !== 'POST' || !/\/(notes\/[^/]+|commit)$/.test(url.pathname)) return null;
					waits++;
					await until(() => isOver, 10_000);
					return null;
				};
				laptop.fs.put(path, SAVED);
				laptop.engine.fileChanged(path);
				await until(() => waits > 0, 10_000);
				await ends(vault, path);
				isOver = true;
				await until(() => !laptop.fs.files.has(path), 10_000);
				await world.settle();

				expect(kept(vault)).toEqual({ [`.oxidian/unsaved/${path}`]: SAVED });
				expect(vault.said.filter((what) => what.includes('unsaved'))).toEqual([`${path} is in .oxidian/unsaved/${path}`]);
				expect(vault.basia.fs.text(path)).toBe('one\n');
			});
});

test('what she has of his is not kept beside it: written in a tab or by a program, or only open', async () => {
	for (const how of ['typed', 'saved', 'only open'] as const) {
		const vault = await hers();
		const { laptop, basia } = vault;
		const open = how === 'saved' ? null : await tab(laptop, NOTE);
		if (how === 'typed') open!.type(SAVED);
		if (how === 'saved') {
			laptop.fs.put(NOTE, SAVED);
			laptop.engine.fileChanged(NOTE);
		}
		if (how !== 'only open') await until(() => basia.fs.text(NOTE) === SAVED, 10_000);
		await ENDS['she keeps the file to herself'](vault, NOTE);
		await until(() => !laptop.fs.files.has(NOTE), 10_000);
		await world.settle();
		expect([how, kept(vault), vault.said.filter((what) => what.includes('unsaved'))]).toEqual([how, {}, []]);
		await world.stop();
	}
});

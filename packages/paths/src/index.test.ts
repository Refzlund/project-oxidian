import { describe, expect, test } from 'bun:test';
import { MOBILE_DATA_FILE, NETWORK_FILE, PAIRED_FILE } from '@oxidian/protocol';
import { classifyPath, conflictName, deviceFilesOf, opensHiddenFolder, parseConflictName, pluginCodeDir, scopeOf, syncs } from './index';

const ctx = { configDir: '.obsidian', exclusions: ['Private stuff'], gitRepos: ['Code/repo'] };

describe('classifyPath', () => {
	const table: [string, string][] = [
		['Notes/Plan.md', 'note'],
		['Notes/data.JSON', 'text'],
		['Board.canvas', 'text'],
		['Pics/cat.png', 'binary'],
		['Video', 'binary'],
		['.oxidian/unsaved/x.md', 'device-local'],
		['Code/repo/src/a.ts', 'skipped'],
		['Code/repo', 'skipped'],
		['Code/other/node_modules/x/index.js', 'skipped'],
		['a/.git/HEAD', 'skipped'],
		['Private stuff/a.md', 'skipped'],
		['Private stuffing.md', 'note'],
		['.obsidian/workspace.json', 'device'],
		['.obsidian/community-plugins.json', 'shared-plugin-code'],
		['.obsidian/plugins/dataview/main.js', 'shared-plugin-code'],
		['.obsidian/plugins/dataview/data.json', 'personal'],
		['.obsidian/plugins/dataview/cache/x.bin', 'personal'],
		['.obsidian/types.json', 'shared-config'],
		['.obsidian/themes/Minimal/theme.css', 'shared-config'],
		['.obsidian/snippets/wide.css', 'shared-config'],
		['.obsidian/appearance.json', 'personal'],
		['.obsidian/hotkeys.json', 'personal'],
		['.trash/old.md', 'personal'],
		['.hidden/notes.md', 'personal'],
		['.smart-connections/embeddings.json', 'personal'],
		['.hidden', 'binary']
	];
	for (const [path, cls] of table) test(`${path} → ${cls}`, () => expect(classifyPath(path, ctx)).toBe(cls as never));

	test("this device's own files in `.oxidian/` (its pairing, its mobile-data limits, its network) never sync", () => {
		for (const path of [PAIRED_FILE, MOBILE_DATA_FILE, NETWORK_FILE]) {
			expect(classifyPath(path, ctx)).toBe('device-local');
			expect(syncs(classifyPath(path, ctx))).toBe(false);
		}
	});

	test("another name of the settings folder, or of a `.git`, never syncs: on some computer it's that folder", () => {
		const code = 'plugins/x/main.js';
		for (const path of [
			`OBSIDI~1/${code}`,
			`obsidi~2/${code}`,
			`OBSID~10/${code}`,
			`OB4F2A~1/${code}`,
			`OBSIDI~1. /${code}`,
			`OBSIDI~1::$INDEX_ALLOCATION/${code}`,
			'OXIDIA~1/paired.json',
			`\ufeff.obsidian/${code}`,
			`.obsi\u200cdian/${code}`,
			// One name on Linux and a Mac, a path on Windows.
			'.obsidian\\plugins\\x\\main.js',
			'Notes\\..\\.obsidian\\plugins\\x\\main.js',
			'OBSIDI~1\\plugins\\x\\main.js',
			'.\\.obsidian/snippets/x.css',
			'Code/tool/GIT~1/hooks/pre-commit',
			'Code/tool/.GIT/hooks/pre-commit',
			'Code/tool/.git./hooks/pre-commit'
		])
			expect([path, classifyPath(path, { configDir: '.obsidian' })]).toEqual([path, 'skipped']);
		expect(opensHiddenFolder('MYCONF~1/plugins/x/main.js', '.my config')).toBe(true);
		expect(opensHiddenFolder('NAME~1/plugins/x/main.js', '.name.d')).toBe(true);
		expect(opensHiddenFolder('NAME~1.D/plugins/x/main.js', '.name.d')).toBe(true);
		// One without a dot of its own has nothing to look for first.
		expect(opensHiddenFolder('settings /plugins/x/main.js', 'settings')).toBe(true);
		expect(opensHiddenFolder('CAF\u00c9~1/plugins/x/main.js', '.caf\u00e9')).toBe(true);
	});

	test('ordinary files with names like those do sync', () => {
		for (const [path, cls] of [
			['notes~1.md', 'note'],
			['Notes/OBSIDI~1.md', 'note'],
			['OBSIDIAN/plugins/x/main.js', 'text'],
			['obsidian~1.md', 'note'],
			['git~1.md', 'note'],
			['Notes/gi12ab~1.md', 'note'],
			['OBSIDI~1.txt', 'text'],
			['OBSERV~1/a.md', 'note'],
			['OB~1/a.md', 'note'],
			['a\\b.md', 'note'],
			['Code/tool/.github/workflows/ci.yml', 'text'],
			['Code/tool/.gitignore', 'binary'],
			['.obsidian/snippets/x.css', 'shared-config'],
			['settings/app.json', 'personal']
		] as const)
			expect([path, classifyPath(path, { configDir: path.startsWith('settings') ? 'settings' : '.obsidian' })]).toEqual([path, cls]);
	});

	test('what syncs', () => {
		expect(syncs('device-local')).toBe(false);
		expect(syncs('skipped')).toBe(false);
		expect(syncs('note')).toBe(true);
		expect(scopeOf('personal')).toBe('person');
		expect(scopeOf('shared-config')).toBe('vault');
	});
});

describe('conflict names', () => {
	test('round trip', () => {
		const at = Date.UTC(2026, 11, 9, 15, 30);
		const name = conflictName('Notes/Plan.md', 'Basia', 'Phone', at);
		expect(name).toBe('Notes/Plan (conflict Basia Phone 2026-12-09 1530).md');
		expect(parseConflictName(name)).toEqual({ original: 'Notes/Plan.md', who: 'Basia Phone', at: '2026-12-09 1530' });
	});
	test('no extension', () => {
		const name = conflictName('README', 'A', 'B', 0);
		expect(parseConflictName(name)?.original).toBe('README');
	});
	test('ordinary names are not conflicts', () => expect(parseConflictName('Notes/Plan (draft).md')).toBeNull());
});

describe('files that stay on each device', () => {
	test("the built-in plugin files, under any config folder, plus the person's own (trimmed, blank lines dropped)", () => {
		expect(deviceFilesOf('.config', [' Scratch/ ', '', '/x.md'])).toEqual([
			'.config/plugins/remember-cursor-position/cursor-positions.json',
			'.config/plugins/recent-files-obsidian/data.json',
			'Scratch',
			'x.md'
		]);
	});
	test("they are 'device' files, and a plugin's code never is", () => {
		const c = { configDir: '.obsidian', deviceFiles: deviceFilesOf('.obsidian', ['.obsidian/plugins/p', 'Scratch']) };
		expect(classifyPath('.obsidian/plugins/remember-cursor-position/cursor-positions.json', c)).toBe('device');
		expect(classifyPath('.obsidian/plugins/remember-cursor-position/data.json', c)).toBe('personal');
		expect(classifyPath('.obsidian/plugins/p/data.json', c)).toBe('device');
		expect(classifyPath('.obsidian/plugins/p/main.js', c)).toBe('shared-plugin-code');
		expect(classifyPath('Scratch/a.md', c)).toBe('device');
		expect(classifyPath('Scratchpad.md', c)).toBe('note');
		expect(syncs(classifyPath('Scratch/a.md', c))).toBe(false);
	});
	test("without a device's list (as on the server), nothing extra is per device", () => {
		expect(classifyPath('.obsidian/plugins/remember-cursor-position/cursor-positions.json', { configDir: '.obsidian' })).toBe('personal');
	});
	test('a plugin code file names its folder', () => {
		expect(pluginCodeDir('.obsidian/plugins/tasks/main.js', '.obsidian')).toBe('.obsidian/plugins/tasks');
		expect(pluginCodeDir('.obsidian/plugins/tasks/data.json', '.obsidian')).toBeNull();
		expect(pluginCodeDir('.obsidian/community-plugins.json', '.obsidian')).toBeNull();
	});
});

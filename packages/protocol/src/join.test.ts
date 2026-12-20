import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	appJoinLink,
	installerFileName,
	MOBILE_DATA_DEFAULTS,
	MOBILE_FILES_STOPS,
	MOBILE_HOUR_STOPS,
	MOBILE_SIZE_STOPS,
	mobileDataText,
	nearestStop,
	parseMobileData,
	parseNetworkFile,
	stricterLimits,
	joinFileChoices,
	joinTarget,
	joinUrl,
	parseAppJoinLink,
	parseInstallerFileName,
	parseJoinUrl,
	parseSetupPending,
	parseSetupSeed,
	seedCodeHash,
	vaultFolderName,
	type MobileDataSettings,
	type NetworkFile,
	type SetupSeed
} from './join';
import { LIMITS } from './limits';
import { DEVICE_MODES } from './types';

/**
 * → KEY: the Windows setup program (Rust, `installer/`) parses the same file names. Its tests use these
 *   vectors; change both together.
 */
export const INSTALLER_NAME_VECTORS: [string, { server: string; vault: string; code: string } | null][] = [
	['Oxidian setup ~https~sync.example.com~home~AbCd1234efGH.exe', { server: 'https://sync.example.com', vault: 'home', code: 'AbCd1234efGH' }],
	['Oxidian setup ~https~sync.example.com~home~AbCd1234efGH (1).exe', { server: 'https://sync.example.com', vault: 'home', code: 'AbCd1234efGH' }],
	['C:\\Users\\x\\Downloads\\Oxidian setup ~http~127.0.0.1+8787~my_vault~-_abcdEFGH12.exe', { server: 'http://127.0.0.1:8787', vault: 'my_vault', code: '-_abcdEFGH12' }],
	['Oxidian setup ~https~sync.example.com~home~AbCd1234efGH', { server: 'https://sync.example.com', vault: 'home', code: 'AbCd1234efGH' }],
	['oxidian-setup.exe', null],
	['Oxidian setup ~ftp~sync.example.com~home~AbCd1234efGH.exe', null],
	['Oxidian setup ~https~sync.example.com~home~short.exe', null]
];

describe('join links', () => {
	const target = { server: 'https://sync.example.com', vault: 'home', code: 'AbCd1234efGH' };

	test('a join URL round-trips, with or without a download after it', () => {
		expect(joinUrl(target)).toBe('https://sync.example.com/join/home/AbCd1234efGH');
		expect(parseJoinUrl(joinUrl(target))).toEqual(target);
		expect(parseJoinUrl(joinUrl(target) + '/vault.zip')).toEqual(target);
		expect(parseJoinUrl('  ' + joinUrl(target) + '  ')).toEqual(target);
		expect(parseJoinUrl('https://sync.example.com/api/vaults/home/claim')).toBeNull();
		expect(parseJoinUrl('not a url')).toBeNull();
		expect(parseJoinUrl('https://sync.example.com/join/home/%E0%A4%A')).toBeNull();
	});

	test('a target keeps only the origin, and refuses anything else', () => {
		expect(joinTarget('https://sync.example.com/', 'home', 'AbCd1234efGH')).toEqual(target);
		expect(joinTarget('https://sync.example.com/path', 'home', 'AbCd1234efGH')).toBeNull();
		expect(joinTarget('javascript:alert(1)', 'home', 'AbCd1234efGH')).toBeNull();
		expect(joinTarget('https://sync.example.com', '_server', 'AbCd1234efGH')).toBeNull();
		expect(joinTarget('https://sync.example.com', 'home', 'a/b')).toBeNull();
	});

	test.each(INSTALLER_NAME_VECTORS)('setup program name %p', (name, expected) => {
		expect(parseInstallerFileName(name)).toEqual(expected);
	});

	test('the setup program name round-trips, ports included', () => {
		expect(parseInstallerFileName(installerFileName(target))).toEqual(target);
		const local = { server: 'http://127.0.0.1:8787', vault: 'v1', code: 'AbCd1234efGH' };
		expect(installerFileName(local)).not.toContain(':');
		expect(parseInstallerFileName(installerFileName(local))).toEqual(local);
	});

	test("the app's join link round-trips with the vault name", () => {
		const link = appJoinLink(target, 'Family & friends');
		expect(link.startsWith('oxidian://join?')).toBe(true);
		expect(parseAppJoinLink(link)).toEqual({ ...target, vaultName: 'Family & friends' });
		expect(parseAppJoinLink('oxidian://pair?s=x')).toBeNull();
	});

	test('a vault folder name is safe on every system', () => {
		expect(vaultFolderName('Family: Home')).toBe('Family Home');
		expect(vaultFolderName('Ærø / Øst')).toBe('Ærø Øst');
		expect(vaultFolderName('  .hidden.  ')).toBe('hidden');
		expect(vaultFolderName('CON')).toBe('Vault');
		expect(vaultFolderName('???')).toBe('Vault');
		expect(vaultFolderName('x'.repeat(200))).toHaveLength(80);
		// An emoji straddling the cut is dropped whole, never halved.
		expect(vaultFolderName('x'.repeat(79) + '😀😀')).toBe('x'.repeat(79) + '😀');
	});
});

describe("a join file's choices (the setup program's onboarding)", () => {
	/** The example `JOIN_FILE`'s doc-comment shows; the setup program is briefed from it. */
	const documented = {
		server: 'https://sync.example.com',
		vault: 'family',
		code: 'AbCd1234efGH',
		vaultName: 'Family',
		personName: 'Basia',
		deviceName: 'BASIA-LAPTOP',
		folders: [
			{ path: 'Archive', mode: 'skip' },
			{ path: 'Library', mode: 'demand' }
		],
		quietDays: 7
	};

	test('the documented example reads in full', () => {
		expect(joinFileChoices(documented)).toEqual({
			personName: 'Basia',
			deviceName: 'BASIA-LAPTOP',
			folders: [
				{ path: 'Archive', mode: 'skip' },
				{ path: 'Library', mode: 'demand' }
			],
			quietDays: 7
		});
	});

	test('the old shape (join page, phone app) has no choices, and no undefined fields', () => {
		expect(joinFileChoices({ server: documented.server, vault: 'family', code: 'AbCd1234efGH', vaultName: 'Family' })).toEqual({});
		expect(Object.keys(joinFileChoices({}))).toEqual([]);
	});

	test('names are trimmed as the server trims them, and refused past its limit', () => {
		expect(joinFileChoices({ personName: '  Basia  ', deviceName: '\tPC ' })).toEqual({ personName: 'Basia', deviceName: 'PC' });
		expect(joinFileChoices({ personName: 'x'.repeat(LIMITS.nameMax) }).personName).toHaveLength(LIMITS.nameMax);
		for (const bad of ['', '   ', 'x'.repeat(LIMITS.nameMax + 1), 42, null, ['Basia']]) expect(joinFileChoices({ personName: bad, deviceName: bad })).toEqual({});
	});

	test('a bad folder entry drops only itself; hidden folders are never a choice', () => {
		const folders = [
			{ path: 'Archive/', mode: 'skip' },
			{ path: 'Projects/Old', mode: 'demand' },
			{ path: 'Keep', mode: 'keep' },
			{ path: '../outside', mode: 'skip' },
			{ path: '/Rooted', mode: 'skip' },
			{ path: 'A//B', mode: 'skip' },
			{ path: '', mode: 'skip' },
			{ path: '.obsidian', mode: 'skip' },
			{ path: '.trash/x', mode: 'skip' },
			{ path: 'Music', mode: 'sometimes' },
			{ path: 7, mode: 'skip' },
			'Archive',
			null
		];
		expect(joinFileChoices({ folders }).folders).toEqual([
			{ path: 'Archive', mode: 'skip' },
			{ path: 'Projects/Old', mode: 'demand' },
			{ path: 'Keep', mode: 'keep' }
		]);
		// Not a list at all: no choices, so everything is kept as before.
		expect(joinFileChoices({ folders: { Archive: 'skip' } })).toEqual({});
		// At most `joinChoicesMax` entries (per-file choices included); the rest are dropped (kept).
		expect(LIMITS.joinChoicesMax).toBe(5000);
		expect(LIMITS.joinChoicesMax).toBeGreaterThan(LIMITS.joinFoldersMax);
		const many = Array.from({ length: LIMITS.joinChoicesMax + 1 }, (_, i) => ({ path: `F${i}`, mode: 'skip' }));
		const capped = joinFileChoices({ folders: many }).folders!;
		expect(capped).toHaveLength(LIMITS.joinChoicesMax);
		expect(capped.at(-1)).toEqual({ path: `F${LIMITS.joinChoicesMax - 1}`, mode: 'skip' });
		// Exactly at the cap, nothing is dropped.
		expect(joinFileChoices({ folders: many.slice(0, LIMITS.joinChoicesMax) }).folders).toHaveLength(LIMITS.joinChoicesMax);
		// Every mode a device knows is accepted, and nothing else.
		for (const mode of DEVICE_MODES) expect(joinFileChoices({ folders: [{ path: 'A', mode }] }).folders).toEqual([{ path: 'A', mode }]);
	});

	test('the quiet period is a whole number of days from 0 (never) to the most a device may choose', () => {
		expect(joinFileChoices({ quietDays: 0 })).toEqual({ quietDays: 0 });
		expect(joinFileChoices({ quietDays: LIMITS.demandDaysMax })).toEqual({ quietDays: LIMITS.demandDaysMax });
		for (const bad of [-1, LIMITS.demandDaysMax + 1, 1.5, '7', null, Number.NaN]) expect(joinFileChoices({ quietDays: bad })).toEqual({});
	});
});

const HASH_A = 'a'.repeat(64);
const HASH_B = '0123456789abcdef'.repeat(4);

/**
 * The list's form, as this parser reads it: keys in this order, no spaces, each line ended by `\n`.
 * → KEY: the setup program (Rust, `installer/`) writes `SETUP_SEED_FILE`; its writer's own golden is
 *   installer/tests/fixtures/setup-seed.jsonl (presync.rs `the_seed_lines_are_the_golden`), which the test below
 *   parses. Change the two together.
 */
export const SETUP_SEED_GOLDEN: { text: string; parsed: SetupSeed } = {
	text:
		'{"v":1,"server":"https://sync.example.com","vault":"family","deviceId":"dQw4w9WgXcQ_device","made":1765584000123}\n' +
		`{"fileId":"f_note-1","path":"Notes/Ł ü 😀.md","kind":"note","version":3,"hash":"${HASH_A}","size":12,"mtime":1765584000000}\n` +
		`{"fileId":"Fblob2","path":"Pictures/a b.png","kind":"blob","version":1,"hash":"${HASH_B}","size":0,"mtime":0}\n`,
	parsed: {
		header: { v: 1, server: 'https://sync.example.com', vault: 'family', deviceId: 'dQw4w9WgXcQ_device', made: 1765584000123 },
		lines: [
			{ fileId: 'f_note-1', path: 'Notes/Ł ü 😀.md', kind: 'note', version: 3, hash: HASH_A, size: 12, mtime: 1765584000000 },
			{ fileId: 'Fblob2', path: 'Pictures/a b.png', kind: 'blob', version: 1, hash: HASH_B, size: 0, mtime: 0 }
		]
	}
};

/**
 * A join code and its `seedCodeHash`: SHA-256 over the code's UTF-8 bytes, in lowercase hex (checked here against
 * the textbook vector too, so it can't be a value the function made up).
 * → KEY: the phone app (Kotlin, `app/`) hashes the code in `JOIN_FILE` the same way for its version-2 list; its test
 *   checks this very pair. Change both together.
 */
export const SEED_CODE_HASH_GOLDEN = {
	code: 'AbCd1234-_efGH',
	hash: '76a0646fe066eae43ff982230d79b9b6ea6348069ce639572de98a9ca6b553f5'
};

/** The phone app's list: a version-2 header naming `SEED_CODE_HASH_GOLDEN`'s code, then lines as in version 1. */
export const SETUP_SEED_V2_GOLDEN: { text: string; parsed: SetupSeed } = {
	text:
		`{"v":2,"server":"https://sync.example.com","vault":"family","code":"${SEED_CODE_HASH_GOLDEN.hash}","made":1765584000123}\n` +
		`{"fileId":"f_note-1","path":"Notes/Ł ü 😀.md","kind":"note","version":3,"hash":"${HASH_A}","size":12,"mtime":1765584000000}\n`,
	parsed: {
		header: { v: 2, server: 'https://sync.example.com', vault: 'family', code: SEED_CODE_HASH_GOLDEN.hash, made: 1765584000123 },
		lines: [{ fileId: 'f_note-1', path: 'Notes/Ł ü 😀.md', kind: 'note', version: 3, hash: HASH_A, size: 12, mtime: 1765584000000 }]
	}
};

describe("the join code's hash in a version-2 list", () => {
	test('is SHA-256 of the UTF-8 code, in lowercase hex: the vector the phone app checks', async () => {
		expect(await seedCodeHash(SEED_CODE_HASH_GOLDEN.code)).toBe(SEED_CODE_HASH_GOLDEN.hash);
		expect(await seedCodeHash('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
	});

	test('takes the code exactly as written: no trimming, letter case kept', async () => {
		expect(await seedCodeHash(` ${SEED_CODE_HASH_GOLDEN.code}`)).not.toBe(SEED_CODE_HASH_GOLDEN.hash);
		expect(await seedCodeHash(SEED_CODE_HASH_GOLDEN.code.toLowerCase())).not.toBe(SEED_CODE_HASH_GOLDEN.hash);
	});
});

describe('the setup program\'s file list', () => {
	const head = SETUP_SEED_GOLDEN.text.split('\n')[0];
	const line = (fields: Record<string, unknown>) =>
		JSON.stringify({ fileId: 'f1', path: 'a.md', kind: 'note', version: 1, hash: HASH_A, size: 1, mtime: 5, ...fields });

	test("the setup program's own list (installer/tests/fixtures/setup-seed.jsonl, its writer's golden) reads exactly", () => {
		const text = readFileSync(join(import.meta.dir, '../../../installer/tests/fixtures/setup-seed.jsonl'), 'utf8');
		const seed = parseSetupSeed(text);
		expect(seed).toEqual({
			header: { v: 1, server: 'https://sync.example.com', vault: 'family', deviceId: 'd_9x', made: 1765584000000 },
			lines: [
				{ fileId: 'f1', path: 'Pics/Łódź café.png', kind: 'blob', version: 3, hash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', size: 0, mtime: 1700000000123 },
				{ fileId: 'f2', path: 'Notes/"quoted".md', kind: 'note', version: 9, hash: 'ea3948106c12d96eaf84d4bb8be214b194c3442acb99a3005251960b0ec2ba63', size: 6, mtime: 1700000000124 }
			]
		});
		// Byte for byte the form JSON.stringify gives: nothing the Rust writer adds that this side would drop.
		expect([seed!.header, ...seed!.lines].map((o) => JSON.stringify(o) + '\n').join('')).toBe(text);
	});

	test('the golden list reads back exactly, and its writer\'s form is JSON.stringify per line', () => {
		expect(parseSetupSeed(SETUP_SEED_GOLDEN.text)).toEqual(SETUP_SEED_GOLDEN.parsed);
		const { header, lines } = SETUP_SEED_GOLDEN.parsed;
		expect([header, ...lines].map((o) => JSON.stringify(o) + '\n').join('')).toBe(SETUP_SEED_GOLDEN.text);
		// CRLF and blank lines (an editor's, or a writer's) change nothing.
		expect(parseSetupSeed(SETUP_SEED_GOLDEN.text.replaceAll('\n', '\r\n\r\n'))).toEqual(SETUP_SEED_GOLDEN.parsed);
	});

	test('without a version-1 or version-2 header nothing is read', () => {
		expect(parseSetupSeed('')).toBeNull();
		expect(parseSetupSeed(line({}))).toBeNull();
		// A version-1 header with a version-2 number has no code, so it is refused, not read as either.
		for (const bad of [{ v: 2 }, { v: 3 }, { v: 0 }, { v: '1' }, { server: '' }, { vault: 7 }, { deviceId: null }, { made: -1 }, { made: 1.5 }]) {
			const header = JSON.stringify({ ...JSON.parse(head), ...bad });
			expect(parseSetupSeed(`${header}\n${line({})}\n`)).toBeNull();
		}
	});

	test("the phone app's version-2 list reads exactly, and its form is JSON.stringify per line too", () => {
		expect(parseSetupSeed(SETUP_SEED_V2_GOLDEN.text)).toEqual(SETUP_SEED_V2_GOLDEN.parsed);
		const { header, lines } = SETUP_SEED_V2_GOLDEN.parsed;
		expect([header, ...lines].map((o) => JSON.stringify(o) + '\n').join('')).toBe(SETUP_SEED_V2_GOLDEN.text);
		// Its header names the code by `seedCodeHash`, never the device.
		expect(header).not.toHaveProperty('deviceId');
	});

	test('a version-2 header without a usable code hash, or with an unknown version, is refused', async () => {
		const v2 = JSON.parse(SETUP_SEED_V2_GOLDEN.text.split('\n')[0]) as Record<string, unknown>;
		const refused = [
			{ code: undefined },
			{ code: '' },
			{ code: SEED_CODE_HASH_GOLDEN.code },
			{ code: SEED_CODE_HASH_GOLDEN.hash.toUpperCase() },
			{ code: SEED_CODE_HASH_GOLDEN.hash.slice(1) },
			{ code: `${SEED_CODE_HASH_GOLDEN.hash}0` },
			{ code: 7 },
			// A device id is version 1's: it doesn't stand in for the code.
			{ code: undefined, deviceId: 'dQw4w9WgXcQ_device' },
			{ v: 3 },
			{ v: '2' },
			{ server: '' },
			{ made: 1.5 }
		];
		for (const bad of refused) expect(parseSetupSeed(`${JSON.stringify({ ...v2, ...bad })}\n${line({})}\n`)).toBeNull();
	});

	test('a line that can\'t be used is skipped, never the whole list', () => {
		const bad = [
			'{"fileId":"f1","path":"a.md","kind":"note","vers', // torn by a crash mid-write
			'[1,2]',
			line({ fileId: '' }),
			line({ fileId: 'a/b' }),
			line({ path: '/a.md' }),
			line({ path: 'a/../b.md' }),
			line({ path: '' }),
			line({ path: 'a\\..\\b.md' }),
			line({ path: 'Notes\\a.md' }),
			line({ kind: 'folder' }),
			line({ version: 0 }),
			line({ version: 1.5 }),
			line({ hash: 'A'.repeat(64) }),
			line({ hash: 'a'.repeat(63) }),
			line({ size: -1 }),
			line({ mtime: 1.5 }),
			line({ mtime: '5' })
		];
		const seed = parseSetupSeed([head, ...bad, line({ fileId: 'kept' })].join('\n'));
		expect(seed?.lines.map((l) => l.fileId)).toEqual(['kept']);
	});

	test('the pending marker reads its server and vault, and its name only when usable', () => {
		expect(parseSetupPending('{"server":"https://s.example","vault":"family","vaultName":"Family"}')).toEqual({ server: 'https://s.example', vault: 'family', vaultName: 'Family' });
		expect(parseSetupPending('{"server":"https://s.example","vault":"family","vaultName":""}')).toEqual({ server: 'https://s.example', vault: 'family' });
		// The device setup joined as, when it wrote it; a file from before it did still reads.
		expect(parseSetupPending('{"server":"https://s.example","vault":"family","deviceId":"dQw4w9WgXcQ_device"}')).toEqual({ server: 'https://s.example', vault: 'family', deviceId: 'dQw4w9WgXcQ_device' });
		expect(parseSetupPending('{"server":"https://s.example","vault":"family","deviceId":7}')).toEqual({ server: 'https://s.example', vault: 'family' });
		for (const bad of ['', 'null', '{"server":"https://s.example"}', '{"vault":"family"}', '[]']) expect(parseSetupPending(bad)).toBeNull();
	});
});

/**
 * `MOBILE_DATA_FILE` as both writers write it: keys in this order, no spaces, one line ended by `\n`.
 * → KEY: the phone app (Kotlin, `app/`) writes and reads the same file; its tests check this very text. Change both together.
 */
export const MOBILE_DATA_GOLDEN: { text: string; parsed: MobileDataSettings } = {
	text:
		'{"v":1,"changedAt":1765584000123,' +
		'"home":{"maxFileBytes":50000000,"bytesPerHour":"unlimited","waitAboveFiles":"never"},' +
		'"roaming":{"maxFileBytes":"never","bytesPerHour":100000000,"waitAboveFiles":25}}\n',
	parsed: {
		v: 1,
		changedAt: 1765584000123,
		home: { maxFileBytes: 50_000_000, bytesPerHour: 'unlimited', waitAboveFiles: 'never' },
		roaming: { maxFileBytes: 'never', bytesPerHour: 100_000_000, waitAboveFiles: 25 }
	}
};

/** `NETWORK_FILE` as the phone app writes it. → KEY: the app's writer checks this very text. */
export const NETWORK_GOLDEN: { text: string; parsed: NetworkFile } = {
	text: '{"v":1,"at":1765584000123,"metered":true,"roaming":false}\n',
	parsed: { v: 1, at: 1765584000123, metered: true, roaming: false }
};

describe("the phone's mobile-data limits", () => {
	test('the golden reads exactly, and writing it back gives the same text', () => {
		expect(parseMobileData(MOBILE_DATA_GOLDEN.text)).toEqual(MOBILE_DATA_GOLDEN.parsed);
		expect(mobileDataText(MOBILE_DATA_GOLDEN.parsed)).toBe(MOBILE_DATA_GOLDEN.text);
		expect(mobileDataText(MOBILE_DATA_DEFAULTS)).toBe(
			'{"v":1,"changedAt":0,"home":{"maxFileBytes":25000000,"bytesPerHour":200000000,"waitAboveFiles":100},"roaming":{"maxFileBytes":"never","bytesPerHour":0,"waitAboveFiles":0}}\n'
		);
	});

	test('absent, another version or no changedAt: the defaults, changed at 0', () => {
		const golden = JSON.parse(MOBILE_DATA_GOLDEN.text);
		for (const text of [null, '', 'not json', '[]', JSON.stringify({ ...golden, v: 2 }), JSON.stringify({ ...golden, changedAt: undefined }), JSON.stringify({ ...golden, changedAt: -1 })])
			expect(parseMobileData(text)).toEqual(MOBILE_DATA_DEFAULTS);
		// A copy, never the shared defaults themselves.
		expect(parseMobileData(null)).not.toBe(MOBILE_DATA_DEFAULTS);
	});

	test('a field that cannot be read is that field\'s default, the rest kept', () => {
		const golden = JSON.parse(MOBILE_DATA_GOLDEN.text);
		const read = (home: Record<string, unknown>, roaming: unknown = golden.roaming) => parseMobileData(JSON.stringify({ ...golden, home: { ...golden.home, ...home }, roaming }));
		expect(read({ maxFileBytes: -1 }).home).toEqual({ ...MOBILE_DATA_GOLDEN.parsed.home, maxFileBytes: 25_000_000 });
		expect(read({ maxFileBytes: 'unlimited' }).home.maxFileBytes).toBe(25_000_000);
		expect(read({ maxFileBytes: 1.5 }).home.maxFileBytes).toBe(25_000_000);
		expect(read({ bytesPerHour: 'never' }).home.bytesPerHour).toBe(200_000_000);
		expect(read({ bytesPerHour: '5' }).home.bytesPerHour).toBe(200_000_000);
		expect(read({ waitAboveFiles: 'always' }).home.waitAboveFiles).toBe(100);
		expect(read({ waitAboveFiles: null }).home.waitAboveFiles).toBe(100);
		// A number on no stop is kept as written.
		expect(read({ maxFileBytes: 7 }).home.maxFileBytes).toBe(7);
		// Roaming's own defaults, not home's.
		expect(read({}, 'nope').roaming).toEqual(MOBILE_DATA_DEFAULTS.roaming);
		expect(read({}, { bytesPerHour: 3 }).roaming).toEqual({ maxFileBytes: 'never', bytesPerHour: 3, waitAboveFiles: 0 });
	});

	test('the defaults: modest at home, nothing on mobile data abroad', () => {
		expect(MOBILE_DATA_DEFAULTS.home).toEqual({ maxFileBytes: 25_000_000, bytesPerHour: 200_000_000, waitAboveFiles: 100 });
		expect(MOBILE_DATA_DEFAULTS.roaming).toEqual({ maxFileBytes: 'never', bytesPerHour: 0, waitAboveFiles: 0 });
	});

	test('the stops the settings offer, and the nearest one for a value on none', () => {
		expect(MOBILE_SIZE_STOPS).toEqual(['never', 1e6, 5e6, 10e6, 25e6, 50e6, 100e6, 250e6, 'always']);
		expect(MOBILE_HOUR_STOPS).toEqual([0, 50e6, 100e6, 200e6, 500e6, 1e9, 'unlimited']);
		expect(MOBILE_FILES_STOPS).toEqual([10, 25, 50, 100, 250, 500, 'never']);
		expect(nearestStop(MOBILE_SIZE_STOPS, 25e6)).toBe(4);
		expect(nearestStop(MOBILE_SIZE_STOPS, 'always')).toBe(8);
		expect(nearestStop(MOBILE_SIZE_STOPS, 7e6)).toBe(2);
		expect(nearestStop(MOBILE_FILES_STOPS, 3000)).toBe(5);
	});

	test('the stricter of two places, field by field', () => {
		expect(stricterLimits(MOBILE_DATA_DEFAULTS.home, MOBILE_DATA_DEFAULTS.roaming)).toEqual(MOBILE_DATA_DEFAULTS.roaming);
		expect(stricterLimits({ maxFileBytes: 'always', bytesPerHour: 'unlimited', waitAboveFiles: 'never' }, { maxFileBytes: 5, bytesPerHour: 9, waitAboveFiles: 2 })).toEqual({
			maxFileBytes: 5,
			bytesPerHour: 9,
			waitAboveFiles: 2
		});
		expect(stricterLimits({ maxFileBytes: 0, bytesPerHour: 'unlimited', waitAboveFiles: 10 }, { maxFileBytes: 'never', bytesPerHour: 1, waitAboveFiles: 'never' })).toEqual({
			maxFileBytes: 'never',
			bytesPerHour: 1,
			waitAboveFiles: 10
		});
	});
});

describe("the phone's network, as the app writes it", () => {
	test('the golden reads exactly', () => {
		expect(parseNetworkFile(NETWORK_GOLDEN.text)).toEqual(NETWORK_GOLDEN.parsed);
		expect(JSON.stringify(NETWORK_GOLDEN.parsed) + '\n').toBe(NETWORK_GOLDEN.text);
	});

	test('a network half known is no network: every field is needed', () => {
		const golden = JSON.parse(NETWORK_GOLDEN.text);
		for (const bad of [{ v: 2 }, { at: -1 }, { at: undefined }, { metered: 'yes' }, { roaming: 1 }, { roaming: undefined }])
			expect(parseNetworkFile(JSON.stringify({ ...golden, ...bad }))).toBeNull();
		for (const bad of ['', '[]', 'null']) expect(parseNetworkFile(bad)).toBeNull();
	});
});

import { describe, expect, test } from 'bun:test';
import { appJoinLink, installerFileName, joinTarget, joinUrl, parseAppJoinLink, parseInstallerFileName, parseJoinUrl, vaultFolderName } from './join';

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

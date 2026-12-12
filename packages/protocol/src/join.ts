/*
	──────────────────────────────
	          Join links
	──────────────────────────────
	One join code reaches a new device in several shapes: a web link to the vault's own server (the join
	page), a ready vault's `.oxidian/join.json`, the Windows setup program's file name, and the companion
	app's `oxidian://join` link. They are all built and read here, so the server, the plugin and the app
	agree. The Windows setup program (Rust, in `installer/`) reads the file name the same way; its tests
	use the vectors in `join.test.ts`.

	→ KEY: a join code is a bearer secret until it is used. Opening any of these never uses it up; only the
	  device's POST to `claim` does (so link previews in chat apps can't spend it).
*/

/** Where a join code is used: the server's address, the vault's id on it, and the code. */
export interface JoinTarget {
	/** The server's origin, `https://…` (or `http://` for a local test server), without a trailing slash. */
	server: string;
	vault: string;
	code: string;
}

/** A ready vault's join file, relative to the vault's folder. `.oxidian/` never syncs. */
export const JOIN_FILE = '.oxidian/join.json';

/** What `JOIN_FILE` holds: the target, and the vault's name as the inviting device knew it. */
export interface JoinFile extends JoinTarget {
	vaultName?: string;
}

const VAULT = /^[A-Za-z0-9-][A-Za-z0-9_-]{0,63}$/;
// randomId's base64url alphabet; recovery codes are longer, but they never travel as join links.
const CODE = /^[A-Za-z0-9_-]{8,64}$/;

const cleanServer = (server: string): string | null => {
	const s = server.trim().replace(/\/+$/, '');
	try {
		const url = new URL(s);
		if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.pathname !== '/' || url.search || url.hash) return null;
		return url.origin;
	} catch {
		return null;
	}
};

/** @description A join target with its fields checked and the server reduced to its origin, or null. */
export function joinTarget(server: string, vault: string, code: string): JoinTarget | null {
	const origin = cleanServer(server);
	return origin && VAULT.test(vault) && CODE.test(code) ? { server: origin, vault, code } : null;
}

/** @description The join page's address: `<server>/join/<vault>/<code>`. */
export const joinUrl = (t: JoinTarget): string => `${t.server}/join/${encodeURIComponent(t.vault)}/${encodeURIComponent(t.code)}`;

/**
 * @description Reads a join page address (with or without a trailing `/…` such as `/vault.zip`), or null.
 * @example parseJoinUrl('https://sync.example.com/join/home/AbCd1234') → { server: 'https://sync.example.com', vault: 'home', code: 'AbCd1234' }
 */
export function parseJoinUrl(link: string): JoinTarget | null {
	let url: URL;
	try {
		url = new URL(link.trim());
	} catch {
		return null;
	}
	const m = /^\/join\/([^/]+)\/([^/]+)(\/.*)?$/.exec(url.pathname);
	if (!m) return null;
	try {
		return joinTarget(url.origin, decodeURIComponent(m[1]), decodeURIComponent(m[2]));
	} catch {
		// RECOVER: a malformed %-escape (`%E0%A4%A`) makes it not a join link, like any other bad input.
		return null;
	}
}

/**
 * @description The Windows setup program's download name. It carries the target, so one signed program serves
 *   every invite (renaming a file doesn't touch its signature). `:` can't be in a Windows file name, so a port
 *   is written with `+`.
 * @example installerFileName({ server: 'https://sync.example.com', vault: 'home', code: 'AbCd1234' })
 *   → 'Oxidian setup ~https~sync.example.com~home~AbCd1234.exe'
 */
export function installerFileName(t: JoinTarget): string {
	const url = new URL(t.server);
	return `Oxidian setup ~${url.protocol.slice(0, -1)}~${url.host.replace(':', '+')}~${t.vault}~${t.code}.exe`;
}

/**
 * @description Reads a setup program's file name back, tolerating what browsers add to a repeated download
 *   (`… (1).exe`) and a missing `.exe`. Null when the name carries no target (it was renamed).
 */
export function parseInstallerFileName(name: string): JoinTarget | null {
	const base = name.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').replace(/\s*\(\d+\)$/, '');
	const m = /~(https?)~([^~]+)~([^~]+)~([^~]+)$/.exec(base);
	return m ? joinTarget(`${m[1]}://${m[2].replace('+', ':')}`, m[3], m[4]) : null;
}

/**
 * @description The companion app's join link: `oxidian://join?s=…&v=…&c=…&n=…` (short keys, like `oxidian://pair`).
 * @param vaultName - the suggested folder name for the phone's vault
 */
export function appJoinLink(t: JoinTarget, vaultName: string): string {
	return `oxidian://join?${new URLSearchParams({ s: t.server, v: t.vault, c: t.code, n: vaultName })}`;
}

/** @description Reads `oxidian://join?…` (the app does the same in Kotlin), or null. */
export function parseAppJoinLink(link: string): (JoinTarget & { vaultName: string }) | null {
	const trimmed = link.trim();
	if (!trimmed.startsWith('oxidian://join?')) return null;
	const p = new URLSearchParams(trimmed.slice(trimmed.indexOf('?') + 1));
	const t = joinTarget(p.get('s') ?? '', p.get('v') ?? '', p.get('c') ?? '');
	return t ? { ...t, vaultName: p.get('n') || 'Vault' } : null;
}

/**
 * @description A folder name for a new vault, safe on Windows, macOS, Android and iOS: no `<>:"/\|?*` or control
 *   characters, no trailing dots or spaces, not a reserved Windows name, at most 80 characters. 'Vault' when
 *   nothing usable is left.
 */
export function vaultFolderName(name: string): string {
	const tidy = name
		.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^\.+/, '');
	// Whole characters (code points), so an emoji isn't cut in half; the setup program cuts the same way.
	const cleaned = Array.from(tidy).slice(0, 80).join('').replace(/[. ]+$/, '');
	return !cleaned || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(cleaned) ? 'Vault' : cleaned;
}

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
import * as v from 'valibot';
import { LIMITS } from './limits';
import { NameSchema, VaultPathSchema } from './schemas';
import { DEVICE_MODES, type DeviceMode } from './types';

/** Where a join code is used: the server's address, the vault's id on it, and the code. */
export interface JoinTarget {
	/** The server's origin, `https://…` (or `http://` for a local test server), without a trailing slash. */
	server: string;
	vault: string;
	code: string;
}

/**
 * A ready vault's join file, relative to the vault's folder. `.oxidian/` never syncs. It is UTF-8 JSON, one object:
 *
 *   {
 *     "server": "https://sync.example.com",   required: the server's origin (`http://` only for a local test server)
 *     "vault": "family",                       required: the vault's id on it
 *     "code": "AbCd1234efGH",                  required: the one-time join code (person or device)
 *     "vaultName": "Family",                   optional: the vault's name, for messages
 *     "personName": "Basia",                   optional: a NEW person's name (person code only)
 *     "deviceName": "BASIA-LAPTOP",            optional: this device's name
 *     "folders": [                             optional: what this device keeps, before anything downloads
 *       { "path": "Archive", "mode": "skip" },
 *       { "path": "Library", "mode": "demand" }
 *     ],
 *     "quietDays": 7                           optional: days unused before "On demand" files go back to placeholders
 *   }
 *
 * The join page, the setup program and the phone app write it; the plugin reads it on its first start
 * (`readJoinFile` in the plugin, the optional fields through `joinFileChoices`) and joins with it.
 *
 * → KEY: with `personName` (and a person code) the plugin joins BY ITSELF, without its join form; without it a new
 *   person is asked their name. A device code always joins by itself, as its person.
 * → KEY: `folders` and `quietDays` are in place before the device's first sync (kept with the pairing, and applied
 *   while the engine loads at every start until its store marks them applied, so a crash or a failed start doesn't
 *   lose them), so a folder set `skip` never comes down and a `demand` folder's files arrive as placeholders. Paths are inside the vault, with `/`, any
 *   depth (the setup program offers them: GET `/join/<vault>/<code>/folders`, `JoinFolders`, the top-level ones, or
 *   with `?nested=1`, `JoinNestedFolders`, every depth); a parent's choice is applied before its subfolders', in any
 *   order here. At most `LIMITS.joinFoldersMax` entries, the most either answer lists, so a choice for every folder
 *   offered fits.
 * → KEY: the vault's OWN synced copy of the plugin reads this file (the ready vault ships it), so the choices work
 *   only when that copy is `JOIN_CHOICES_PLUGIN` or newer; an older one ignores them (0.1.0, released before join
 *   files existed, doesn't read the file at all). The server's `/folders` answers `plugin-too-old` then, and the
 *   setup program writes no choices.
 * → GOTCHA: a bad optional field is IGNORED, never the whole file: the join itself still works, and what was
 *   ignored falls back to today's behaviour (the name is asked, a folder is kept, the quiet period is the default).
 *   A bad `folders` entry drops only that entry.
 */
export const JOIN_FILE = '.oxidian/join.json';

/** One choice of what a device keeps: a path inside the vault (no leading or trailing `/`) and its mode. */
export interface JoinFolderChoice {
	path: string;
	mode: DeviceMode;
}

/** The choices a join file may carry besides its target: who joins, as what device, and what it keeps. */
export interface JoinChoices {
	/** A new person's name, trimmed, 1 to `LIMITS.nameMax` characters. Used only with a person code. */
	personName?: string;
	/** This device's name, trimmed, 1 to `LIMITS.nameMax` characters (else the plugin uses the computer's name). */
	deviceName?: string;
	/** Per folder or file: `keep`, `demand` or `skip` (unlisted paths are kept). Later entries for a path win. */
	folders?: JoinFolderChoice[];
	/** Whole days from 0 (never) to `LIMITS.demandDaysMax`; absent: `LIMITS.demandDays`. */
	quietDays?: number;
}

/** What `JOIN_FILE` holds: the target, the vault's name as the inviting device knew it, and the choices. */
export interface JoinFile extends JoinTarget, JoinChoices {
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

/**
 * @description The choices in a parsed join file, each checked on its own: a field that is missing or not usable
 *   is left out (see `JOIN_FILE`), so a damaged choice never stops the join. Names are trimmed as the server
 *   trims them; a folder in a hidden top-level folder (`.obsidian`, `.oxidian`, `.trash`) is dropped, since only
 *   the vault's own folders are this device's to choose.
 * @param raw - the file's JSON object
 * @returns only the usable fields (none of them `undefined`)
 * @example joinFileChoices({ personName: ' Basia ', folders: [{ path: 'Archive', mode: 'skip' }, { path: '../x', mode: 'skip' }], quietDays: 400 })
 *   → { personName: 'Basia', folders: [{ path: 'Archive', mode: 'skip' }] }
 */
export function joinFileChoices(raw: Record<string, unknown>): JoinChoices {
	const choices: JoinChoices = {};
	const name = (value: unknown) => {
		const parsed = v.safeParse(NameSchema, value);
		return parsed.success ? parsed.output : undefined;
	};
	const personName = name(raw.personName);
	if (personName) choices.personName = personName;
	const deviceName = name(raw.deviceName);
	if (deviceName) choices.deviceName = deviceName;

	// Past the most the setup program is ever offered, the rest is dropped (those folders are kept).
	if (Array.isArray(raw.folders)) choices.folders = raw.folders.slice(0, LIMITS.joinFoldersMax).flatMap(folderChoice);

	const days = raw.quietDays;
	if (typeof days === 'number' && Number.isInteger(days) && days >= 0 && days <= LIMITS.demandDaysMax) choices.quietDays = days;
	return choices;
}

/** One `folders` entry, tidied (no trailing `/`), or nothing when it can't be used. */
function folderChoice(entry: unknown): JoinFolderChoice[] {
	if (!entry || typeof entry !== 'object') return [];
	const { path, mode } = entry as Record<string, unknown>;
	if (typeof path !== 'string' || !(DEVICE_MODES as readonly unknown[]).includes(mode)) return [];
	const tidy = path.replace(/\/+$/, '');
	if (!v.safeParse(VaultPathSchema, tidy).success || tidy.startsWith('.')) return [];
	return [{ path: tidy, mode: mode as DeviceMode }];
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

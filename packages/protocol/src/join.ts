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
import { toHex, utf8 } from './encoding';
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
 *   order here. At most `LIMITS.joinChoicesMax` entries: a choice for every folder either answer lists
 *   (`LIMITS.joinFoldersMax`) fits, and per-file choices (the phone app's, the setup program's) beside them.
 * → KEY: the vault's OWN synced copy of the plugin reads this file (the ready vault ships it), so the choices work
 *   only when that copy is `JOIN_CHOICES_PLUGIN` or newer; an older one ignores them (0.1.0, released before join
 *   files existed, doesn't read the file at all). The server's `/folders` answers `plugin-too-old` then, and the
 *   setup program writes no choices.
 * → KEY: whoever writes this file must hand it a code that nothing has used, and give the folder an id of its own, new each
 *   time (`.oxidian/folder-id`, sync-client `folder-identity.ts`). The plugin may find an earlier pairing, of anybody's
 *   (Obsidian on Android keeps it by the folder's path, also when the folder was deleted), and tells by the id whose folder
 *   this is (`settlePairing` in the plugin): with one that pairing doesn't know it lets go of it, and joins with the file.
 *   Without an id the person may have to be asked.
 * → KEY: write the id before the first of the vault's own files, and this file last. Until it is there, an id that an earlier
 *   pairing doesn't know, or a list of downloaded files (`SETUP_SEED_FILE`), keeps that one's sync from starting.
 * → NOTE: the plugin leaves the file for some minutes after it has joined, and deletes it once the server has let it in.
 * → GOTCHA: a bad optional field is IGNORED, never the whole file: the join itself still works, and what was
 *   ignored falls back to today's behaviour (the name is asked, a folder is kept, the quiet period is the default).
 *   A bad `folders` entry drops only that entry.
 */
export const JOIN_FILE = '.oxidian/join.json';

/**
 * Kept by the plugin in every vault folder it syncs, relative to the folder (`.oxidian/` never syncs, so it is this
 * device's own): which server, vault and person it syncs it as. UTF-8 JSON, one object:
 *
 *   { "server": "https://sync.example.com", "vault": "family", "person": "p-1234" }
 *
 * The phone app reads it before reading note texts from a vault folder on the same phone, and reads that folder only
 * while it names the app's own server, vault and person (app VaultLink.kt).
 * → KEY: written at every start of sync (when it differs) and removed when this device unpairs or is removed.
 * → GOTCHA: a plugin switched off or deleted leaves it behind. The app still checks each text it chose not to keep
 *   against the folder's file, but an event's text it reads from a folder that stopped syncing may be old.
 */
export const PAIRED_FILE = '.oxidian/paired.json';

/** What `PAIRED_FILE` holds. */
export interface PairedFile {
	/** The server's origin. */
	server: string;
	/** The vault's id on it. */
	vault: string;
	/** The person this device syncs as. */
	person: string;
}

/*
	──────────────────────────────
	   Mobile data, per phone
	──────────────────────────────
	How much of a vault a phone syncs over mobile data. Two device-local files in each vault folder (`.oxidian/` never
	syncs): the person's limits, which the plugin and the phone app both write (the newer `changedAt` wins), and the
	network the phone is on, which only the app writes (the plugin can't tell roaming from home).

	→ KEY: the phone app (Kotlin, `app/`) reads and writes the same files; `MOBILE_DATA_GOLDEN` and `NETWORK_GOLDEN` in
	  join.test.ts are the vectors both sides check. Change both together.
	→ KEY: sizes are in bytes, and a "MB" in the settings is 1,000,000 bytes (`MOBILE_MB`), as phones show sizes.
*/

/**
 * The person's mobile-data limits for this phone, relative to the vault's folder. UTF-8 JSON, one object:
 *
 *   { "v": 1, "changedAt": 1765584000123,
 *     "home":    { "maxFileBytes": 25000000, "bytesPerHour": 200000000, "waitAboveFiles": 100 },
 *     "roaming": { "maxFileBytes": "never", "bytesPerHour": 0, "waitAboveFiles": 0 } }
 *
 * `home` holds on the person's own network, `roaming` when travelling abroad (`NETWORK_FILE`). On Wi-Fi nothing is
 * limited. Notes always sync: the limits are for attachments, and for nothing the person asks for themselves (opening
 * a file not downloaded yet, restoring a version).
 * → GOTCHA: a field that can't be read falls back to its own default (`MOBILE_DATA_DEFAULTS`), never the whole file.
 */
export const MOBILE_DATA_FILE = '.oxidian/mobile-data.json';

/**
 * Written only by the phone app, when the phone's network changes: `{ "v": 1, "at": <ms>, "metered": bool, "roaming": bool }`.
 * Absent (no companion app): never roaming. Older than `NETWORK_STALE_MS` while on mobile data: roaming is unknown,
 * and the stricter of the two limits holds (`stricterLimits`).
 */
export const NETWORK_FILE = '.oxidian/network.json';

/** How long `NETWORK_FILE` is believed: past this, whether the phone is abroad is unknown. */
export const NETWORK_STALE_MS = 6 * 60 * 60 * 1000;

/** A "MB" in the mobile-data settings, in bytes (as phones show sizes, not 1,048,576). */
export const MOBILE_MB = 1_000_000;

/** The limits for one place (`MOBILE_DATA_FILE`'s `home` or `roaming`). */
export interface MobileDataLimits {
	/** Largest attachment that syncs on mobile data, in bytes; `never`: none does; `always`: any size. */
	maxFileBytes: number | 'never' | 'always';
	/** Attachment bytes sent and received together on mobile data in any rolling hour; `unlimited`: no cap. */
	bytesPerHour: number | 'unlimited';
	/** More new attachments than this waiting to go up: they wait for Wi-Fi; `never`: they never wait for that. */
	waitAboveFiles: number | 'never';
}

/** What `MOBILE_DATA_FILE` holds. */
export interface MobileDataSettings {
	v: 1;
	/** When the person last changed them, in ms (0: never changed: the defaults). The newer file wins. */
	changedAt: number;
	home: MobileDataLimits;
	roaming: MobileDataLimits;
}

/** What `NETWORK_FILE` holds. */
export interface NetworkFile {
	v: 1;
	/** When the app wrote it, in ms. */
	at: number;
	/** On a network that costs by use (mobile data, or a metered Wi-Fi). */
	metered: boolean;
	/** Abroad: the phone's network is not its home operator's. */
	roaming: boolean;
}

/** The limits before the person changes anything: modest at home, nothing over mobile data abroad. */
export const MOBILE_DATA_DEFAULTS: MobileDataSettings = {
	v: 1,
	changedAt: 0,
	home: { maxFileBytes: 25 * MOBILE_MB, bytesPerHour: 200 * MOBILE_MB, waitAboveFiles: 100 },
	roaming: { maxFileBytes: 'never', bytesPerHour: 0, waitAboveFiles: 0 }
};

/**
 * The stops each setting offers, smallest allowance first (the app offers the same). A value written that is on no
 * stop (by hand, or a later release) is kept as it is, and shown at the nearest stop (`nearestStop`).
 */
export const MOBILE_SIZE_STOPS: readonly MobileDataLimits['maxFileBytes'][] = ['never', ...[1, 5, 10, 25, 50, 100, 250].map((mb) => mb * MOBILE_MB), 'always'];
export const MOBILE_HOUR_STOPS: readonly MobileDataLimits['bytesPerHour'][] = [...[0, 50, 100, 200, 500, 1000].map((mb) => mb * MOBILE_MB), 'unlimited'];
export const MOBILE_FILES_STOPS: readonly MobileDataLimits['waitAboveFiles'][] = [10, 25, 50, 100, 250, 500, 'never'];

/**
 * @description The index of the stop nearest to `value` in `stops` (one of the lists above): the stop itself when it
 *   is one; otherwise the stop closest in number (a word, `never`/`always`/`unlimited`, is only ever its own stop).
 */
export function nearestStop<T extends string | number>(stops: readonly T[], value: T): number {
	const exact = stops.indexOf(value);
	if (exact >= 0 || typeof value !== 'number') return Math.max(0, exact);
	let best = -1;
	for (const [i, stop] of stops.entries()) {
		if (typeof stop !== 'number') continue;
		if (best < 0 || Math.abs(stop - value) < Math.abs((stops[best] as number) - value)) best = i;
	}
	return Math.max(0, best);
}

/** One place's limits, each field checked on its own: one that can't be read is `fallback`'s. */
function mobileLimits(raw: unknown, fallback: MobileDataLimits): MobileDataLimits {
	const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const { maxFileBytes, bytesPerHour, waitAboveFiles } = o;
	return {
		maxFileBytes: isCount(maxFileBytes) || maxFileBytes === 'never' || maxFileBytes === 'always' ? maxFileBytes : fallback.maxFileBytes,
		bytesPerHour: isCount(bytesPerHour) || bytesPerHour === 'unlimited' ? bytesPerHour : fallback.bytesPerHour,
		waitAboveFiles: isCount(waitAboveFiles) || waitAboveFiles === 'never' ? waitAboveFiles : fallback.waitAboveFiles
	};
}

/**
 * @description Reads `MOBILE_DATA_FILE`, field by field: whatever can't be read is its default, so a damaged file
 *   never stops sync or lifts a limit the person didn't lift. A missing file, one of another version, or one without
 *   a usable `changedAt` reads as absent: the defaults, changed at 0 (so any file the person wrote wins over it).
 * @param text - the file's text, or null when there is none
 * @example parseMobileData(MOBILE_DATA_GOLDEN.text) → MOBILE_DATA_GOLDEN.parsed (join.test.ts)
 */
export function parseMobileData(text: string | null): MobileDataSettings {
	const raw = text === null ? null : jsonObject(text);
	if (!raw || raw.v !== 1 || !isCount(raw.changedAt)) return structuredClone(MOBILE_DATA_DEFAULTS);
	return {
		v: 1,
		changedAt: raw.changedAt,
		home: mobileLimits(raw.home, MOBILE_DATA_DEFAULTS.home),
		roaming: mobileLimits(raw.roaming, MOBILE_DATA_DEFAULTS.roaming)
	};
}

/** @description `MOBILE_DATA_FILE`'s text for these settings: one line of JSON, keys in the documented order. */
export function mobileDataText(settings: MobileDataSettings): string {
	const limits = (l: MobileDataLimits) => ({ maxFileBytes: l.maxFileBytes, bytesPerHour: l.bytesPerHour, waitAboveFiles: l.waitAboveFiles });
	return JSON.stringify({ v: 1, changedAt: settings.changedAt, home: limits(settings.home), roaming: limits(settings.roaming) }) + '\n';
}

/**
 * @description Reads `NETWORK_FILE`, or null when it can't be read (then it is as if absent: never roaming). Each field
 *   is needed: a network half known is no network.
 */
export function parseNetworkFile(text: string): NetworkFile | null {
	const raw = jsonObject(text);
	if (!raw || raw.v !== 1 || !isCount(raw.at) || typeof raw.metered !== 'boolean' || typeof raw.roaming !== 'boolean') return null;
	return { v: 1, at: raw.at, metered: raw.metered, roaming: raw.roaming };
}

/**
 * @description The stricter of two places' limits, field by field (for when the phone may be abroad but can't be
 *   shown to be): a smaller size, a smaller hourly cap, fewer files before waiting for Wi-Fi.
 */
export function stricterLimits(a: MobileDataLimits, b: MobileDataLimits): MobileDataLimits {
	// Each field as a number where larger allows more: `never` (size) is below 0 bytes, `always`/`unlimited`/`never`
	// (files) above any number.
	const size = (x: MobileDataLimits['maxFileBytes']) => (x === 'never' ? -1 : x === 'always' ? Infinity : x);
	const hour = (x: MobileDataLimits['bytesPerHour']) => (x === 'unlimited' ? Infinity : x);
	const files = (x: MobileDataLimits['waitAboveFiles']) => (x === 'never' ? Infinity : x);
	return {
		maxFileBytes: size(a.maxFileBytes) <= size(b.maxFileBytes) ? a.maxFileBytes : b.maxFileBytes,
		bytesPerHour: hour(a.bytesPerHour) <= hour(b.bytesPerHour) ? a.bytesPerHour : b.bytesPerHour,
		waitAboveFiles: files(a.waitAboveFiles) <= files(b.waitAboveFiles) ? a.waitAboveFiles : b.waitAboveFiles
	};
}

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
	if (Array.isArray(raw.folders)) choices.folders = raw.folders.slice(0, LIMITS.joinChoicesMax).flatMap(folderChoice);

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

/*
	──────────────────────────────
	    The setup program's files
	──────────────────────────────
	The Windows setup program can join a vault and download its files before Obsidian first opens. It leaves two
	device-local files in the vault (`.oxidian/` never syncs) for the plugin's first start. The phone app's "Install
	your vault" downloads a vault the same way and leaves the file list too, but joins nothing: the plugin joins by
	itself later, with the code in the ready vault's `JOIN_FILE`.

	→ KEY: the setup program (Rust, `installer/`) writes both. Its seed writer's golden,
	  installer/tests/fixtures/setup-seed.jsonl, is parsed by `join.test.ts` here; change both together.
	→ KEY: the phone app (Kotlin, `app/`) writes the list with a version-2 header. Its code hash must equal
	  `seedCodeHash`; `SEED_CODE_HASH_GOLDEN` in `join.test.ts` is the vector both sides check.
*/

/**
 * The list of files the setup program wrote, which the engine imports as already synced on its first start (so a
 * file changed, moved or deleted elsewhere meanwhile is updated, moved or deleted here, never copied). UTF-8 JSON
 * Lines, each line ended by `\n`:
 *
 *   {"v":1,"server":"https://sync.example.com","vault":"family","deviceId":"…","made":1765584000123}
 *   {"fileId":"…","path":"Notes/a.md","kind":"note","version":3,"hash":"<64 hex>","size":12,"mtime":1765584000000}
 *
 * - The first line names the pairing it was made for (`server` the origin, as the pairing stores it). The engine
 *   imports the file only into that device's empty store, then deletes it.
 * - Version 2 (the phone app's) names the join code instead of the device, since the list is written before the
 *   plugin claims the code and gets its device id:
 *
 *     {"v":2,"server":"https://sync.example.com","vault":"family","code":"<seedCodeHash of the join code>","made":1765584000123}
 *
 *   The plugin keeps the same hash of the code it joined with in its new store (`JOINED_CODE_HASH` in sync-client),
 *   before the engine's first start, and the engine imports the list only when the two are equal. The file lines
 *   and every other rule are the same as version 1's.
 *   → GOTCHA: a plugin from before version 2 reads no version-2 list at all, and treats every file the app wrote as
 *     a stranger at a synced path (see setup-seed.ts in sync-client). Write one only for a vault whose own copy of
 *     Oxidian reads it.
 * - Each further line is one file setup wrote, appended (and flushed) just before the file was renamed into place:
 *   `version` and `kind` are the snapshot's; for a blob `hash` is the snapshot's content hash and `size` its size;
 *   for a note `hash` is the SHA-256 (lowercase hex) of the bytes written, which is what the plugin's text hash of
 *   the file reads, and `size` those bytes' count. `mtime` is the file's modified time read back after writing it,
 *   in whole milliseconds (`round(ns / 1e6)`, as Node's `Math.round(mtimeMs)`).
 * → KEY: a line only counts when the disk still PROVES it at import (a blob's size and modified time, a note's text
 *   hash). A line whose rename never happened, or a file edited since, is ignored: the engine then treats that path
 *   as it would without setup. A line that can't be read (a torn last line after a crash) is skipped.
 * → KEY: at most ONE line per file id, and one per path (compared in any letter case). The engine ignores every
 *   line of a file id or a path named twice, as it can't tell which is right. A setup run that resumes rewrites the
 *   list with one line per file as it now stands.
 * → GOTCHA: a file setup wrote at a path the server has since moved must not be left there. A resumed run that finds
 *   one moves it to the server's path (or deletes it and downloads it again) before listing it. A file left at the
 *   old path with no line is a stranger to the engine, which uploads it as a new file: a duplicate in the vault.
 */
export const SETUP_SEED_FILE = '.oxidian/setup-seed.jsonl';

/** What every version of `SETUP_SEED_FILE`'s first line holds: the server and vault, and when the list began. */
interface SetupSeedHeaderBase {
	/** The server's origin, as the pairing's `device.server` holds it. */
	server: string;
	vault: string;
	/** When the list was started, in milliseconds. */
	made: number;
}

/** A version-1 header: the Windows setup program's, which claimed the code itself, so it knows the device. */
export interface SetupSeedHeaderV1 extends SetupSeedHeaderBase {
	v: 1;
	deviceId: string;
}

/**
 * A version-2 header: the phone app's, which writes the list before the plugin has claimed the code, so it can't
 * know the device and names the join code instead.
 */
export interface SetupSeedHeaderV2 extends SetupSeedHeaderBase {
	v: 2;
	/** `seedCodeHash` of the join code in the vault's `JOIN_FILE` (the code itself is a secret until it is used). */
	code: string;
}

/** `SETUP_SEED_FILE`'s first line: whose pairing the list was made for (see `SETUP_SEED_FILE`). */
export type SetupSeedHeader = SetupSeedHeaderV1 | SetupSeedHeaderV2;

/** One file the setup program wrote (see `SETUP_SEED_FILE` for what each field holds). */
export interface SetupSeedLine {
	fileId: string;
	path: string;
	kind: 'blob' | 'note';
	version: number;
	hash: string;
	size: number;
	mtime: number;
}

/**
 * @description The join code as a version-2 `SETUP_SEED_FILE` header names it: SHA-256 over the UTF-8 bytes of the
 *   code exactly as `JOIN_FILE` holds it (not trimmed, not decoded), in lowercase hex. A hash, so that the list, which
 *   outlives the join, never holds a usable code.
 *   → KEY: the phone app computes the same in Kotlin; `SEED_CODE_HASH_GOLDEN` in join.test.ts is the shared vector.
 * @param code - the join code
 * @returns 64 lowercase hex digits
 */
export async function seedCodeHash(code: string): Promise<string> {
	return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(code) as Uint8Array<ArrayBuffer>)));
}

/** `SETUP_SEED_FILE` read: its header and every line that could be read, in order. */
export interface SetupSeed {
	header: SetupSeedHeader;
	lines: SetupSeedLine[];
}

const HEX64 = /^[0-9a-f]{64}$/;
// A file id as the server makes them (`schemas.ts`'s `id`).
const FILE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const isText = (s: unknown): s is string => typeof s === 'string' && s.length > 0;

/** @description Parses one JSON line, or null when it isn't a JSON object. */
function jsonObject(line: string): Record<string, unknown> | null {
	try {
		const raw: unknown = JSON.parse(line);
		return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
	} catch {
		// RECOVER: a line that isn't JSON (torn by a crash mid-write) is one the caller skips.
		return null;
	}
}

/** @description One file line, checked field by field, or null when any field can't be used. */
function seedLine(raw: Record<string, unknown> | null): SetupSeedLine | null {
	if (!raw) return null;
	const { fileId, path, kind, version, hash, size, mtime } = raw;
	// `\` is refused too: the server's paths never hold one, and on Windows it would step through folders (`a\..\b`).
	if (typeof fileId !== 'string' || !FILE_ID.test(fileId) || typeof path !== 'string' || path.includes('\\')) return null;
	if (!v.safeParse(VaultPathSchema, path).success) return null;
	if ((kind !== 'blob' && kind !== 'note') || !isCount(version) || version < 1) return null;
	if (typeof hash !== 'string' || !HEX64.test(hash) || !isCount(size) || !isCount(mtime)) return null;
	return { fileId, path, kind, version, hash, size, mtime };
}

/**
 * @description `SETUP_SEED_FILE`'s header, checked field by field, or null when it isn't a version-1 or version-2
 *   header (an unknown version is never guessed at).
 */
function seedHeader(head: Record<string, unknown> | null): SetupSeedHeader | null {
	if (!head || !isText(head.server) || !isText(head.vault) || !isCount(head.made)) return null;
	const { server, vault, made } = head;
	if (head.v === 1) return isText(head.deviceId) ? { v: 1, server, vault, deviceId: head.deviceId, made } : null;
	if (head.v === 2) return typeof head.code === 'string' && HEX64.test(head.code) ? { v: 2, server, vault, code: head.code, made } : null;
	return null;
}

/**
 * @description Reads `SETUP_SEED_FILE`. Null when its first line isn't a version-1 or version-2 header (an unknown
 *   version is never guessed at). File lines that can't be read are skipped, the rest kept in order.
 * @example parseSetupSeed(SETUP_SEED_GOLDEN.text) → SETUP_SEED_GOLDEN.parsed (join.test.ts)
 */
export function parseSetupSeed(text: string): SetupSeed | null {
	const rows = text.split('\n').map((l) => l.replace(/\r$/, ''));
	const header = seedHeader(jsonObject(rows[0] ?? ''));
	if (!header) return null;
	const lines = rows.slice(1).flatMap((row) => {
		const line = row.trim() ? seedLine(jsonObject(row)) : null;
		return line ? [line] : [];
	});
	return { header, lines };
}

/**
 * Left by the setup program between using the join code and storing this device's pairing in Obsidian (it
 * replaces `JOIN_FILE`, and holds no code): `{"server":"…","vault":"…","vaultName":"…","deviceId":"…"}`. The setup program deletes
 * it once the pairing is stored and the vault registered. A plugin that finds it and has no pairing tells the
 * person to run the setup program again, which finishes the join without using a new code.
 */
export const SETUP_PENDING_FILE = '.oxidian/setup-pending.json';

/** What `SETUP_PENDING_FILE` holds. */
export interface SetupPending {
	server: string;
	vault: string;
	/** The vault's name, for messages. */
	vaultName?: string;
	/** The device the setup program joined as (absent in files from before it wrote it). */
	deviceId?: string;
}

/** @description Reads `SETUP_PENDING_FILE`, or null when it can't be read (its presence alone still means something). */
export function parseSetupPending(text: string): SetupPending | null {
	const raw = jsonObject(text);
	if (!raw || !isText(raw.server) || !isText(raw.vault)) return null;
	return {
		server: raw.server,
		vault: raw.vault,
		...(isText(raw.vaultName) ? { vaultName: raw.vaultName } : {}),
		...(isText(raw.deviceId) ? { deviceId: raw.deviceId } : {})
	};
}

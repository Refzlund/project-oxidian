export const PROTOCOL_VERSION = 1;

/** Oxidian's own plugin id: its code lives in `<config>/plugins/project-oxidian/`. */
export const OXIDIAN_PLUGIN_ID = 'project-oxidian';

/**
 * The protocol a build of Oxidian speaks, read from its `manifest.json` text (the `oxidianProtocol` field, kept
 * equal to `PROTOCOL_VERSION` by a test in the plugin). A server answers only a client that speaks its own protocol,
 * so a device checks this before it puts a synced build of Oxidian in place.
 *
 * @param manifestText - the manifest file's text, as synced.
 * @returns the declared protocol; 1 when the field is missing (every build before the field existed spoke 1); null
 *   when the text isn't a manifest at all (not JSON, not an object, or a field that isn't a whole number).
 */
export function manifestProtocol(manifestText: string): number | null {
	let manifest: unknown;
	try {
		manifest = JSON.parse(manifestText);
	} catch {
		// RECOVER: an unreadable manifest is answered as "can't tell" (null); the caller holds that build back.
		return null;
	}
	if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return null;
	const declared = (manifest as { oxidianProtocol?: unknown }).oxidianProtocol;
	if (declared === undefined) return 1;
	return Number.isInteger(declared) ? (declared as number) : null;
}
/** Text sent as a socket ping; the server answers with PONG without waking. */
export const PING = 'ping';
export const PONG = 'pong';

/**
 * The newest server release this code knows. The server reports its own in /api/health; when it's older than the
 * plugin's, the plugin offers "Server update available". Copied from server/package.json by scripts/versions.ts: raise it with a changeset, never by hand.
 */
export const SERVER_VERSION = '0.11.26';

/**
 * The first release of the plugin that applies a join file's choices (`JoinChoices`: joining by itself with the
 * name typed in the setup program, and what the device keeps). A ready vault runs the vault's OWN synced copy of
 * the plugin, so the server offers the setup program those choices (`/join/…/folders`) only when that copy is at
 * least this; otherwise it answers `plugin-too-old`. Keep it at or below `plugin/manifest.json` (a plugin test checks).
 */
export const JOIN_CHOICES_PLUGIN = '0.1.1';

/**
 * The first server release the setup program may join and download a vault through before Obsidian opens: it has
 * `POST notes/texts` (`NoteTextsRequest`) and answers a repeated claim by the same device key with the same ids.
 * The setup program reads `/api/health`'s `version` and, for an older server, joins as before (on first start).
 */
export const SETUP_SYNC_SERVER = '0.1.33';

/**
 * The first plugin release that imports the setup program's file list (`.oxidian/setup-seed.jsonl`) on its first
 * start, and fetches a note's server state before merging a disk edit into a note it never loaded. The setup
 * program downloads a vault only when the ready vault's own copy of Oxidian is at least this; otherwise it joins
 * as before. Keep it at or below `plugin/manifest.json`: plugin/src/features/sync/join-file.test.ts checks it.
 */
export const SETUP_SYNC_PLUGIN = '0.2.1';

/**
 * The oldest release of the Windows setup program that is fit for use: 0.2.0 can close while a list of files is
 * scrolled. A server lists no files for an older one, which then offers the folders only (`outdatedSetup`). It also
 * names this release in `/info` (`JoinInfo.setupOldest`): a setup program after 0.2.0 that is older says so.
 *
 * → KEY: before raising it past 0.2.1, publish that setup release. The server is released by itself and the setup
 *   program by hand, so until then the join page hands out the very program that asks to be downloaded again.
 */
export const SETUP_OLDEST = '0.2.1';

/** Whether release `a` is older than `b` (both "major.minor.patch"). */
export function olderVersion(a: string, b: string): boolean {
	const x = a.split('.').map(Number);
	const y = b.split('.').map(Number);
	for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
	return false;
}

/** A build a device may report and be compared by: one to three whole numbers joined by dots ("0.2.0"). */
const BUILD = /^\d{1,9}(\.\d{1,9}){0,2}$/;

/**
 * @description Whether a device's reported build is `min` or later. A device that reported nothing, or a build
 *   that isn't numbered (a development build such as "0.2.0-dev"), counts as older: it can't be shown to keep
 *   what `min` added.
 * @param build - what the device reported at its last sign-in, or null when it never did
 * @param min - the oldest build that qualifies, "major.minor.patch"
 * @example buildAtLeast('0.2.1', '0.2.0') // true
 * @example buildAtLeast(null, '0.2.0') // false
 */
export function buildAtLeast(build: string | null | undefined, min: string): boolean {
	return !!build && BUILD.test(build) && !olderVersion(build, min);
}

/** Whether a text is a build `buildAtLeast` can compare (for a request naming the oldest build it asks about). */
export const isBuild = (text: string): boolean => BUILD.test(text);

/**
 * @description Whether a request comes from a setup program older than `SETUP_OLDEST`, which names itself and its
 *   release in every request. Any other asker, and a release that can't be read, is not.
 * @param userAgent - the request's `user-agent`, or null when it has none
 * @example outdatedSetup('oxidian-setup/0.2.0') // true
 */
export function outdatedSetup(userAgent: string | null): boolean {
	const release = /^oxidian-setup\/(\d{1,9}\.\d{1,9}\.\d{1,9})$/.exec(userAgent ?? '')?.[1];
	return !!release && olderVersion(release, SETUP_OLDEST);
}

/** The public repository Cloudflare's "Deploy to Cloudflare" button copies the server from. */
export const SERVER_REPO = 'Refzlund/project-oxidian-server';
export const DEPLOY_URL = `https://deploy.workers.cloudflare.com/?url=https://github.com/${SERVER_REPO}`;

/** The Windows setup program's file name in the server repository's releases (the join page hands it out). */
export const INSTALLER_ASSET = 'oxidian-setup.exe';
/** Where the companion app's APK is released; `releases/latest/download/oxidian-companion.apk` is the newest. */
export const COMPANION_REPO = 'Refzlund/oxidian-companion';
export const COMPANION_APK_URL = `https://github.com/${COMPANION_REPO}/releases/latest/download/oxidian-companion.apk`;

export * from './limits';
export * from './errors';
export * from './error-place';
export * from './types';
export * from './encoding';
export * from './schemas';
export * from './answers';
export * from './frames';
export * from './auth';
export * from './relay';
export * from './join';
export * from './awareness';
export * from './agents';
export * from './agent-tools';
export * from './agent-text';

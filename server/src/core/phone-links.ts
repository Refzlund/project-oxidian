import { SyncError, type InviteKind, type Principal } from '@oxidian/protocol';
import type { Reader } from './access';
import type { People } from './people';

/*
	──────────────────────────────
	      A phone's join links
	──────────────────────────────
	What a phone (a widget key) may do with join links, beyond what `People.invite` allows any device: make one only
	right after its person passed the phone's identity check (the step-up, which the Worker checks: http/step-up.ts),
	and download the vault with an unused device code of its own person's before the vault's Obsidian joins with
	that code ("presync", for installing a vault from the phone).

	→ KEY: a phone's key must not become full access when it leaks. Its invites need the step-up, which the key
	  alone can't give, each step-up works once (its `at` must be newer than the last accepted), and every device or
	  person link it makes is told to its person's other devices (vault.ts).
	→ NOTE: folders no longer limit what a phone's key reads (server 0.1.36+); `devices.folders` is read here only to
	  keep a phone's `widget` invite from naming folders its own key was never given.
*/

/**
 * @description A folder path as the folder subset check compares it: no leading or trailing slashes, lower case.
 *   The vault root becomes ''.
 * @param folder - a folder as a device sent or stored it
 * @example normalFolder('/Calendar/Work/') // 'calendar/work'
 */
export function normalFolder(folder: string): string {
	return folder.replace(/^\/+|\/+$/g, '').toLowerCase();
}

/**
 * @description Whether every folder in `asked` lies within one of `own`, compared as `normalFolder` writes them: the
 *   same folder, or one inside it at any depth. The vault root ('' or '/') covers every folder. A folder with an
 *   empty, `.` or `..` part is never covered (`a/../b` must not pass as inside `a`), and such an own folder covers
 *   nothing.
 * @param own - the folders the phone's own key holds
 * @param asked - the folders the new phone's invite would carry; none is always covered
 * @example foldersCovered(['Calendar'], ['calendar/Work/']) // true
 * @example foldersCovered(['Calendar'], ['Calendars']) // false
 */
export function foldersCovered(own: readonly string[], asked: readonly string[]): boolean {
	const plain = (folder: string) => folder === '' || folder.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
	const mine = own.map(normalFolder).filter(plain);
	return asked.map(normalFolder).every((folder) => plain(folder) && mine.some((root) => root === '' || folder === root || folder.startsWith(`${root}/`)));
}

/**
 * @description The folders a phone's key holds, from `devices.folders` (a JSON list the server wrote, or null for a
 *   key paired before folders were stored, which held none).
 * @param stored - the column's value
 * @throws SyntaxError when the column holds something other than JSON (the server never writes that)
 */
export function storedFolders(stored: string | null): string[] {
	const parsed: unknown = stored === null ? [] : JSON.parse(stored);
	return Array.isArray(parsed) ? parsed.filter((f): f is string => typeof f === 'string') : [];
}

/**
 * @description The rules a phone's invite must pass besides `People.invite`'s, which apply to every caller.
 * @param kind - the invite's kind
 * @param stepUp - the `at` of the request's step-up, only when the Worker checked its signature against this phone's
 *   registered key (router.ts); anything but a number, an older Worker's missing argument included, is no step-up
 * @param lastAt - the `at` of the last step-up this phone's invites were accepted with (`devices.step_up_at`), or
 *   null before its first. Each must be newer than the last, so a step-up sent again (replayed) is refused; the
 *   caller records the new one in the invite's transaction (`People.spendStepUp`)
 * @param own - the folders the phone's own key holds (`storedFolders`)
 * @param asked - the folders the request names (`InviteRequest.folders`, checked by the Worker; anything but a
 *   list counts as none)
 * @returns the step-up's `at`, to record
 * @throws SyncError('forbidden') without a passed step-up, with one no newer than the last, or for a `widget`
 *   invite naming a folder `own` doesn't cover
 */
export function checkPhoneInvite(kind: InviteKind, stepUp: unknown, lastAt: number | null, own: readonly string[], asked: unknown): number {
	if (typeof stepUp !== 'number') throw new SyncError('forbidden');
	if (lastAt !== null && stepUp <= lastAt) throw new SyncError('forbidden');
	const folders = Array.isArray(asked) ? asked.filter((f): f is string => typeof f === 'string') : [];
	if (kind === 'widget' && !foldersCovered(own, folders)) throw new SyncError('forbidden');
	return stepUp;
}

/**
 * How long after a phone joins its step-up key may be registered without its person being told. The app registers it
 * right after pairing. Later, it may be a phone that couldn't make one sooner (no screen lock, or paired before step-up
 * keys), or someone holding the phone's leaked key, and the first key registered is the one that counts.
 */
export const QUIET_STEP_UP_KEY_MS = 10 * 60_000;

/**
 * @description Whether a step-up key registered now is told to its person's other devices (a 'step-up-key' notice):
 *   more than `QUIET_STEP_UP_KEY_MS` after the device joined.
 * @param joined - when the device joined (`devices.created`), ms
 * @param now - the vault's clock, ms
 */
export function lateStepUpKey(joined: number, now: number): boolean {
	return now - joined > QUIET_STEP_UP_KEY_MS;
}

/**
 * @description Who a presync read is made as: the calling phone's person, as any full device of theirs reads,
 *   once the code shows the download is for a device of that person. The code is only read, never used up: the
 *   vault's Obsidian joins with it afterwards.
 * @param people - the vault's people
 * @param p - the caller
 * @param code - the join code the phone made for the vault it is installing
 * @returns the reader to pass to the ordinary read paths (snapshot, note texts, chunks)
 * @throws SyncError('forbidden') for a full device, which reads through the ordinary routes; 'invite-used' unless the
 *   code is an unused, unexpired `device` code for the caller's own person whose maker wasn't removed
 */
export function presyncReader(people: People, p: Principal, code: unknown): Reader {
	const reader = people.authorize(p);
	if (!people.limited(p.device)) throw new SyncError('forbidden');
	if (typeof code !== 'string' || people.deviceCodePerson(code) !== reader.person) throw new SyncError('invite-used');
	return reader;
}

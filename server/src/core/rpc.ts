import { isErrorCode, SyncError, type ErrorCode, type Principal } from '@oxidian/protocol';
import type { BaseToRead } from './files';
import type { VaultCore } from './vault';

/** The vault methods the Worker may call. Anything else is refused, so the RPC surface is this list. */
export const RPC_METHODS = [
	'setup',
	'claim',
	'deviceKey',
	'removal',
	'invite',
	'invitePreview',
	'openInvites',
	'cancelInvite',
	'peekInvite',
	'joinPluginFile',
	'joinFolders',
	'signedIn',
	'setRecovery',
	'recovery',
	'cancelRecovery',
	'notices',
	'seeNotices',
	'requireAdmin',
	'listPeople',
	'setColor',
	'noteHold',
	'setNoteHold',
	'fileBuilds',
	'revokeDevice',
	'removePerson',
	'missing',
	'chunkPresent',
	'canReadChunk',
	'commit',
	'mark',
	'changes',
	'snapshot',
	'file',
	'noteState',
	'noteUpdate',
	'noteLayout',
	'noteRetired',
	'proposeLayout',
	'rules',
	'setRules',
	'release',
	'heldFiles',
	'pathSettings',
	'setPathSetting',
	'sharingTree',
	'noteHeads',
	'noteTexts',
	'subscribe',
	'subscription',
	'unsubscribe',
	'setPushToken',
	'widgetCommand',
	'versions',
	'deletedFiles',
	'noteVersions',
	'noteVersion',
	'restoreNote',
	'usage',
	'findNotes',
	'device',
	'unpair',
	'reportReminders',
	'reminderStatus',
	'setBaseFacts',
	'stepUpKey',
	'setStepUpKey',
	'presyncSnapshot',
	'presyncNoteTexts',
	'presyncCanReadChunk',
	'bundleChunks',
	'presyncBundleChunks'
] as const;

export type RpcMethod = (typeof RPC_METHODS)[number];

/** Before sign-in (no principal), and what a widget app's limited key may call. Everything else needs a full device. */
const OPEN = new Set<string>(['setup', 'claim', 'deviceKey', 'removal', 'peekInvite', 'joinPluginFile', 'joinFolders', 'signedIn']);
// Reading through its subscriptions and find-notes (whatever its person may, as on any device), its own device,
// widget commands, its push token and its reminder report, and removing itself. No snapshot, log or socket talk:
// the phone fetches only what its calendar, widgets and chosen notes need.
// Installing a vault from the phone: join links, each behind the phone's step-up key (phone-links.ts), and the
// vault's files read with an unused device code of its person's before that vault's Obsidian joins with it.
const WIDGET = new Set<string>([
	'subscribe',
	'subscription',
	'unsubscribe',
	'setPushToken',
	'widgetCommand',
	'findNotes',
	'device',
	'unpair',
	'reportReminders',
	'invite',
	'invitePreview',
	'stepUpKey',
	'setStepUpKey',
	'presyncSnapshot',
	'presyncNoteTexts',
	'presyncCanReadChunk',
	'presyncBundleChunks'
]);
/**
 * The Worker's own upkeep, called with no principal and never on a device's behalf: storing the facts of bases
 * stored before the server read them (router `answerReadingBases`). Reachable only through the Worker, as every
 * method here is; what a device's request may do is decided by the route that calls them.
 */
const INTERNAL = new Set<string>(['setBaseFacts']);
/** Answers that carry the bases due for reading (`bases`), so the Worker reads them without asking separately. */
const CARRY_BASES = new Set<string>(['subscribe', 'subscription']);
/**
 * `detail`: what a refusal carries besides its code (`changed`: the current values). `bases`: on a subscription
 * answer, bases whose facts the Worker should read and store (`setBaseFacts`); for the Worker alone, never sent
 * on to a device (it names files the device may not see).
 */
export type RpcReply = { ok: true; value: unknown; bases?: BaseToRead[] } | { ok: false; code: ErrorCode; detail?: unknown };

/** Errors don't keep their class across a Durable Object call, so replies carry the code instead. */
export function callCore(core: VaultCore, method: string, args: unknown[]): RpcReply {
	if (!(RPC_METHODS as readonly string[]).includes(method)) return { ok: false, code: 'bad-request' };
	try {
		core.meter.request();
		core.tick();
		if (!OPEN.has(method) && !WIDGET.has(method) && !INTERNAL.has(method)) core.requireFull(args[0] as Principal);
		const vault = (args[0] as Partial<Principal> | undefined)?.vault;
		if (typeof vault === 'string') core.rememberVault(vault);
		const fn = (core as unknown as Record<string, (...a: unknown[]) => unknown>)[method];
		const value = fn.apply(core, args) ?? null;
		// Asked on every answer, free once none are left (the vault stops looking): so an app that only ever asks
		// for changes since still gets bases stored before the server read them.
		const bases = CARRY_BASES.has(method) ? core.basesToRead() : [];
		return bases.length ? { ok: true, value, bases } : { ok: true, value };
	} catch (e) {
		// Only `changed` sends its detail on: other details are for the server's own log, never the device.
		if (e instanceof SyncError) return e.code === 'changed' ? { ok: false, code: e.code, detail: e.detail } : { ok: false, code: e.code };
		if (e instanceof Error && isErrorCode(e.message)) return { ok: false, code: e.message };
		console.error('vault call failed', method, e);
		return { ok: false, code: 'bad-request' };
	} finally {
		// What the call changed for subscriptions goes out now, also when it threw after saving something.
		try {
			core.deliverSubs();
		} catch (e) {
			// REPORT: a bug; the call's own reply stands, and the next request's tick sends what's still waiting.
			console.error('delivering subscription changes failed', method, e);
		}
	}
}

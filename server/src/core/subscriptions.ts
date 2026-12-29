import { dependsOnTime, formulaValues, matchesLenient, matchesOrError, parseFilter, skippedLeaves, WorkBudget, type EvalContext, type FilterAst, type FilterFile } from '@oxidian/filters';
import { EMPTY_FACTS, SyncError, type Level, type SubscriptionItem, type SubscriptionSpec } from '@oxidian/protocol';
import { PROP } from '@oxidian/calendar';
import type { Reader } from './access';
import { aliasesOf, propIn, type LocationNote, type Place } from './locations';
import { storedBaseFacts } from './base-facts';
import { factsOf, lastPart, lenientFactsOf, lenientFile, ReaderVault, storedNames, VaultNames, type LenientFacts } from './filter-vault';
import { getFile, type FileRow } from './rows';
import type { Sql } from './sql';
import { textHash } from './text-hash';

/** Notes up to this size can send their text with a subscription (a to-do list for a widget). */
export const SUB_TEXT_MAX = 64 * 1024;
/** Ink notes (`Ink: true`, a day's handwriting) send their text up to this size, the most a day may hold. */
export const INK_TEXT_MAX = 256 * 1024;
/**
 * An answer is sent in pages of about this much JSON: the first with the subscription, the rest by `cursor`.
 * Under the socket's 1 MB message limit, and small enough for a phone on a slow line.
 */
export const PAGE_BYTES = 900 * 1024;
export const SUBS_PER_DEVICE = 50;
/** Removals kept per subscription for changes-since answers; past this the oldest go, and `floor` rises. */
export const REMOVED_KEEP = 2000;
/**
 * The work (the filters package's units, @oxidian/filters `WorkBudget`) the lenient subscriptions of one person
 * may do together in one batch over the whole vault (a registration, a midnight, a base that changed). Past it,
 * their leaves are unsure for the files left, which they then show and list in `skipped`. A unit took from about
 * 50 ns to about 1 µs in measurements on a laptop, by the kind of step and how busy the machine was.
 */
export const BATCH_WORK = 5_000_000;
/**
 * What looking at one file counts for in `tick`, in the same units, by whatever filter: its row, its facts and who
 * sees it cost time that no budget counts, and a strict filter has no budget. Measured: 25 µs, and a unit 0.1 µs.
 * → NOTE: that is a look which changes little. A note that enters or leaves the view took another 35 to 45 µs.
 */
const LOOK_WORK = 250;
/**
 * As BATCH_WORK, for the batch of one changed file (every edit anyone makes): one person's subscriptions together.
 * At the slowest unit measured, a quarter of a second for each person, at most, every time a file changes.
 */
export const TOUCH_WORK = 250_000;
/**
 * The longest note text, in bytes of UTF-8, given a `textHash`. Hashing costs by the byte (text-hash.ts): a million
 * took from about 15 to 150 ms in measurements, by how busy the machine was, and a million characters can be three
 * million bytes. Worked out once each time the note is logged (`hashOf`), not at every live edit.
 */
export const TEXT_HASH_MAX = 1_000_000;
/**
 * Notes whose `textHash` is kept from batch to batch (`hashOf`), a few hundred bytes each: past it they're all
 * worked out again as they're next asked for.
 */
const TEXT_HASHES_KEPT = 20_000;

/**
 * How long after a name a filter asked for changed its subscription is looked at again: names change in bursts
 * (a folder moved, a vault sent for the first time), and each look reads the row of every file.
 */
export const NAMES_WAIT_MS = 60_000;
/** As NAMES_WAIT_MS, for a subscription whose notes link to more names than are kept: any name's change may be one of them. */
export const LINKS_WAIT_ALL_MS = 10 * 60_000;
/** As LINKS_WAIT_ALL_MS, where the names come from elsewhere, so that every note must be worked out again. */
export const NAMES_WAIT_ALL_MS = 60 * 60_000;
/**
 * How far apart the first looks of subscriptions from before names were kept are: the first name that changes after
 * the server's update is news to all of them, and one after another would leave no time for anything else.
 */
export const FIRST_LOOKS_APART_MS = 5_000;
/** Names of each kind kept for a subscription (`keepNames`), a row each. */
export const NAMES_KEPT = 1000;
/**
 * Names that wait for a subscription's next look, a row each, written and deleted again; past it the look is at every
 * note. Far fewer than NAMES_KEPT: ten rows written cost more than looking at ten thousand notes does.
 */
export const NAMES_DUE = 10;

/*
	──────────────────────────────
	       What names lead to
	──────────────────────────────
	A link's answer changes when a file begins or ceases to go by its name, though the note holding the link stays
	as it is. So what was asked for is kept beside the notes a place passed through, in `sub_deps`. On an item's
	file id:

	    place:<name>   its place link asked for it (a note's name, or an alias)

	and on file id '', for the subscription as a whole, names in lower case:

	    link:<name>    a note's own links or properties hold the name, and its filter or formulas followed it:
	                   when it changes, only the notes that hold it are worked out again (`lookAtHolders`)
	    name:<name>    asked for by a note that doesn't hold it (the filter's own `link("Family")`, a link in another
	                   note): every note is worked out again
	    link:*, name:* more than NAMES_KEPT of them: any name may be one
	    names          they're kept: without this row, any name may be one of them
	    due:<name>     it changed, and the look `recheck_at` waits for is at the notes that hold it
	    due:*          … at every note

	→ KEY: a save changes no name. It looks up the note's own aliases, and only when what it says of itself changed.
	→ NOTE: an older server ignores these rows, and drops a subscription's when it registers it again. It doesn't add the
	  names of what it works out. So after a server was rolled back and brought forward, a note saved in between, or one whose link's
	  target changed in between, may keep its answer until the note itself is edited, or the view is registered again.
*/
const PLACE = 'place:';
const LINK = 'link:';
const NAME = 'name:';
const NAMES_KNOWN = 'names';
const DUE = 'due:';
const ANY = '*';

/** What a place link's target is kept as: the name of the note it may lead to, and all of it, which may be an alias. */
const placeKeys = (target: string): string[] => [PLACE + withoutMd(lastPart(target)), PLACE + target.toLowerCase()];
/** A file's name in lower case, without a note's `.md`. */
const withoutMd = (name: string) => name.toLowerCase().replace(/\.md$/, '');

/**
 * The file names a note's own links and properties may lead to, and its own, in lower case, as a filter asks for them
 * (ReaderVault's `asked`). Any text counts, since `file(Group)` follows one that isn't written as a link. A way of
 * writing a link that this misses costs work, not answers: its name is then kept as one the note doesn't hold.
 */
function namesHeld(row: FileRow): Set<string> {
	// Its own name too: `file.asLink()` asks for it.
	const held = new Set([lastPart(row.path).toLowerCase()]);
	const facts = factsOf(row) ?? EMPTY_FACTS;
	const add = (target: string) => {
		const name = lastPart(target.split(/[#|]/, 1)[0].trim()).toLowerCase();
		if (!name) return;
		for (const stored of [...storedNames(name), ...storedNames(`${name}.md`)]) held.add(stored);
	};
	const visit = (value: unknown): void => {
		if (typeof value === 'string') add(value.startsWith('[[') && value.endsWith(']]') ? value.slice(2, -2) : value);
		else if (typeof value === 'object' && value !== null) Object.values(value).forEach(visit);
	};
	[facts.links, facts.embeds, facts.properties].forEach(visit);
	return held;
}

/** A note's `textHash` as last worked out (`hashOf`). */
interface KeptHash {
	/** The `seq` of the note's latest log entry when it was (-1: none). */
	logged: number;
	/** `textHashMax` then: a hash worked out under another limit isn't reused. */
	max: number;
	/** The fingerprint; null for a text over `max` bytes. */
	hash: string | null;
}

interface SubRow {
	device_id: string;
	sub_id: string;
	person_id: string;
	spec: string;
	recheck_at: number | null;
	version: number;
	/** The oldest version a device may ask for changes since (`answer`'s `since`). */
	floor: number;
	/** The version whose changes were last recorded; apart from `version` after an older server bumped it. */
	stamped: number;
	/** A lenient subscription's skipped leaves so far (JSON list), those that failed at evaluation included. */
	skipped: string | null;
}

interface Compiled {
	row: SubRow;
	spec: SubscriptionSpec;
	ast: FilterAst;
	/** Its stored filter can't be read (a limit came later): what it held stays, and asking for it is refused, as registering it is. */
	unread: boolean;
	/** `spec.lenient`: matched with `matchesLenient`, and its answers carry `skipped`. */
	lenient: boolean;
	/** A lenient subscription's skipped leaves: those the parse skipped, then those that failed for some file. */
	skipped: string[];
	/** What `noteSkipped` was told last. */
	told?: readonly string[];
	/** The subscriber's minutes ahead of UTC at an instant, through the year (`offsetsOf`). */
	offsetAt: (instant: number) => number;
	/** The file `spec.base` named when last looked up (null: none the subscriber may see), for `touched`. */
	baseId: string | null;
	/** What it asked for in this batch, as `sub_deps` keeps it (`link:<name>`, `name:<name>`), until `keepNames`. */
	asked: Set<string>;
	/** At most how many names were written down for its next look (`lookLater`), as far as this server knows. */
	waiting: number;
}

export interface SubscriptionAnswer {
	id: string;
	version: number;
	items: SubscriptionItem[];
	/** More items follow: ask again with this cursor (it names this version; a newer one starts over). */
	cursor?: string;
	/**
	 * Present when this answer holds only what changed since that version: `items` were added or changed, and
	 * `removed` (file ids) left. Absent: `items` is the whole answer.
	 */
	since?: number;
	removed?: string[];
	/** A lenient subscription's skipped leaves (always present for one, maybe empty; never for a strict one). */
	skipped?: string[];
	/**
	 * A lenient subscription's count of the notes in its whole answer whose facts the server can't trust
	 * (`unreadIn`), as of this answer (always present for one, maybe 0; never for a strict one).
	 */
	unread?: number;
}

/** What changed in a subscription's answer, for a device listening on its socket. */
export interface SubscriptionChange {
	id: string;
	version: number;
	added: SubscriptionItem[];
	changed: SubscriptionItem[];
	removed: string[];
}

export interface SubscriptionPorts {
	/** What a person may do with a file (the same check as every read), on this device (a widget key sees less). */
	level(person: string, row: FileRow, device: string): Level;
	/** A note's current text. */
	text(fileId: string): string;
	now(): number;
	/** Whether a file is in a lane (lane-places.ts): it stands for one in the base, and isn't answered beside that. */
	inLane?(row: FileRow): boolean;
	/** Where the person sees the file (its owner's name added after a name clash); its stored path if not given. */
	path?(person: string, row: FileRow): string;
	/**
	 * Where a note's place link leads, for this person: the place (null when there's none they may read), the
	 * ids of the notes passed on the way, whose changes change the answer, and the link targets followed (`asked`).
	 * `locationProps`: the subscription's names for the place property (`Location` alone when absent). `found`:
	 * what this batch's links led to so far, for the port to fill.
	 */
	linked?(
		person: string,
		row: FileRow,
		properties: Record<string, unknown>,
		locationProps: readonly string[] | undefined,
		found: Map<string, LocationNote | null>
	): { place: Place | null; via: string[]; asked: string[] };
}

/** A `SubscriptionChange` while it's gathered: by file id, as one request may change thousands. */
interface Gathered {
	id: string;
	version: number;
	added: Map<string, SubscriptionItem>;
	changed: Map<string, SubscriptionItem>;
	removed: Set<string>;
}

/** Notes in `change` what became of one file in this request: its latest state alone, however often it changed. */
function latest(change: Gathered, what: 'added' | 'changed', item: SubscriptionItem): void;
function latest(change: Gathered, what: 'removed', fileId: string): void;
function latest(change: Gathered, what: 'added' | 'changed' | 'removed', of: SubscriptionItem | string): void {
	const id = typeof of === 'string' ? of : of.fileId;
	// One added in this request is new to the device, whatever changed about it after.
	const isNew = what === 'added' || (what === 'changed' && change.added.has(id));
	change.added.delete(id);
	change.changed.delete(id);
	change.removed.delete(id);
	if (typeof of === 'string') change.removed.add(of);
	else (isNew ? change.added : change.changed).set(id, of);
}

/** An item of the visible part of an answer (`Subscriptions.window`). */
interface Shown {
	item: SubscriptionItem;
	sig: string;
	size: number;
}

/** What a look at many files leaves to its end (`Subscriptions.atMany`). */
interface ManyFiles {
	/** What a limited answer showed before its first change; null until then, and for one without a limit. */
	shown: Shown[] | null;
	/** Whether it has its new version, which all it changes share. */
	bumped: boolean;
}

/**
 * Standing questions: "every file matching this filter, now and whenever it changes". Each subscription keeps the
 * files it matches (with a signature of the data it sends), so every change to a file is checked against each
 * subscription once: added, changed (its data changed) or removed (no longer matching, deleted, or hidden from
 * the subscriber). Filters with `today()` are checked again at the subscriber's midnight.
 *
 * → NOTE: a lenient filter may read other files (a link's file, `file()`, its base). A change to its base works the
 *   subscription out again, and so, a little later, does a change to which file a name it asked for leads to
 *   (`renamed`). A change to what is IN any other file it read is seen when the matched file itself changes, at
 *   the next midnight recheck (a filter with a formula or `today()`), or when the device subscribes again.
 */
export class Subscriptions {
	private compiled = new Map<string, Compiled>();
	private loaded = false;
	/** Removals kept per subscription (`REMOVED_KEEP`); a test may lower it to reach the pruning. */
	removedKeep = REMOVED_KEEP;
	/** Changes waiting to be delivered once the current request's transaction is done. */
	private readonly pending = new Map<string, Gathered>();
	/**
	 * The vault as each subscriber sees it (filter-vault.ts), each base's formulas, the work each lenient
	 * subscription may still do, the notes' text hashes, and the files read, for the batch of evaluations under way:
	 * emptied as each batch starts (`freshBatch`), since files change between batches.
	 */
	private names: VaultNames | null = null;
	private readonly vaults = new Map<string, ReaderVault>();
	private readonly formulas = new Map<string, Record<string, unknown> | undefined>();
	private readonly budgets = new Map<string, WorkBudget>();
	/**
	 * Every subscription's names are known to be kept (NAMES_KNOWN), so none is asked for any more: only one from before they were kept lacks
	 * them, and a new one has them as it's registered.
	 */
	private namesAreKept = false;
	/** Each note's `textHash` looked up in this batch, by file id; null past `textHashMax`. */
	private readonly hashes = new Map<string, string | null>();
	/** The files lenient filters read in this batch, by file id and the path its reader sees (`lenientFileOf`). */
	private readonly files = new Map<string, FilterFile>();
	/** The notes place links led to in this batch (`SubscriptionPorts.linked`). */
	private readonly places = new Map<string, LocationNote | null>();
	/** Every live file, for a batch that works subscriptions out over the whole vault (`recheckAll`). */
	private live: FileRow[] | null = null;
	/** The file names asked for by the evaluation under way. */
	private readonly asking = new Set<string>();
	/** Whether the evaluations under way go over the whole vault (`batchWork`) or one changed file (`touchWork`). */
	private wide = false;
	/** The work one person's lenient subscriptions may do together in a batch (BATCH_WORK, TOUCH_WORK); a test may lower them. */
	batchWork = BATCH_WORK;
	touchWork = TOUCH_WORK;
	/** Names of each kind kept per subscription (NAMES_KEPT); a test may lower it. */
	namesKept = NAMES_KEPT;
	/** The longest note text given a `textHash` (TEXT_HASH_MAX); a test may lower it. */
	textHashMax = TEXT_HASH_MAX;
	/** Each note's `textHash` as of its latest log entry, by file id: kept from batch to batch (`hashOf`). */
	private readonly loggedHashes = new Map<string, KeptHash>();

	constructor(
		private readonly sql: Sql,
		private readonly ports: SubscriptionPorts
	) {}

	/** Registers (or replaces) one of a device's subscriptions and returns its first answer. */
	register(reader: Reader, device: string, spec: SubscriptionSpec): SubscriptionAnswer {
		this.freshBatch();
		const parsed = parseFilter(spec.filter, 'subscription', { lenient: spec.lenient === true });
		if (!parsed.ok) throw new SyncError('bad-request', undefined, parsed.error);
		const existing = this.sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM subscriptions WHERE device_id = ? AND sub_id != ?', device, spec.id)[0].n;
		if (existing >= SUBS_PER_DEVICE) throw new SyncError('too-large');
		if (spec.zone && zoneOffsetAt(spec.zone, 0) === null) throw new SyncError('bad-request', undefined, { error: `unknown time zone ${spec.zone}` });
		const recheck = nextByDate({ ast: parsed.value, spec, unread: false }, this.ports.now());
		this.sql.tx(() => {
			const old = this.sql.all<{ version: number }>('SELECT version FROM subscriptions WHERE device_id = ? AND sub_id = ?', device, spec.id)[0];
			this.sql.run('DELETE FROM sub_items WHERE device_id = ? AND sub_id = ?', device, spec.id);
			this.sql.run('DELETE FROM sub_deps WHERE device_id = ? AND sub_id = ?', device, spec.id);
			this.sql.run(
				`INSERT INTO subscriptions (device_id, sub_id, person_id, spec, recheck_at, version, floor, stamped, skipped) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
				 ON CONFLICT (device_id, sub_id) DO UPDATE SET person_id = excluded.person_id, spec = excluded.spec,
				 recheck_at = excluded.recheck_at, version = excluded.version, floor = excluded.floor, stamped = excluded.stamped,
				 skipped = NULL`,
				device,
				spec.id,
				reader.person,
				JSON.stringify(spec),
				recheck,
				(old?.version ?? 0) + 1,
				// Worked out afresh: changes since an older version can't be told apart from the new answer.
				(old?.version ?? 0) + 1,
				(old?.version ?? 0) + 1
			);
			this.sql.run('DELETE FROM sub_removed WHERE device_id = ? AND sub_id = ?', device, spec.id);
			this.compiled.delete(key(device, spec.id));
			const sub = this.load(device, spec.id)!;
			this.wide = true;
			try {
				for (const row of this.sql.all<FileRow>("SELECT * FROM files WHERE deleted = 0 AND scope = 'vault' OR (deleted = 0 AND owner = ?)", reader.person)) {
					const found = this.evaluate(sub, row);
					if (found) this.store(sub, row.file_id, found.item, found.via);
				}
				this.keepNames(sub, true);
			} finally {
				this.wide = false;
			}
		});
		return this.answer(reader, device, spec.id);
	}

	unregister(device: string, subId: string): void {
		this.sql.run('DELETE FROM sub_items WHERE device_id = ? AND sub_id = ?', device, subId);
		this.sql.run('DELETE FROM sub_deps WHERE device_id = ? AND sub_id = ?', device, subId);
		this.sql.run('DELETE FROM sub_removed WHERE device_id = ? AND sub_id = ?', device, subId);
		this.sql.run('DELETE FROM subscriptions WHERE device_id = ? AND sub_id = ?', device, subId);
		this.compiled.delete(key(device, subId));
	}

	/** A device that's revoked, or whose person is removed, stops asking. */
	dropDevices(where: { device?: string; person?: string }): void {
		const rows = where.device
			? this.sql.all<SubRow>('SELECT * FROM subscriptions WHERE device_id = ?', where.device)
			: this.sql.all<SubRow>('SELECT * FROM subscriptions WHERE person_id = ?', where.person ?? '');
		for (const r of rows) this.unregister(r.device_id, r.sub_id);
	}

	/**
	 * The current answer, sorted and limited, from the files it matches: one page of it, from `cursor` (a page's
	 * `cursor`, which names the version it belongs to: one from an older version is refused with `conflict`, and
	 * the device starts over).
	 */
	answer(reader: Reader, device: string, subId: string, cursor?: string, since?: number): SubscriptionAnswer {
		const sub = this.load(device, subId);
		if (!sub || sub.row.person_id !== reader.person) throw new SyncError('not-found');
		if (sub.unread) throw new SyncError('bad-request');
		if (since !== undefined && !cursor) {
			const changes = this.changesSince(sub, since);
			if (changes) return changes;
		}
		let from = 0;
		if (cursor) {
			const m = /^(\d{1,12})\.(\d{1,9})$/.exec(cursor);
			if (!m) throw new SyncError('bad-request');
			if (Number(m[1]) !== sub.row.version) throw new SyncError('conflict');
			from = Number(m[2]);
		}
		const all = this.window(sub);
		const items: SubscriptionItem[] = [];
		let bytes = 0;
		let at = from;
		for (; at < all.length; at++) {
			const size = all[at].size;
			// Always at least one item, so a page never comes back empty while items remain.
			if (items.length && bytes + size > PAGE_BYTES) break;
			items.push(all[at].item);
			bytes += size;
		}
		const answer: SubscriptionAnswer = { id: subId, version: sub.row.version, items };
		if (at < all.length) answer.cursor = `${sub.row.version}.${at}`;
		if (sub.lenient) {
			answer.skipped = [...sub.skipped];
			answer.unread = this.unreadIn(sub, sub.spec.limit ? new Set(all.map((x) => x.item.fileId)) : null);
		}
		return answer;
	}

	/**
	 * Only what changed since `since`, or null when that can't be answered and the whole answer is due: a version
	 * from before this subscription's `floor` (registered again, removals pruned, or before changes were
	 * recorded) or after its current one; a sorted or limited answer (a change moves others in or out of view);
	 * or more changes than fit one page.
	 */
	private changesSince(sub: Compiled, since: number): SubscriptionAnswer | null {
		const { row, spec } = sub;
		if (!Number.isInteger(since) || since < row.floor || since > row.version || spec.sort || spec.limit) return null;
		// An older server bumped it without recording what changed (a rollback, then this one again).
		if (row.stamped !== row.version) return null;
		const answer: SubscriptionAnswer = { id: row.sub_id, version: row.version, since, items: [], removed: [] };
		if (sub.lenient) {
			answer.skipped = [...sub.skipped];
			// Of the whole answer, not of what changed: a note read again may change no item, and the count still moves.
			answer.unread = this.unreadIn(sub, null);
		}
		if (since === row.version) return answer;
		let bytes = 0;
		for (const r of this.sql.all<{ item: string }>('SELECT item FROM sub_items WHERE device_id = ? AND sub_id = ? AND ver > ?', row.device_id, row.sub_id, since)) {
			bytes += r.item.length;
			if (bytes > PAGE_BYTES) return null;
			answer.items.push(JSON.parse(r.item) as SubscriptionItem);
		}
		answer.removed = this.sql
			.all<{ file_id: string }>('SELECT file_id FROM sub_removed WHERE device_id = ? AND sub_id = ? AND ver > ?', row.device_id, row.sub_id, since)
			.map((r) => r.file_id);
		return answer;
	}

	/**
	 * A file changed (content, facts, path, deletion, or who may see it): every subscription looks at it once, and
	 * so does every item whose linked location passes through it. A lenient subscription whose base it is (or
	 * was) is worked out again over every file: the base's formulas and `this` can move any answer.
	 */
	touched(fileId: string): void {
		this.freshBatch();
		const row = getFile(this.sql, fileId);
		for (const sub of this.all()) {
			if (this.isBaseOf(sub, fileId, row)) this.recheckAll(sub);
			else this.look(sub, fileId, row);
		}
		const dependents = this.sql.all<{ device_id: string; sub_id: string; file_id: string }>(
			'SELECT DISTINCT device_id, sub_id, file_id FROM sub_deps WHERE dep_id = ? AND file_id != ?',
			fileId,
			fileId
		);
		for (const d of dependents) {
			const sub = this.load(d.device_id, d.sub_id);
			if (sub) this.look(sub, d.file_id, getFile(this.sql, d.file_id));
		}
	}

	/**
	 * Which file a name leads to changed: a file was made, moved, renamed or deleted, or somebody begins or ceases to
	 * see it. Items whose place link asked for the name (or for one of the note's aliases) are looked at now; a
	 * subscription whose filter asked for it a little later, once for all the names that changed until then
	 * (`lookLater`).
	 * → KEY (security): a view is looked at only for a file its reader sees, or is just ceasing to see (`gone`), and then only by the
	 *   name they saw it under. An entry for `person` alone doesn't say that they see it (`Files.touchClashes`).
	 * @param paths - where the file is and was; none when only its aliases, or what its place reads, changed
	 * @param person - whom alone it changed for; null for all who see the file
	 * @param gone - `person` no longer sees it; `paths` is then where they last did
	 */
	renamed(fileId: string, paths: readonly string[], person: string | null, gone = false): void {
		const row = getFile(this.sql, fileId);
		if (!row) return;
		const names = [...new Set(paths.map((path) => lastPart(path).toLowerCase()))];
		const told = new Map<string, boolean>();
		const tells = (sub: Compiled): boolean => {
			const { person_id: who, device_id: device } = sub.row;
			if (person !== null && who !== person) return false;
			if (gone) return true;
			const k = key(device, who);
			if (!told.has(k)) told.set(k, this.ports.level(who, row, device) !== 'hidden');
			return told.get(k)!;
		};
		const of = (d: { device_id: string; sub_id: string }): Compiled | null => {
			const sub = this.load(d.device_id, d.sub_id);
			return sub && tells(sub) ? sub : null;
		};
		const having = (dep: string) => this.sql.all<{ device_id: string; sub_id: string; file_id: string }>('SELECT device_id, sub_id, file_id FROM sub_deps WHERE dep_id = ?', dep);

		// What places wait for is there at once.
		this.freshBatch();
		// (A place it was found for by an alias, as it had it then, goes by its id: `touched` looked at that.)
		const aliases = gone ? [] : aliasesOf(factsOf(row)?.properties ?? {}).map((alias) => alias.toLowerCase());
		const items = new Map<string, { device_id: string; sub_id: string; file_id: string }>();
		for (const place of new Set([...names.map(withoutMd), ...aliases])) for (const d of having(PLACE + place)) items.set(key(key(d.device_id, d.sub_id), d.file_id), d);
		for (const d of items.values()) {
			const sub = d.file_id === fileId ? null : of(d);
			if (sub) this.look(sub, d.file_id, getFile(this.sql, d.file_id));
		}

		if (!names.length) return;
		const later = (rows: { device_id: string; sub_id: string }[], due: string[], wait: number) => {
			for (const d of rows) {
				const sub = of(d);
				if (sub) this.lookLater(sub, due, wait);
			}
		};
		const unknown = this.namesAreKept ? [] : this.sql.all<{ device_id: string; sub_id: string }>(
			"SELECT device_id, sub_id FROM subscriptions s WHERE NOT EXISTS (SELECT 1 FROM sub_deps d WHERE d.device_id = s.device_id AND d.sub_id = s.sub_id AND d.file_id = '' AND d.dep_id = ?) ORDER BY rowid",
			NAMES_KNOWN
		);
		this.namesAreKept = !unknown.length;
		// Always in the same order, so that the next name that changes moves none of them forward.
		unknown.forEach((d, i) => later([d], [ANY], NAMES_WAIT_MS + i * FIRST_LOOKS_APART_MS));
		later(names.flatMap((name) => having(NAME + name)), [ANY], NAMES_WAIT_MS);
		// Whatever else the name is to one of these, it's a look at every note, and so waits the longest.
		const any = having(NAME + ANY);
		const every = new Set(any.map((d) => key(d.device_id, d.sub_id)));
		const holding = (dep: string) => having(dep).filter((d) => !every.has(key(d.device_id, d.sub_id)));
		later(any, [ANY], NAMES_WAIT_ALL_MS);
		for (const name of names) later(holding(LINK + name), [name], NAMES_WAIT_MS);
		later(holding(LINK + ANY), names, LINKS_WAIT_ALL_MS);
	}

	/**
	 * Has a subscription looked at again within `wait`: at the notes that hold the names in `due`, or at every one
	 * (ANY). The first change of a burst sets the time, and the others join it.
	 */
	private lookLater(sub: Compiled, due: string[], wait: number): void {
		const { device_id: device, sub_id: subId } = sub.row;
		if (sub.unread) {
			// A look finds nothing new for it until it can be read: each midnight sees whether it can.
			if (Number.isFinite(sub.waiting)) this.lookAtAllLater(sub, nextByDate(sub, this.ports.now())!);
			return;
		}
		for (const name of due) {
			// Past so many it will be a look at every note anyway (`tick`): no more of them are written.
			if (sub.waiting > NAMES_DUE && this.keeps(sub, DUE + ANY)) break;
			const last = name === ANY || ++sub.waiting > NAMES_DUE;
			if (last) sub.waiting = Number.POSITIVE_INFINITY;
			this.sql.run("INSERT OR IGNORE INTO sub_deps (device_id, sub_id, file_id, dep_id) VALUES (?, ?, '', ?)", device, subId, DUE + (last ? ANY : name));
		}
		const at = this.ports.now() + wait;
		this.sql.run('UPDATE subscriptions SET recheck_at = ? WHERE device_id = ? AND sub_id = ? AND (recheck_at IS NULL OR recheck_at > ?)', at, device, subId, at);
	}

	/**
	 * Subscriptions whose time has come: the midnight of a filter with dates, or some time after a name changed (`lookLater`).
	 * → KEY: every request waits for a tick, so one does no more than about `batchWork`, and at least one subscription.
	 *   It's counted, not timed: a Durable Object's clock stands still while it works.
	 */
	tick(): void {
		this.freshBatch();
		const now = this.ports.now();
		let spent = 0;
		for (const r of this.sql.all<SubRow>('SELECT * FROM subscriptions WHERE recheck_at IS NOT NULL AND recheck_at <= ? ORDER BY recheck_at', now)) {
			// The rest stay due, for the next tick, which `nextDue` asks for at once.
			if (spent >= this.batchWork) break;
			const sub = this.load(r.device_id, r.sub_id);
			if (!sub) continue;
			// Each has the work a registration has. Sharing it, the last would run out and answer what a new one wouldn't.
			this.budgets.clear();
			this.turn(sub, r.recheck_at!, now);
			// Either way it went through every file.
			spent += this.everyFile().length * LOOK_WORK;
			for (const { left } of this.budgets.values()) spent += this.batchWork - left;
		}
		this.live = null;
	}

	/**
	 * One subscription's turn in a tick. That its time has come is forgotten together with what the look stores, or not at all: a server
	 * that stops during it starts it again. One that fails leaves the subscription as it was, to be looked at as a whole in an hour,
	 * and the others have their turns.
	 */
	private turn(sub: Compiled, dueAt: number, now: number): void {
		const { device_id: device, sub_id: subId } = sub.row;
		const k = key(device, subId);
		const told = this.pending.get(k);
		const before = told && { ...told, added: new Map(told.added), changed: new Map(told.changed), removed: new Set(told.removed) };
		const { baseId } = sub;
		try {
			this.sql.tx(() => this.lookDue(sub, dueAt, now));
		} catch (e) {
			// REPORT: a bug with this one view; no request is to fail for it.
			console.error(`[oxidian-server] looking at standing view ${subId} again failed`, e);
			if (before) this.pending.set(k, before);
			else this.pending.delete(k);
			this.compiled.delete(k);
			const again = this.load(device, subId)!;
			again.baseId = baseId;
			this.lookAtAllLater(again, Math.min(now + NAMES_WAIT_ALL_MS, nextByDate(again, now) ?? Number.POSITIVE_INFINITY));
		}
	}

	/** What a subscription waited for until `dueAt`: a look at every file, or at the notes that hold the names that changed. */
	private lookDue(sub: Compiled, dueAt: number, now: number): void {
		const { device_id: device, sub_id: subId } = sub.row;
		sub.waiting = 0;
		this.sql.run('UPDATE subscriptions SET recheck_at = ? WHERE device_id = ? AND sub_id = ?', nextByDate(sub, now), device, subId);
		const due = this.kept(sub).filter((dep) => dep.startsWith(DUE));
		for (const dep of due) this.sql.run("DELETE FROM sub_deps WHERE device_id = ? AND sub_id = ? AND file_id = '' AND dep_id = ?", device, subId, dep);
		// A midnight may be what it waited for, or have gone by meanwhile.
		const midnight = nextByDate(sub, dueAt - 1);
		const whole = !due.length || due.length > NAMES_DUE || due.includes(DUE + ANY) || (midnight !== null && midnight <= now);
		if (whole) this.recheckAll(sub);
		else this.lookAtHolders(sub, new Set(due.map((dep) => dep.slice(DUE.length))));
		// Nothing new was found for it: once it can be read, it is looked at as a whole.
		if (sub.unread) this.lookAtAllLater(sub, nextByDate(sub, now)!);
	}

	/** Has a subscription looked at as a whole then, whatever it waits for now. */
	private lookAtAllLater(sub: Compiled, at: number): void {
		const { device_id: device, sub_id: subId } = sub.row;
		sub.waiting = Number.POSITIVE_INFINITY;
		this.sql.run("INSERT OR IGNORE INTO sub_deps (device_id, sub_id, file_id, dep_id) VALUES (?, ?, '', ?)", device, subId, DUE + ANY);
		this.sql.run('UPDATE subscriptions SET recheck_at = ? WHERE device_id = ? AND sub_id = ?', at, device, subId);
	}

	/** Checks the notes whose own links or properties hold one of `names` again. */
	private lookAtHolders(sub: Compiled, names: ReadonlySet<string>): void {
		this.atMany(sub, (many) => {
			for (const row of this.everyFile()) {
				if ([...namesHeld(row)].some((name) => names.has(name))) this.check(sub, row.file_id, row, undefined, many);
			}
			if (sub.asked.size) this.keepNames(sub, false);
		});
	}

	/** Every live file's row, read once in a batch. */
	private everyFile(): FileRow[] {
		return (this.live ??= this.sql.all<FileRow>('SELECT * FROM files WHERE deleted = 0'));
	}

	/** A device now sees other folders: each of its subscriptions is worked out again, with changes sent as usual. */
	recheckDevice(device: string): void {
		this.freshBatch();
		for (const r of this.sql.all<SubRow>('SELECT * FROM subscriptions WHERE device_id = ?', device)) {
			const sub = this.load(r.device_id, r.sub_id);
			if (sub) this.recheckAll(sub);
		}
	}

	/** Checks every file again against one subscription: those it holds, and every file there is. */
	private recheckAll(sub: Compiled): void {
		const held = new Map(
			this.sql
				.all<{ file_id: string; sig: string }>('SELECT file_id, sig FROM sub_items WHERE device_id = ? AND sub_id = ?', sub.row.device_id, sub.row.sub_id)
				.map((x) => [x.file_id, x.sig])
		);
		const live = new Map(this.everyFile().map((row) => [row.file_id, row]));
		this.atMany(sub, (many) => {
			for (const id of new Set([...held.keys(), ...live.keys()])) this.check(sub, id, live.get(id) ?? null, held.get(id) ?? null, many);
			this.keepNames(sub, true);
		});
	}

	/** Whether one thing is among them (`kept`). */
	private keeps(sub: Compiled, dep: string): boolean {
		return this.sql.all("SELECT 1 FROM sub_deps WHERE device_id = ? AND sub_id = ? AND file_id = '' AND dep_id = ?", sub.row.device_id, sub.row.sub_id, dep).length > 0;
	}

	/** What `sub_deps` keeps for a subscription as a whole (see the section "What names lead to"). */
	private kept(sub: Compiled): string[] {
		return this.sql
			.all<{ dep_id: string }>("SELECT dep_id FROM sub_deps WHERE device_id = ? AND sub_id = ? AND file_id = ''", sub.row.device_id, sub.row.sub_id)
			.map((r) => r.dep_id);
	}

	/**
	 * Writes down the names a subscription asked for in this batch (see the section "What names lead to").
	 * @param whole - they come from a look at every file, so names kept before and not asked for now go
	 */
	private keepNames(sub: Compiled, whole: boolean): void {
		const { device_id: device, sub_id: subId } = sub.row;
		const asked = [...sub.asked];
		sub.asked.clear();
		// It asked for next to nothing, so what it asked for when it could be read stays.
		if (sub.unread) return;
		if (!whole) {
			const has = (dep: string) => this.keeps(sub, dep);
			// Until it's looked at as a whole, any name may be one of its.
			if (!has(NAMES_KNOWN) || asked.every((dep) => has(dep) || has(dep.slice(0, LINK.length) + ANY))) return;
		}
		const before = this.kept(sub);
		// Files left out as the work ran out may have asked for what was kept before.
		const partly = !whole || (this.budgets.get(this.budgetOf(sub))?.left ?? 0) < 0;
		const wanted = new Set([NAMES_KNOWN, ...asked, ...before.filter((dep) => partly || dep.startsWith(DUE))]);
		for (const kind of [LINK, NAME]) {
			const names = [...wanted].filter((dep) => dep.startsWith(kind));
			if (names.length <= this.namesKept && !wanted.has(kind + ANY)) continue;
			for (const dep of names) wanted.delete(dep);
			wanted.add(kind + ANY);
		}
		for (const dep of before) if (!wanted.has(dep)) this.sql.run("DELETE FROM sub_deps WHERE device_id = ? AND sub_id = ? AND file_id = '' AND dep_id = ?", device, subId, dep);
		for (const dep of wanted) if (!before.includes(dep)) this.sql.run("INSERT INTO sub_deps (device_id, sub_id, file_id, dep_id) VALUES (?, ?, '', ?)", device, subId, dep);
	}

	nextDue(): number | null {
		return this.sql.all<{ t: number | null }>('SELECT MIN(recheck_at) AS t FROM subscriptions')[0]?.t ?? null;
	}

	/**
	 * Takes the changes gathered in this request, for delivery after its transaction. A change whose version the
	 * database doesn't have came from a transaction that rolled back: it's dropped, and the cached subscriptions are
	 * read again.
	 */
	drain(): { device: string; change: SubscriptionChange }[] {
		const out: { device: string; change: SubscriptionChange }[] = [];
		let stale = false;
		for (const [k, change] of this.pending) {
			const device = k.slice(0, k.indexOf('\u0000'));
			const stored = this.sql.all<{ version: number }>('SELECT version FROM subscriptions WHERE device_id = ? AND sub_id = ?', device, change.id)[0];
			if (!stored || stored.version !== change.version) {
				stale = true;
				continue;
			}
			out.push({ device, change: { id: change.id, version: change.version, added: [...change.added.values()], changed: [...change.changed.values()], removed: [...change.removed] } });
		}
		this.pending.clear();
		if (stale) {
			this.compiled.clear();
			this.loaded = false;
			this.namesAreKept = false;
		}
		return out;
	}

	// ── Inside ──

	/** Checks one file against a subscription, and keeps the names it asked for. */
	private look(sub: Compiled, fileId: string, row: FileRow | null): void {
		this.check(sub, fileId, row);
		if (sub.asked.size) this.keepNames(sub, false);
	}

	/**
	 * @param held - the signature of the item kept for the file, null for none; looked up when not given
	 * @param many - the look at many files it's part of
	 */
	private check(sub: Compiled, fileId: string, row: FileRow | null, held?: string | null, many?: ManyFiles): void {
		const before =
			held === undefined
				? this.sql.all<{ sig: string }>('SELECT sig FROM sub_items WHERE device_id = ? AND sub_id = ? AND file_id = ?', sub.row.device_id, sub.row.sub_id, fileId)[0]
				: held === null
					? undefined
					: { sig: held };
		const found = row ? this.evaluate(sub, row) : null;
		const item = found?.item ?? null;
		if (!before && !item) return;
		if (before && found && before.sig === signature(found.item)) {
			this.setDeps(sub, fileId, found.via);
			return;
		}
		const shown = sub.spec.limit ? (many?.shown ?? this.window(sub)) : null;
		if (many) many.shown = shown;
		if (found) this.store(sub, fileId, found.item, found.via);
		else {
			this.sql.run('DELETE FROM sub_items WHERE device_id = ? AND sub_id = ? AND file_id = ?', sub.row.device_id, sub.row.sub_id, fileId);
			this.setDeps(sub, fileId, []);
		}
		if (shown) {
			// (Of many, once at the end. Changes since a version are never asked of a limited answer: `changesSince`.)
			if (many || !this.tellShown(sub, shown)) return;
		} else if (item) latest(this.change(sub), before ? 'changed' : 'added', item);
		else latest(this.change(sub), 'removed', fileId);
		if (!many?.bumped) this.bump(sub);
		if (many) many.bumped = true;
		this.stampFile(sub, fileId, found !== null);
		if (!found && !many) this.trimRemoved(sub);
	}

	/**
	 * Checks many files against one subscription: what it shows is compared, and what is kept of its removals counted, once at the end
	 * and not for each. If it fails half-way, that is done for the files it got to.
	 */
	private atMany(sub: Compiled, look: (many: ManyFiles) => void): void {
		const many: ManyFiles = { shown: null, bumped: false };
		const was = this.wide;
		this.wide = true;
		try {
			look(many);
		} finally {
			this.wide = was;
			if (many.shown && this.tellShown(sub, many.shown)) this.bump(sub);
			if (many.bumped) this.trimRemoved(sub);
		}
	}

	/** Sorted and limited: notes what entered or left the visible part since `before` (the next one moves up when one leaves). Returns whether anything did. */
	private tellShown(sub: Compiled, before: readonly Shown[]): boolean {
		const change = this.change(sub);
		const was = new Map(before.map((x) => [x.item.fileId, x.sig]));
		const is = new Map(this.window(sub).map((x) => [x.item.fileId, x]));
		let any = false;
		for (const [id, x] of is) {
			if (!was.has(id)) (latest(change, 'added', x.item), (any = true));
			else if (was.get(id) !== x.sig) (latest(change, 'changed', x.item), (any = true));
		}
		for (const id of was.keys()) if (!is.has(id)) (latest(change, 'removed', id), (any = true));
		return any;
	}

	private change(sub: Compiled): Gathered {
		const k = key(sub.row.device_id, sub.row.sub_id);
		let c = this.pending.get(k);
		if (!c) {
			c = { id: sub.row.sub_id, version: sub.row.version, added: new Map(), changed: new Map(), removed: new Set() };
			this.pending.set(k, c);
		}
		return c;
	}

	private bump(sub: Compiled): void {
		// `stamped` moves with `version` in this server. Apart, an older server bumped it without recording what
		// changed (a rollback, then this one again): no version before now can be answered with changes.
		const unrecorded = sub.row.stamped !== sub.row.version;
		sub.row.version++;
		sub.row.stamped = sub.row.version;
		if (unrecorded) {
			sub.row.floor = sub.row.version;
			// The removals kept from before belong to a life of this subscription the older server may have ended
			// (unregistered and registered again, its versions restarting): kept, they'd outrank the new floor and
			// name live items as removed.
			this.sql.run('DELETE FROM sub_removed WHERE device_id = ? AND sub_id = ?', sub.row.device_id, sub.row.sub_id);
		}
		this.sql.run(
			'UPDATE subscriptions SET version = ?, stamped = ?, floor = ? WHERE device_id = ? AND sub_id = ?',
			sub.row.version,
			sub.row.version,
			sub.row.floor,
			sub.row.device_id,
			sub.row.sub_id
		);
		this.change(sub).version = sub.row.version;
	}

	/**
	 * Records, for changes-since answers, that one file's item was added, changed or removed at the current
	 * version, from where it ended up (an item stored, or none): once per check, so a request touching N files
	 * writes N stamps, and a file removed, added and removed again in one request ends up removed (`trimRemoved` next).
	 */
	private stampFile(sub: Compiled, fileId: string, present: boolean): void {
		const { device_id: device, sub_id: subId, version } = sub.row;
		if (present) {
			this.sql.run('UPDATE sub_items SET ver = ? WHERE device_id = ? AND sub_id = ? AND file_id = ?', version, device, subId, fileId);
			this.sql.run('DELETE FROM sub_removed WHERE device_id = ? AND sub_id = ? AND file_id = ?', device, subId, fileId);
			return;
		}
		this.sql.run(
			'INSERT INTO sub_removed (device_id, sub_id, file_id, ver) VALUES (?, ?, ?, ?) ON CONFLICT (device_id, sub_id, file_id) DO UPDATE SET ver = excluded.ver',
			device,
			subId,
			fileId,
			version
		);
	}

	/** Keeps `removedKeep` removals at most. It counts them all: once for a look at many files. */
	private trimRemoved(sub: Compiled): void {
		const { device_id: device, sub_id: subId } = sub.row;
		const kept = this.sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM sub_removed WHERE device_id = ? AND sub_id = ?', device, subId)[0].n;
		if (kept <= this.removedKeep) return;
		// The oldest removals go; a device whose version is older than the newest of them gets the whole answer.
		const cut = this.sql.all<{ ver: number }>(
			'SELECT ver FROM sub_removed WHERE device_id = ? AND sub_id = ? ORDER BY ver DESC LIMIT 1 OFFSET ?',
			device,
			subId,
			this.removedKeep
		)[0].ver;
		this.sql.run('DELETE FROM sub_removed WHERE device_id = ? AND sub_id = ? AND ver <= ?', device, subId, cut);
		sub.row.floor = Math.max(sub.row.floor, cut);
		this.sql.run('UPDATE subscriptions SET floor = ? WHERE device_id = ? AND sub_id = ?', sub.row.floor, device, subId);
	}

	/**
	 * The item a file contributes to a subscription, and the notes its linked location passed through; null when
	 * it doesn't match or the subscriber can't read it. The names it asked for join `sub.asked`.
	 */
	private evaluate(sub: Compiled, row: FileRow): { item: SubscriptionItem; via: string[] } | null {
		this.asking.clear();
		const found = this.evaluated(sub, row);
		if (this.asking.size) {
			const held = namesHeld(row);
			for (const name of this.asking) sub.asked.add((held.has(name) ? LINK : NAME) + name);
		}
		return found;
	}

	private evaluated(sub: Compiled, row: FileRow): { item: SubscriptionItem; via: string[] } | null {
		if (row.deleted || this.ports.inLane?.(row)) return null;
		if (this.ports.level(sub.row.person_id, row, sub.row.device_id) === 'hidden') return null;
		// Lenient: a note whose facts can't be trusted is still matched, by its path (filter-vault.ts, lenientFactsOf).
		const lenient = sub.lenient ? lenientFactsOf(row) : null;
		const facts = lenient ? lenient.facts : factsOf(row);
		if (!facts) return null;
		const now = this.ports.now();
		const path = this.ports.path?.(sub.row.person_id, row) ?? row.path;
		const ctx: EvalContext = { now, zoneOffset: offsetOf(sub.spec, now), ...(sub.lenient ? this.lenientContext(sub) : {}) };
		// Read once at most, by whichever part here needs it first (the text sent, its hash).
		let read: string | undefined;
		const text = () => (read ??= this.ports.text(row.file_id));
		// Strict: as always. Lenient: without what isn't as Obsidian has it (filter-vault.ts, lenientFile).
		const file: FilterFile = lenient ? this.lenientFileOf(row, path, lenient) : { path, facts, size: row.size, mtime: row.mtime };
		if (sub.unread ? !this.holds(sub, row.file_id) : !this.matchFor(sub, file, ctx)) return null;
		const formulas = formulaProps(sub.spec);
		const props: Record<string, unknown> = {};
		// An unread note's (none, or an older reader's) may not be Obsidian's: the answer counts it (`unreadIn`).
		for (const p of sub.spec.props ?? []) {
			if (formulas.includes(p)) continue;
			const found = propertyKey(facts.properties, p);
			if (found !== undefined) props[p] = facts.properties[found];
		}
		if (formulas.length) {
			const { values, unsure } = formulaValues(formulas.map((p) => p.slice(FORMULA.length)), file, ctx);
			for (const p of formulas) props[p] = values[p.slice(FORMULA.length)];
			this.noteSkipped(sub, unsure.map((name) => FORMULA + name));
		}
		const item: SubscriptionItem = { fileId: row.file_id, path, mtime: row.mtime, props };
		if (sub.spec.text && row.kind === 'note') {
			const ink = propIn(facts.properties, PROP.ink)?.value;
			const max = ink === true || ink === 'true' ? INK_TEXT_MAX : SUB_TEXT_MAX;
			if (text().length <= max) item.text = text();
		}
		if (sub.spec.textHash && !sub.spec.text && row.kind === 'note') {
			const hash = this.hashOf(row.file_id, text);
			if (hash !== null) item.textHash = hash;
		}
		const linked = this.ports.linked?.(sub.row.person_id, row, facts.properties, sub.spec.locationProps, this.places) ?? { place: null, via: [], asked: [] };
		if (linked.place) item.linkedLocation = linked.place;
		return { item, via: [...linked.via, ...linked.asked.flatMap(placeKeys)] };
	}

	/** Starts a batch of evaluations: what the last one learned of the vault may be out of date. */
	private freshBatch(): void {
		this.names = null;
		this.vaults.clear();
		this.formulas.clear();
		this.budgets.clear();
		this.hashes.clear();
		this.files.clear();
		this.places.clear();
		this.live = null;
	}

	/**
	 * A file as lenient filters read it (filter-vault.ts, lenientFile), one object per file and path in a batch:
	 * what its text says is kept with it (@oxidian/filters), so a note's text is loaded once however many
	 * subscriptions read its links or a `[[…]]` property.
	 */
	private lenientFileOf(row: FileRow, path: string, read: LenientFacts): FilterFile {
		const k = `${row.file_id}\u0000${path}`;
		let file = this.files.get(k);
		if (!file) this.files.set(k, (file = lenientFile(row, path, read, () => this.ports.text(row.file_id))));
		return file;
	}

	/**
	 * A note's text fingerprint (text-hash.ts) as of its latest log entry: worked out when the note is logged, not
	 * at each live edit in between (vault.ts `logNote`), so typing changes it at most once per `noteLogMs`; looked up
	 * once per batch however many subscriptions ask. Null for a text over `textHashMax` bytes of UTF-8.
	 * → GOTCHA: it's the hash of the text when it was first asked for after the note's last log, which is the
	 *   logged text when a subscription asking for it matches the note as it's logged (the log's own request asks),
	 *   and otherwise may include live edits not yet logged: one registered later, or the first after a restart. Between
	 *   two logs it can be behind the text a device opening the note gets.
	 * @param text - the note's text, read only when the note was logged since its hash was worked out
	 */
	private hashOf(fileId: string, text: () => string): string | null {
		const known = this.hashes.get(fileId);
		if (known !== undefined) return known;
		// The log only grows (files.ts `log`), so its latest entry for a note names the note's version as logged.
		const logged = this.sql.all<{ seq: number | null }>('SELECT MAX(seq) AS seq FROM log WHERE file_id = ?', fileId)[0]?.seq ?? -1;
		let kept = this.loggedHashes.get(fileId);
		if (!kept || kept.logged !== logged || kept.max !== this.textHashMax) {
			const read = text();
			kept = { logged, max: this.textHashMax, hash: utf8Within(read, this.textHashMax) ? textHash(read) : null };
			// Bounded as `offsetsOf`'s memo is: emptied when full, each note's then worked out again at its next batch.
			if (this.loggedHashes.size >= TEXT_HASHES_KEPT) this.loggedHashes.clear();
			this.loggedHashes.set(fileId, kept);
		}
		this.hashes.set(fileId, kept.hash);
		return kept.hash;
	}

	/**
	 * What a lenient subscription's leaves read besides the file: the vault as its person sees it on its device
	 * (filter-vault.ts), its base (`spec.base`: `this`, and its formulas), its time zone through the year, and
	 * the work its person's subscriptions may still do together in this batch (`batchWork` over the whole vault,
	 * `touchWork` for one changed file: past it, their leaves are unsure for the files left).
	 * → KEY (security): the base too is looked up among the files the subscriber may see, so naming a hidden one
	 *   is naming none.
	 */
	private lenientContext(sub: Compiled): EvalContext {
		const person = sub.row.person_id;
		const device = sub.row.device_id;
		let vault = this.vaults.get(key(device, person));
		if (!vault) {
			this.names ??= new VaultNames(this.sql);
			vault = new ReaderVault(
				this.sql,
				this.names,
				(row) => this.ports.level(person, row, device) !== 'hidden',
				(row) => this.ports.path?.(person, row) ?? row.path,
				(fileId) => this.ports.text(fileId),
				(name) => this.asking.add(name)
			);
			this.vaults.set(key(device, person), vault);
		}
		// Shared by all of a person's subscriptions, on all their devices: many subscriptions get no more work than one.
		const budget = this.budgetOf(sub);
		let work = this.budgets.get(budget);
		if (!work) {
			work = new WorkBudget(this.wide ? this.batchWork : this.touchWork);
			this.budgets.set(budget, work);
		}
		const base = sub.spec.base ? vault.entry(sub.spec.base) : null;
		sub.baseId = base?.row.file_id ?? null;
		const ctx: EvalContext = { vault, offsetAt: sub.offsetAt, work };
		if (!base) return ctx;
		ctx.this = base.file;
		// Kept per batch: the filters package parses a formulas object once, so every file must get the same one.
		const known = `${base.row.file_id}\u0000${base.row.hash}`;
		if (!this.formulas.has(known)) this.formulas.set(known, formulasOf(base.row));
		ctx.formulas = this.formulas.get(known);
		return ctx;
	}

	/** The budget a subscription's work is taken from in this batch: its person's, for the whole vault or one file. */
	private budgetOf(sub: Compiled): string {
		return key(sub.row.person_id, this.wide ? 'vault' : 'file');
	}

	/**
	 * Whether a changed file is, or was until now, a lenient subscription's base (`spec.base`).
	 * → KEY (security): a file only becomes the base when the subscriber may see it; a hidden file at that path
	 *   must change nothing, or its edits would show as answers worked out again.
	 * → GOTCHA: "was" is known only once the subscription was worked out since the server loaded it. A base moved
	 *   away, deleted or hidden before then is noticed only when it's next worked out again (a midnight, for a
	 *   filter with formulas or dates; the device subscribing again).
	 */
	private isBaseOf(sub: Compiled, fileId: string, row: FileRow | null): boolean {
		if (!sub.lenient || !sub.spec.base) return false;
		if (sub.baseId === fileId) return true;
		if (!row || row.deleted || (this.ports.path?.(sub.row.person_id, row) ?? row.path) !== sub.spec.base) return false;
		return this.ports.level(sub.row.person_id, row, sub.row.device_id) !== 'hidden';
	}

	/**
	 * Whether a file matches a subscription: strictly (an error is no match), or leniently, where a leaf that
	 * fails for it counts towards a superset and joins the subscription's `skipped` (written only when one is new).
	 */
	private matchFor(sub: Compiled, file: FilterFile, ctx: EvalContext): boolean {
		if (!sub.lenient) {
			const m = matchesOrError(sub.ast, file, ctx);
			return m.ok && m.value;
		}
		const m = matchesLenient(sub.ast, file, ctx);
		this.noteSkipped(sub, m.thrown);
		return m.value;
	}

	/** Whether a file is in a subscription's answer as it was last worked out. */
	private holds(sub: Compiled, fileId: string): boolean {
		return this.sql.all('SELECT 1 FROM sub_items WHERE device_id = ? AND sub_id = ? AND file_id = ?', sub.row.device_id, sub.row.sub_id, fileId).length > 0;
	}

	/** Adds what a lenient subscription couldn't answer for some file to its `skipped` (written only when one is new). */
	private noteSkipped(sub: Compiled, sources: readonly string[]): void {
		// (Once a batch's work is spent it's the same list for every file: @oxidian/filters `matchesLenient`.)
		if (!sources.length || sources === sub.told) return;
		sub.told = sources;
		const known = new Set(sub.skipped);
		const fresh = sources.filter((source) => !known.has(source));
		if (!fresh.length) return;
		sub.skipped = [...sub.skipped, ...new Set(fresh)];
		this.sql.run('UPDATE subscriptions SET skipped = ? WHERE device_id = ? AND sub_id = ?', JSON.stringify(sub.skipped), sub.row.device_id, sub.row.sub_id);
	}

	/** Records which notes an item's linked location passed through, and what it asked for (written only when they change). */
	private setDeps(sub: Compiled, fileId: string, via: string[]): void {
		const stored = this.sql
			.all<{ dep_id: string }>('SELECT dep_id FROM sub_deps WHERE device_id = ? AND sub_id = ? AND file_id = ?', sub.row.device_id, sub.row.sub_id, fileId)
			.map((r) => r.dep_id);
		const wanted = [...new Set(via)];
		if (stored.length === wanted.length && wanted.every((d) => stored.includes(d))) return;
		this.sql.run('DELETE FROM sub_deps WHERE device_id = ? AND sub_id = ? AND file_id = ?', sub.row.device_id, sub.row.sub_id, fileId);
		for (const dep of wanted) this.sql.run('INSERT INTO sub_deps (device_id, sub_id, file_id, dep_id) VALUES (?, ?, ?, ?)', sub.row.device_id, sub.row.sub_id, fileId, dep);
	}

	private store(sub: Compiled, fileId: string, item: SubscriptionItem, via: string[] = []): void {
		this.setDeps(sub, fileId, via);
		this.sql.run(
			`INSERT INTO sub_items (device_id, sub_id, file_id, sig, item) VALUES (?, ?, ?, ?, ?)
			 ON CONFLICT (device_id, sub_id, file_id) DO UPDATE SET sig = excluded.sig, item = excluded.item`,
			sub.row.device_id,
			sub.row.sub_id,
			fileId,
			signature(item),
			JSON.stringify(item)
		);
	}

	/**
	 * How many notes in a lenient subscription's whole answer (every page) the server couldn't read, or read with an
	 * older facts reader (filter-vault.ts `lenientFactsOf`): matched by their path alone, without their properties.
	 * Worked out afresh from the files as they are now, so a note read again since leaves the count at once.
	 * @param shown - the file ids a limited answer shows (`window`); null for one that shows every file it matches
	 */
	private unreadIn(sub: Compiled, shown: ReadonlySet<string> | null): number {
		const rows = this.sql.all<FileRow>(
			'SELECT f.* FROM sub_items s JOIN files f ON f.file_id = s.file_id WHERE s.device_id = ? AND s.sub_id = ?',
			sub.row.device_id,
			sub.row.sub_id
		);
		return rows.filter((row) => (!shown || shown.has(row.file_id)) && lenientFactsOf(row).unread).length;
	}

	/** The visible part of the answer: every match, sorted, then limited; `size`: an item's JSON length, for pages. */
	private window(sub: Compiled): Shown[] {
		const all = this.sql
			.all<{ sig: string; item: string }>('SELECT sig, item FROM sub_items WHERE device_id = ? AND sub_id = ?', sub.row.device_id, sub.row.sub_id)
			.map((r) => ({ sig: r.sig, item: JSON.parse(r.item) as SubscriptionItem, size: r.item.length }));
		const sort = sub.spec.sort;
		all.sort((a, b) => {
			if (sort) {
				const c = compareValues(sortValue(a.item, sort.prop), sortValue(b.item, sort.prop));
				if (c) return sort.desc ? -c : c;
			}
			return a.item.path.localeCompare(b.item.path);
		});
		return sub.spec.limit ? all.slice(0, sub.spec.limit) : all;
	}

	private all(): Compiled[] {
		if (!this.loaded) {
			for (const r of this.sql.all<SubRow>('SELECT * FROM subscriptions')) this.load(r.device_id, r.sub_id);
			this.loaded = true;
		}
		return [...this.compiled.values()];
	}

	private load(device: string, subId: string): Compiled | null {
		const k = key(device, subId);
		const hit = this.compiled.get(k);
		if (hit) return hit;
		const row = this.sql.all<SubRow>('SELECT * FROM subscriptions WHERE device_id = ? AND sub_id = ?', device, subId)[0];
		if (!row) return null;
		const spec = JSON.parse(row.spec) as SubscriptionSpec;
		const lenient = spec.lenient === true;
		const parsed = parseFilter(spec.filter, 'subscription', { lenient });
		const ast: FilterAst = parsed.ok ? parsed.value : { and: [] };
		const skipped = lenient ? [...new Set([...skippedLeaves(ast), ...storedList(row.skipped)])] : [];
		const c: Compiled = { row, spec, ast, unread: !parsed.ok, lenient, skipped, offsetAt: offsetsOf(spec), baseId: null, asked: new Set(), waiting: 0 };
		this.compiled.set(k, c);
		return c;
	}
}

const key = (device: string, subId: string) => `${device}\u0000${subId}`;

// A linked location and a text hash join the signature only when there is one, so items stored before either
// existed keep theirs. With a hash (a subscription asking for `textHash`), an edit to a note's text alone changes it.
const signature = (item: SubscriptionItem) =>
	JSON.stringify([
		item.path,
		item.props,
		item.text ?? null,
		...(item.linkedLocation ? [item.linkedLocation] : []),
		...(item.textHash ? [{ textHash: item.textHash }] : [])
	]);

/** When a subscription is next worked out for the date's sake; null when it doesn't go by the date. */
function nextByDate({ ast, spec, unread }: Pick<Compiled, 'ast' | 'spec' | 'unread'>, now: number): number | null {
	// A formula may read the date too, in the filter or as a property; and so may a filter that can't be read now.
	return unread || dependsOnTime(ast) || formulaProps(spec).length ? midnightAfter(now, spec) : null;
}

/** A lenient subscription's properties named `formula.X`, worked out from its base's formulas (`formulaValues`). */
const FORMULA = 'formula.';

/**
 * The properties a subscription names that are its base's formulas: only a lenient one that names a base. For any
 * other, `formula.X` is a note's property of that name, as before.
 */
function formulaProps(spec: SubscriptionSpec): string[] {
	if (spec.lenient !== true || !spec.base) return [];
	return (spec.props ?? []).filter((p) => p.startsWith(FORMULA) && p.length > FORMULA.length);
}

/**
 * The key a note's property is read by, as Obsidian reads `note.X`: the name as written, else the first key equal
 * to it in any letter case (in the frontmatter's order); undefined when there's none.
 * @example propertyKey({ title: 'a', Title: 'b' }, 'Title') // 'Title'
 */
function propertyKey(properties: Record<string, unknown>, name: string): string | undefined {
	if (Object.hasOwn(properties, name)) return name;
	const lower = name.toLowerCase();
	return Object.keys(properties).find((k) => k.toLowerCase() === lower);
}

/**
 * Whether a text is at most `max` bytes in UTF-8, as TextEncoder writes it (a lone surrogate as three bytes):
 * counted only where the text's length leaves it open, and only until it's past.
 */
function utf8Within(text: string, max: number): boolean {
	// A UTF-16 unit is one to three bytes, a surrogate pair four for its two.
	if (text.length > max) return false;
	if (text.length * 3 <= max) return true;
	let bytes = 0;
	for (let i = 0; i < text.length && bytes <= max; i++) {
		const unit = text.charCodeAt(i);
		if (unit < 0x80) bytes += 1;
		else if (unit < 0x800) bytes += 2;
		else if ((unit & 0xfc00) === 0xd800 && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) (bytes += 4), i++;
		else bytes += 3;
	}
	return bytes <= max;
}

/** The stored `subscriptions.skipped` list; none when unset or unreadable (it's written only by `noteSkipped`). */
function storedList(text: string | null): string[] {
	if (!text) return [];
	try {
		const list = JSON.parse(text) as unknown;
		return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
	} catch {
		// RECOVER: only `noteSkipped` writes it, with JSON.stringify; unreadable reads as nothing failed yet.
		return [];
	}
}

/**
 * A base's `formulas:` as its stored facts hold them, as Obsidian reads them: none written is none; undefined when
 * the facts aren't current or the key holds no name-to-formula map (the filters package then skips `formula.…`).
 */
function formulasOf(row: FileRow): Record<string, unknown> | undefined {
	const facts = storedBaseFacts(row);
	if (!facts) return undefined;
	const formulas = facts.properties.formulas;
	if (formulas === undefined || formulas === null) return {};
	return typeof formulas === 'object' && !Array.isArray(formulas) ? (formulas as Record<string, unknown>) : undefined;
}

/**
 * The subscriber's minutes ahead of UTC at an instant: a named zone's through the year (daylight saving), each
 * instant worked out once; else the fixed `zoneOffset`.
 */
function offsetsOf(spec: SubscriptionSpec): (instant: number) => number {
	const zone = spec.zone;
	const fixed = spec.zoneOffset ?? 0;
	if (!zone) return () => fixed;
	const known = new Map<number, number>();
	return (instant) => {
		let offset = known.get(instant);
		if (offset === undefined) {
			// A filter reads a handful of dates per note; the bound only stops a pathological one growing it.
			if (known.size > 10_000) known.clear();
			offset = zoneOffsetAt(zone, instant) ?? fixed;
			known.set(instant, offset);
		}
		return offset;
	};
}

function sortValue(item: SubscriptionItem, prop: string): unknown {
	if (prop === 'file.path') return item.path;
	if (prop === 'file.mtime') return item.mtime;
	return item.props[prop];
}

/** Numbers by value, everything else as text; files without the property go last. */
function compareValues(a: unknown, b: unknown): number {
	const missing = (v: unknown) => v === undefined || v === null || v === '';
	if (missing(a) || missing(b)) return missing(a) === missing(b) ? 0 : missing(a) ? 1 : -1;
	if (typeof a === 'number' && typeof b === 'number') return a - b;
	return String(a).localeCompare(String(b));
}

/**
 * Minutes a time zone is ahead of UTC at a moment (daylight saving included), or null for a zone the runtime
 * doesn't know.
 */
export function zoneOffsetAt(zone: string, at: number): number | null {
	try {
		const parts = new Intl.DateTimeFormat('en-US', {
			timeZone: zone,
			hourCycle: 'h23',
			year: 'numeric',
			month: 'numeric',
			day: 'numeric',
			hour: 'numeric',
			minute: 'numeric',
			second: 'numeric'
		}).formatToParts(at);
		const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
		const local = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
		return Math.round((local - Math.floor(at / 1000) * 1000) / 60_000);
	} catch {
		return null;
	}
}

const offsetOf = (spec: SubscriptionSpec, at: number): number => (spec.zone ? (zoneOffsetAt(spec.zone, at) ?? 0) : (spec.zoneOffset ?? 0));

/** The subscriber's next midnight: with a named zone, the offset at that midnight (it may differ from today's). */
export function midnightAfter(now: number, spec: SubscriptionSpec): number {
	const offset = offsetOf(spec, now);
	const midnight = nextMidnight(now, offset);
	if (!spec.zone) return midnight;
	// The clock may change before that midnight, which then comes an hour sooner or later.
	const then = offsetOf(spec, midnight);
	const moved = midnight + (offset - then) * 60_000;
	// Unless it changes at midnight itself, to one o'clock: the day begins as it does.
	return offsetOf(spec, moved) === then ? moved : midnight;
}

/** The next midnight in a time zone `zoneOffset` minutes ahead of UTC. */
export function nextMidnight(now: number, zoneOffset: number): number {
	const day = 86_400_000;
	const local = now + zoneOffset * 60_000;
	return Math.floor(local / day) * day + day - zoneOffset * 60_000;
}

import * as v from 'valibot';
import { LIMITS } from './limits';
import type { PersonNotice } from './types';
import type { SubscriptionItem } from './answers';

const id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,64}$/));
const hash = v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/));
const b64 = v.pipe(v.string(), v.regex(/^[A-Za-z0-9+/=]*$/));
/** A note segment's key: the file id (a note's only segment), or `<fileId>~<n>`. */
const segKey = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,64}(~\d{1,9})?$/));
const path = v.pipe(
	v.string(),
	v.minLength(1),
	v.maxLength(1024),
	v.check((p) => !p.startsWith('/') && !p.split('/').some((s) => s === '' || s === '.' || s === '..'), 'bad path')
);
const name = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(LIMITS.nameMax));
/** A person's or a device's name as the server takes it (trimmed, 1 to `LIMITS.nameMax`). */
export const NameSchema = name;
/** A path inside the vault as the server takes it (relative, no empty, `.` or `..` parts). */
export const VaultPathSchema = path;
const count = v.pipe(v.number(), v.integer(), v.minValue(0));

export const ChunkRefSchema = v.object({ hash, size: count });

/** The first admin sets up a vault with the one-time claim code from the server's setup page, or a SETUP_KEY. */
export const SetupRequest = v.object({
	setupKey: v.optional(v.string()),
	claimCode: v.optional(v.string()),
	personName: name,
	deviceName: name,
	publicKey: b64
});

export const ClaimRequest = v.object({
	code: v.string(),
	personName: v.optional(name),
	deviceName: name,
	publicKey: b64,
	/**
	 * The companion app joining with a 'person' or 'device' join code: it becomes a phone app with a limited key
	 * (before server 0.1.36, one that saw only the Calendar folder) and gets `vaultCode` for the phone's vault.
	 */
	phone: v.optional(v.boolean())
});

export const InviteRequest = v.object({
	/**
	 * 'person' invites someone new; 'device' pairs another device; 'widget' pairs a widget app with a limited key
	 * (its subscriptions, its push token and widget commands, nothing else).
	 */
	kind: v.picklist(['person', 'device', 'widget']),
	admin: v.optional(v.boolean()),
	/**
	 * Ignored from server 0.1.36, where a widget key reads what its person may; still accepted, as Obsidian before
	 * then sends it. Servers before 0.1.36 need it for 'widget': the only folders that key sees (`Calendar` added).
	 */
	folders: v.optional(v.pipe(v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(500))), v.minLength(1), v.maxLength(20))),
	/** 'device' and 'widget': whose device it adds. Absent means the caller; someone else needs an admin. */
	personId: v.optional(id),
	/** The vault's folder name on the inviting device, offered as the folder name on the new one. */
	vaultName: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(120))),
	/**
	 * Required from a phone (a widget key), ignored from a full device: proof that its person just passed the
	 * phone's identity check. `signature` is ECDSA P-256 with SHA-256, by the step-up key the phone registered
	 * (`StepUpKeyRequest`), over `oxidian/step-up/v1/<vault>/<device>/<kind>/<at>` as UTF-8, as raw r||s (64 bytes,
	 * IEEE P1363, not DER) in base64url without padding. `at`: ms since the epoch, within 2 minutes of the server's
	 * clock, and later than the `at` of the phone's last accepted step-up, so each works once.
	 */
	stepUp: v.optional(v.object({ at: count, signature: v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,128}$/)) }))
});

/**
 * A phone's (widget key's) step-up key, once: its EC P-256 public key as SPKI DER (91 bytes, the point
 * uncompressed) in base64url without padding. A different key once one is registered is refused (`conflict`); the
 * same key again is answered as done.
 */
export const StepUpKeyRequest = v.object({ publicKey: v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,256}$/)) });
export type StepUpKeyRequest = v.InferOutput<typeof StepUpKeyRequest>;

/** Cancels an unused invite: its maker, or an admin. */
export const CancelInviteRequest = v.object({ code: v.pipe(v.string(), v.minLength(1), v.maxLength(64)) });

export const SessionRequest = v.object({
	deviceId: id,
	at: count,
	signature: b64,
	/**
	 * This device's build: Oxidian's version (its manifest's) for a full device, the companion app's own for a
	 * widget key. Stored per device (0.1.32+; older servers drop it). Any short text is taken, so an odd build
	 * never stops a sign-in; one that isn't `major.minor.patch` counts as older than every build (see `buildAtLeast`).
	 */
	build: v.optional(v.pipe(v.string(), v.maxLength(40)))
});

/** The caller's own sync colour, as their "Cursor colour" setting holds it (0.1.32+). */
export const ColorRequest = v.object({ color: v.pipe(v.string(), v.regex(/^#[0-9a-fA-F]{6}$/)) });

/** How long the caller's new empty notes are held from others while typed: one of `LIMITS.noteHoldChoices` (0.1.35+). */
export const NoteHoldRequest = v.object({ ms: v.picklist(LIMITS.noteHoldChoices) });

export const MissingRequest = v.object({
	hashes: v.pipe(v.array(hash), v.maxLength(LIMITS.missingBatch))
});

/**
 * Many chunks in one answer: `POST chunks/bundle` (a full device), or `POST presync/<code>/chunks/bundle` (a phone
 * holding an unused device code of its person's). The answer is `application/octet-stream`, one frame per hash in
 * request order: the hash's 32 bytes, a flag byte (1 present, 0 absent), the length as 8 bytes big-endian, then that
 * many bytes (none when absent). Absent: a chunk the caller may not read, one the vault doesn't hold, or one past the
 * answer's `LIMITS.chunkBundleBytes` (every hash after the first that didn't fit is absent too). Ask again for the
 * absent ones until an answer sends none of its hashes: those are not there to read. A server without the route
 * answers 404 (or 400): read each chunk with `GET chunks/<hash>` then.
 */
export const ChunkBundleRequest = v.object({
	hashes: v.pipe(v.array(hash), v.minLength(1), v.maxLength(LIMITS.chunkBundleMax))
});
export type ChunkBundleRequest = v.InferOutput<typeof ChunkBundleRequest>;

/** `CommitOp.mayBe`, and what goes with it. */
const mayBe = v.optional(v.pipe(v.array(id), v.maxLength(LIMITS.mayBeMost)));
const word = { mayBe, alike: mayBe, stays: mayBe, mayBeMore: v.optional(v.boolean()), copyOf: mayBe, was: v.optional(id) };
/** `CommitOp.joined`. */
const joined = v.optional(v.union([v.literal('many'), v.pipe(v.array(v.object({ fileId: id, to: path })), v.maxLength(LIMITS.mayBeMost))]));

export const CommitOpSchema = v.variant('op', [
	v.object({
		op: v.literal('put'),
		path,
		fileId: v.optional(id),
		base: v.nullable(count),
		hash,
		size: count,
		mtime: count,
		chunks: v.array(ChunkRefSchema),
		replaces: v.optional(v.literal(true)),
		...word
	}),
	/**
	 * A new note: `update` (a small note), or `segments` (one Yjs update per segment, in order) for a large one.
	 * `madeEmpty`: Obsidian made it empty (its "New note"), so it's held from others while it's typed, whatever it
	 * holds by its first upload (servers 0.1.35+).
	 */
	v.object({
		op: v.literal('note'),
		path,
		update: b64,
		mtime: count,
		segments: v.optional(v.pipe(v.array(b64), v.minLength(2), v.maxLength(200))),
		madeEmpty: v.optional(v.boolean()),
		unanswered: v.optional(v.boolean()),
		...word
	}),
	v.object({ op: v.literal('delete'), fileId: id, base: count, has: v.optional(v.record(segKey, b64)) }),
	v.object({ op: v.literal('rename'), fileId: id, to: path, base: count, unseen: v.optional(v.boolean()), read: v.optional(count) }),
	/** The caller renamed a folder: their folder settings move with it, before the renames in the same commit (0.1.23+). */
	v.object({ op: v.literal('folder'), from: path, to: path, unseen: v.optional(v.boolean()), read: v.optional(count), joined })
]);

/**
 * A word that sync on this device made up as it started, for nobody but the server: a mark tells by it whether it's from the same start
 * as the new files that wait for it. A server from before it doesn't know it; a device from before it, and an agent's machine, say none.
 */
const run = v.optional(id);
/**
 * Whatever this device's folder held as this start of sync began has gone up before this mark, embeds in notes too: from here on the
 * server can tell which note a new file of an earlier start belongs to, or that it can't be told.
 */
const caughtUp = v.optional(v.boolean());

export const CommitRequest = v.object({
	ops: v.pipe(v.array(CommitOpSchema), v.minLength(1), v.maxLength(LIMITS.commitBatch)),
	/**
	 * How many live note edits this device had made when it committed. New files are held from others until the
	 * server has this device's edits up to here (an embed typed into an open note may still be on its way).
	 */
	marker: v.optional(count),
	/**
	 * This device sends a mark once the commit is answered: its new attachments wait for that mark rather than the
	 * long hold (an embed typed while the commit was on its way comes with it).
	 */
	markAfter: v.optional(v.boolean()),
	run
});

export const NoteUpdateRequest = v.object({ update: b64 });

/**
 * A layout change proposed by a device: `replace` (adjacent segments of layout `base`, each with the state vector
 * the device saw) becomes `segments` (one Yjs update each), holding exactly the same text.
 */
export const LayoutRequest = v.object({
	base: count,
	replace: v.pipe(v.array(segKey), v.minLength(1), v.maxLength(20)),
	svs: v.pipe(v.array(b64), v.minLength(1), v.maxLength(20)),
	segments: v.pipe(v.array(b64), v.minLength(1), v.maxLength(40))
});

/** A device without a socket: its live edits up to `n` went over HTTP and were answered. */
export const MarkRequest = v.object({ n: count, run, caughtUp });

/** Whether the server's repository may update it on its own schedule. */
export const AutoUpdateRequest = v.object({ on: v.boolean() });

export const RemovePersonRequest = v.object({ personId: id });
export const RevokeDeviceRequest = v.object({ deviceId: id });
/** A device has shown its person's notices up to this one. */
export const SeenRequest = v.object({ id: v.pipe(v.number(), v.integer(), v.minValue(0)) });

/**
 * An owner's sharing rules, in order. The filter is checked by the server with the `filters` package, its length too
 * (`LIMITS.filterChars`): so one that's too long is answered `too-large`, not `bad-request`.
 */
export const RuleSchema = v.object({
	id: v.optional(v.pipe(v.string(), v.maxLength(64)), ''),
	filter: v.union([v.string(), v.record(v.string(), v.unknown())]),
	who: v.union([v.literal('everyone'), v.pipe(v.array(id), v.maxLength(500))]),
	level: v.picklist(['hidden', 'read', 'edit'])
});
export const RulesRequest = v.object({ rules: v.pipe(v.array(RuleSchema), v.maxLength(200)) });
export type RuleInput = v.InferOutput<typeof RuleSchema>;
/**
 * A rule as the server has it. `unread`: why it can't be read, in words, though it was saved once (a limit came later): until
 * its owner mends or deletes it, it hides all their files from those it's for. Its filter is then a text in any case, a group's JSON.
 */
export type StoredRule = RuleInput & { unread?: string };

/**
 * Marks one of the caller's files (by id) or folders (by path) Private, or clears that mark (`level` null). A
 * setting covers only the caller's own files (0.1.23+).
 */
/** Notes' frontmatter blocks, for on-demand placeholders (0.1.28+). */
export const NoteHeadsRequest = v.object({ ids: v.pipe(v.array(id), v.minLength(1), v.maxLength(200)) });

/** Notes' whole texts, for the setup program's download before Obsidian opens (0.1.33+, `NoteTextsAnswerSchema`). */
export const NoteTextsRequest = v.object({ ids: v.pipe(v.array(id), v.minLength(1), v.maxLength(LIMITS.noteTextsBatch)) });
export type NoteTextsRequest = v.InferOutput<typeof NoteTextsRequest>;

/**
 * Notes' whole Yjs states, for a device that has nothing of them yet (`NoteStatesAnswer`). `most`: the bytes of state it wants in one answer,
 * where the line is slow; never more than `LIMITS.noteStatesBytes`. A server without the route answers 400 or 404.
 */
export const NoteStatesRequest = v.object({
	ids: v.pipe(v.array(id), v.minLength(1), v.maxLength(LIMITS.noteStatesBatch)),
	most: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1)))
});
export type NoteStatesRequest = v.InferOutput<typeof NoteStatesRequest>;

/** What the server has at some paths, by hash (`FilesAtAnswer`). */
export const FilesAtRequest = v.object({ paths: v.pipe(v.array(path), v.minLength(1), v.maxLength(LIMITS.filesAtBatch)) });
export type FilesAtRequest = v.InferOutput<typeof FilesAtRequest>;

/** Whether anybody else sees the files at some paths, or would see new ones there (`OthersSeeAnswer`). `folders`: new ones right in them. */
export const OthersSeeRequest = v.object({
	files: v.pipe(v.array(path), v.maxLength(LIMITS.filesAtBatch)),
	folders: v.pipe(v.array(path), v.maxLength(LIMITS.filesAtBatch)),
	/** Also whether the caller's own AI accesses get them (`AgentsGet`). */
	agents: v.optional(v.literal(true))
});
export type OthersSeeRequest = v.InferOutput<typeof OthersSeeRequest>;

/** Whether a file that is there may hold from now on what another held (`OverAnswer`). `hash`, `size`: of that. `mayBe`, `alike`: as a new file's. */
export const OverRequest = v.object({ fileId: id, hash, size: count, mayBe, alike: mayBe });
export type OverRequest = v.InferOutput<typeof OverRequest>;

/** What notes held (`hash`, `size`) until something else was put in their place on the caller's device, as `replaces` says of any other file. */
export const ReplacedRequest = v.object({ files: v.pipe(v.array(v.object({ fileId: id, hash, size: count })), v.maxLength(LIMITS.closedMost)) });
export type ReplacedRequest = v.InferOutput<typeof ReplacedRequest>;

/** Which of these files somebody is kept from, for a device that wonders whether a new file is one of them (`ClosedAnswer`). */
export const ClosedRequest = v.object({ fileIds: v.pipe(v.array(id), v.maxLength(LIMITS.closedMost)) });
export type ClosedRequest = v.InferOutput<typeof ClosedRequest>;

/** Which of these files a new one at `path` could show to somebody (`NewFileAnswer`). `hash`: of what the machine knows of each. */
export const NewFileRequest = v.object({ path, files: v.pipe(v.array(v.object({ fileId: id, hash })), v.minLength(1), v.maxLength(LIMITS.closedMost)) });
export type NewFileRequest = v.InferOutput<typeof NewFileRequest>;

export const PathSettingRequest = v.object({
	kind: v.picklist(['file', 'folder']),
	target: v.union([id, path]),
	level: v.nullable(v.literal('hidden'))
});
export type PathSettingRequest = v.InferOutput<typeof PathSettingRequest>;

/**
 * A standing question: the files matching `filter` (Bases filter subset, `LIMITS.filterChars` long at most), with the properties named in `props`
 * (a lenient one with a `base` may name the base's formulas as `formula.X`: see the answer item's `props`), and
 * a note's text when small with `text`, or its fingerprint with `textHash`, optionally sorted and limited.
 * `zoneOffset`: minutes ahead of UTC, for `today()`.
 */
export const SubscriptionSchema = v.object({
	id,
	filter: v.union([v.pipe(v.string(), v.minLength(1), v.maxLength(LIMITS.filterChars)), v.record(v.string(), v.unknown())]),
	props: v.optional(v.pipe(v.array(v.pipe(v.string(), v.maxLength(200))), v.maxLength(50))),
	text: v.optional(v.boolean()),
	/**
	 * Each note's text fingerprint, `textHash` in the answer's items (server 0.1.36+), on a subscription without
	 * `text`; its notes' items then change when only their text does. Older servers drop the key and send none.
	 */
	textHash: v.optional(v.boolean()),
	sort: v.optional(v.object({ prop: v.pipe(v.string(), v.maxLength(200)), desc: v.optional(v.boolean()) })),
	limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(500))),
	zoneOffset: v.optional(v.pipe(v.number(), v.integer(), v.minValue(-840), v.maxValue(840))),
	/** The subscriber's time zone (IANA, such as `Europe/Copenhagen`): `today()` and midnight follow daylight saving. */
	zone: v.optional(v.pipe(v.string(), v.maxLength(64), v.regex(/^[A-Za-z0-9_+\-/]+$/))),
	/**
	 * Which properties hold a note's location, in order: the first one a note has wins, at every note a linked
	 * location passes through (the vault's `Property Names` list for Location). The server adds `Location` last
	 * when it's missing; absent or empty reads `Location` alone (0.1.22+; older servers drop the unknown key and
	 * read `Location` alone).
	 */
	locationProps: v.optional(v.pipe(v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(200))), v.maxLength(10))),
	/**
	 * Follow an Obsidian view's filter (server 0.1.35+). Each leaf is evaluated in Obsidian 1.15.1's whole Bases
	 * language, by the rules of its own code (server 0.1.36+: every function and method, `* / %`, `x[i]`, regular
	 * expressions, links compared by the files they lead to, formulas and `this` with `base`). A leaf the server
	 * can't answer as Obsidian would for some file (one it can't parse, `image()`, `file.ctime`, `file.backlinks`,
	 * a note's `file.mtime` or `file.size`, an unknown function a plugin may add, links Obsidian reads
	 * differently, one reading a note the server couldn't read, one needing more work than the server allows…),
	 * an empty group, and a `not` of a lone `not` of several parts count as true, or as false where that keeps more
	 * notes; a leaf Obsidian itself fails on (a formula that refers to itself) leaves the note out, as Obsidian
	 * does. A note the server couldn't read (a frontmatter too large to read, say) is still matched by its path.
	 * Built so the answer holds every note the view shows in Obsidian 1.15.1, and maybe more; a difference between
	 * the server's reading of a note and Obsidian's that the server doesn't know of can still leave one out. The
	 * answer lists what it couldn't answer (`skipped`), and counts the notes it couldn't read (`unread`).
	 * Absent or false: strict, as before, where such a filter is refused. Older servers drop the key and stay strict.
	 */
	lenient: v.optional(v.boolean()),
	/**
	 * Lenient only (server 0.1.36+): the path of the `.base` file the view belongs to, as this device sees it. Its
	 * `formulas:` then work in the filter (`formula.…`), and `this` is that base, as when the base is opened in
	 * Obsidian. A base the person may not see, or that doesn't exist, is as if none were named: leaves reading
	 * `formula.…` or `this` are then listed in `skipped`. Only a path ending `.base` (any letter case) is taken.
	 * Ignored by a strict subscription; older servers drop the key and skip those leaves as before.
	 */
	base: v.optional(v.pipe(path, v.check((p) => p.toLowerCase().endsWith('.base'), 'not a .base file')))
});
export type SubscriptionSpec = v.InferOutput<typeof SubscriptionSchema>;
export const SubscribeRequest = v.object({ sub: SubscriptionSchema });
/** The token Google's push service gave the widget app, or null to stop pushes. */
export const PushTokenRequest = v.object({ token: v.nullable(v.pipe(v.string(), v.minLength(1), v.maxLength(4096))) });

/**
 * A command's own id, chosen by the device: the vault remembers applied ids for 7 days, and a command sent again
 * with the same id (a retry after a lost answer) returns the first result without being applied twice.
 */
const cmdId = v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(64)));
const propName = v.pipe(v.string(), v.minLength(1), v.maxLength(200));
const propText = v.pipe(v.string(), v.maxLength(2000));
const propList = v.pipe(v.array(propText), v.maxLength(200));
/** A list item to add or remove: matched as written (after YAML quoting is undone). */
const itemsByProp = v.pipe(v.record(propName, propList), v.check((r) => Object.keys(r).length <= 50, 'too many properties'));
/** A property value a command may write: text, a number, true/false, a list of texts, or null (empty). */
const PropValue = v.union([propText, v.number(), v.boolean(), propList, v.null()]);
const day = v.pipe(v.string(), v.regex(/^\d{4}-\d{2}-\d{2}$/));

/** A widget's small edits: the server makes them in the note, so every open editor sees them live. */
export const WidgetCommandSchema = v.variant('t', [
	/** Ticks or unticks the n-th to-do; `expect`: the to-do's text as the widget showed it. */
	v.object({ t: v.literal('toggle-task'), id: cmdId, fileId: id, n: count, done: v.boolean(), expect: v.optional(v.pipe(v.string(), v.maxLength(2000))) }),
	v.object({ t: v.literal('add-task'), id: cmdId, fileId: id, text: v.pipe(v.string(), v.minLength(1), v.maxLength(2000)) }),
	/**
	 * A new note (a calendar item) in a folder the widget sees, with properties as frontmatter. Give `name` (the
	 * note's name), or `title`: the server then names it the calendar's way (`nameForEvent`, from `Start`) and
	 * writes `Title` when the name can't be the title.
	 */
	v.pipe(
		v.object({
			t: v.literal('add-note'),
			id: cmdId,
			folder: v.pipe(v.string(), v.maxLength(500)),
			name: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(200))),
			title: v.optional(v.pipe(v.string(), v.maxLength(200))),
			properties: v.optional(v.record(propName, v.union([propText, v.number(), v.boolean(), propList]))),
			body: v.optional(v.pipe(v.string(), v.maxLength(64 * 1024)))
		}),
		v.check((c) => c.name !== undefined || c.title !== undefined, 'add-note needs a name or a title')
	),
	/**
	 * Edits only the named properties' lines in the note's frontmatter (keeping every other line, order, comments
	 * and list styles). Applied in this order: `remove`, `set`, `drop` (list items out), `add` (list items in).
	 * `expect`: the values the device last saw for properties it sets; one that differs now refuses the whole
	 * command with `changed`.
	 */
	v.object({
		t: v.literal('set-properties'),
		id: cmdId,
		fileId: id,
		set: v.optional(v.pipe(v.record(propName, PropValue), v.check((r) => Object.keys(r).length <= 50, 'too many properties'))),
		remove: v.optional(v.pipe(v.array(propName), v.maxLength(50))),
		add: v.optional(itemsByProp),
		drop: v.optional(itemsByProp),
		expect: v.optional(v.pipe(v.record(propName, v.unknown()), v.check((r) => Object.keys(r).length <= 50, 'too many properties')))
	}),
	/** Deletes a note as a sync commit does (it can be brought back from the deleted files). */
	v.object({ t: v.literal('delete-note'), id: cmdId, fileId: id }),
	/**
	 * Handwriting on one day: strokes (`@oxidian/drawing` stroke elements, in the day's units) added or replaced by
	 * id, and strokes removed by id, in `<Ink Folder>/<day>.md`. The note is made on the first stroke (its day's
	 * shape `[100, height]`, square without `height`) and deleted when its last stroke goes.
	 */
	v.object({
		t: v.literal('ink'),
		id: cmdId,
		day,
		height: v.optional(v.pipe(v.number(), v.minValue(1), v.maxValue(100_000))),
		add: v.optional(v.pipe(v.array(v.looseObject({ id: v.pipe(v.string(), v.minLength(1), v.maxLength(64)), type: v.literal('stroke') })), v.maxLength(2000))),
		remove: v.optional(v.pipe(v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(64))), v.maxLength(2000)))
	})
]);
export type WidgetCommand = v.InferOutput<typeof WidgetCommandSchema>;
export const WidgetRequest = v.object({ cmd: WidgetCommandSchema });

/**
 * The calendar views whose reminder rules a phone rings, each by its `.base` file's path and its name. Not said (an app
 * before this), or not as it should be: unknown, and Obsidian then rings every rule's reminder itself.
 */
export const RuleViewsSchema = v.fallback(
	v.optional(
		v.pipe(
			v.array(v.object({ base: v.pipe(v.string(), v.minLength(1), v.maxLength(1024)), view: v.pipe(v.string(), v.minLength(1), v.maxLength(500)) })),
			v.maxLength(50)
		)
	),
	undefined
);
export type RuleViews = NonNullable<v.InferOutput<typeof RuleViewsSchema>>;

/** The longest `fetchedAgo` that is believed. */
const FETCHED_AGO_MAX = 60 * 60_000;
/** What the report of an app that doesn't say it (0.5.3) is taken for: longer than a fetch and planning normally take. */
export const FETCHED_AGO_UNSAID = 5 * 60_000;

/**
 * The phone app's reminders: on or off, the moment (ms) up to which they're planned (null: none planned), and whose rules' they include.
 * `fetchedAgo`: how long ago (ms) the fetch they were planned from began, by a clock that nobody sets. Senseless (null here):
 * unknown, and `ruleViews` then counts as not said. Absent: an app from before it, which doesn't know (`FETCHED_AGO_UNSAID`).
 */
export const ReminderStatusRequest = v.object({
	on: v.boolean(),
	plannedUntil: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
	ruleViews: RuleViewsSchema,
	// (`optional` outside: a fallback stands in for a missing key, too.)
	fetchedAgo: v.optional(v.fallback(v.nullable(v.pipe(v.number(), v.minValue(0), v.maxValue(FETCHED_AGO_MAX))), null))
});

/** Messages a device sends over its socket, as JSON. */
export const ClientMessage = v.variant('t', [
	v.object({ t: v.literal('hello'), v: v.number() }),
	/** `sv`: the first segment's state vector; `svs`: every segment's, by key, for a note in segments. */
	/**
	 * `presence`: only the file's awareness, no document (a PDF's pointers: any file the person may read). A server
	 * released before this ignores it and refuses the file unless it's a note.
	 */
	v.object({ t: v.literal('open'), file: id, sv: b64, svs: v.optional(v.record(segKey, b64)), presence: v.optional(v.literal(true)) }),
	/**
	 * The device stopped having the note open. `left`: because its editor was closed (the person left the note), not
	 * let go while it stays on screen (Reading view, sync stopping): only that ends a new note's typing hold
	 * (servers 0.1.35+; a close without it never does).
	 */
	v.object({ t: v.literal('close'), file: id, left: v.optional(v.boolean()) }),
	/** Every live note edit this device made, up to the n-th, has been sent before this message. */
	v.object({ t: v.literal('mark'), n: count, run, caughtUp }),
	v.object({ t: v.literal('subscribe'), sub: SubscriptionSchema }),
	v.object({ t: v.literal('unsubscribe'), id })
]);

export type SetupRequest = v.InferOutput<typeof SetupRequest>;
export type ClaimRequest = v.InferOutput<typeof ClaimRequest>;
export type InviteRequest = v.InferOutput<typeof InviteRequest>;
export type SessionRequest = v.InferOutput<typeof SessionRequest>;
export type CommitRequest = v.InferOutput<typeof CommitRequest>;
export type MissingRequest = v.InferOutput<typeof MissingRequest>;
export type ClientMessage = v.InferOutput<typeof ClientMessage>;

/** Messages the server sends over a socket, as JSON. */
export type ServerMessage =
	/** `mark`: how many of this device's live note edits the server has (see the commit marker). */
	/** `version`: the server's release (0.1.17+; older servers send none). */
	/** `owed`: new files of this device wait for a mark of it, so it sends one once it has caught up, also with no edit to tell of. */
	| { t: 'welcome'; person: string; device: string; head: number; mark: number; version?: string; notices?: PersonNotice[]; owed?: true }
	/** A notice for this person, as it happens (0.1.19+). */
	| { t: 'notice'; notice: PersonNotice }
	| { t: 'head'; head: number }
	/** A subscription's first answer, after "subscribe". */
	/** `cursor`: more items follow; fetch them with `GET subscriptions/<id>?cursor=<cursor>`. `skipped`, `unread`: as in SubscriptionAnswer. */
	| { t: 'sub-answer'; id: string; version: number; items: SubscriptionItem[]; cursor?: string; skipped?: string[]; unread?: number }
	/** What changed in one of this device's subscriptions. */
	| { t: 'sub'; id: string; version: number; added: SubscriptionItem[]; changed: SubscriptionItem[]; removed: string[] }
	/**
	 * A note opened. One segment: `update` and `sv` as always. In segments: `keys` and each one's `svs`; what
	 * the device lacks then follows as one update frame per segment.
	 */
	| { t: 'opened'; file: string; update: string; sv: string; level: 'read' | 'edit'; layout: number; keys: string[]; svs?: Record<string, string>; presence?: true }
	/** A note's segments changed (split or joined): updates for the old ones are refused from now on. */
	| { t: 'layout'; file: string; layout: number; keys: string[] }
	| { t: 'closed'; file: string; reason: 'hidden' | 'deleted' }
	/**
	 * Something to fetch again, at most every `LIMITS.agentNudgeMs`: `agents`, one of this person's agents did something
	 * (`GET agents`); `folders`, the vault's exact folders or claims changed (`GET folders`); `held`, somebody else's change left files of
	 * this person's waiting for them (`GET held`). Older plugins ignore it.
	 */
	| { t: 'changed'; what: 'agents' | 'folders' | 'held' }
	| { t: 'error'; code: string; file?: string };

/** Any schema here, and what one parses to: for packages that check with `parse` without depending on valibot. */
export type Schema = v.GenericSchema;
export type Parsed<S extends Schema> = v.InferOutput<S>;

export function parse<T extends v.GenericSchema>(schema: T, value: unknown): v.InferOutput<T> | null {
	const result = v.safeParse(schema, value);
	return result.success ? result.output : null;
}

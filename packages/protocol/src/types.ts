export type VaultId = string;
export type PersonId = string;
export type DeviceId = string;
export type FileId = string;
/** Lower-case hex SHA-256. */
export type Hash = string;

/** What someone may do with a file. Ordered: hidden < read < edit. */
export type Level = 'hidden' | 'read' | 'edit';
export const LEVEL_ORDER: Record<Level, number> = { hidden: 0, read: 1, edit: 2 };
export const stricter = (a: Level, b: Level): Level => (LEVEL_ORDER[a] <= LEVEL_ORDER[b] ? a : b);

/** Whether a file belongs to the whole vault or to one person (their settings, their trash). */
export type Scope = 'vault' | 'person';

/**
 * What a device keeps of a part of the vault: everything (`keep`, the default), placeholders that download when
 * used (`demand`, "On demand"), or nothing (`skip`, "Not on this device"). Chosen per device, never sent to the
 * server (see sync-client's `device-modes.ts`); listed here so a ready vault's join file can carry the choices.
 */
export const DEVICE_MODES = ['keep', 'demand', 'skip'] as const;
export type DeviceMode = (typeof DEVICE_MODES)[number];

/** Notes are Yjs documents; everything else is a list of chunks. */
export type FileKind = 'note' | 'blob';

export interface ChunkRef {
	hash: Hash;
	size: number;
}

/** What the server and the devices read out of a file, with the same parser. */
export interface FileFacts {
	properties: Record<string, unknown>;
	tags: string[];
	links: string[];
	embeds: string[];
	/**
	 * Files it shows in another way than by an embed (metadata shows.ts): pictures in the properties, what stands in Oxidian's own blocks.
	 * One that ends in `|?` it may only name; `*` stands for others, that couldn't be told. Absent: none.
	 */
	shows?: string[];
	/** The file holds code that plugins run (dataviewjs, scripts). */
	hasCode: boolean;
}

export const EMPTY_FACTS: FileFacts = { properties: {}, tags: [], links: [], embeds: [], hasCode: false };

/** One file as the server describes it to a device that may see it. */
export interface FileMeta {
	fileId: FileId;
	path: string;
	kind: FileKind;
	scope: Scope;
	owner: PersonId;
	version: number;
	/** Blob: hash of the whole content. Note: empty. */
	hash: Hash;
	size: number;
	mtime: number;
	deleted: boolean;
	level: Level;
	/** Blob only: the chunks, in order. */
	chunks?: ChunkRef[];
}

/** One numbered action in a vault's log, as a reader may see it. */
export type LogEntry =
	| { seq: number; action: 'put'; file: FileMeta }
	| { seq: number; action: 'note'; file: FileMeta }
	/** `from`: always empty. A device finds what it has of the file by its id. */
	| { seq: number; action: 'rename'; file: FileMeta; from: string }
	| { seq: number; action: 'delete'; file: FileMeta }
	/** The reader lost access: remove the file without the trash. `path`: always empty, as `from`. */
	| { seq: number; action: 'hidden'; fileId: FileId; path: string };

/** What `GET changes` and `GET snapshot` also say, to an agent's machine alone. */
export interface AgentAudience {
	/**
	 * Nothing the workspace gets can open to anybody by being taken for a new file: each other person either sees every file
	 * it gets, or would see no new file anywhere it may write. Absent: that isn't so, or can't be told, or an older server.
	 * → NOTE: "a new file" is one that says nothing of itself. Where a rule keeps all but what has a tag or a property from
	 *   somebody, a file that gets it opens, and so does a new one that has it.
	 */
	oneAudience?: true;
	/**
	 * What the workspace makes new waits until its person shares it, wherever anybody else would get it (`Agent.includePrivate`): its machine
	 * needn't hold a new file back for what may be in it. Absent: that isn't so, or an older server.
	 */
	newWaits?: true;
}

/** What a device has of a note: the state vector (base64) of each of its segments, by segment key. */
export type NoteHas = Record<string, string>;

export type CommitOp =
	| {
			op: 'put';
			path: string;
			/** Absent: a new file. */
			fileId?: FileId;
			/** The version this change was made on; null for a new file. */
			base: number | null;
			hash: Hash;
			size: number;
			mtime: number;
			chunks: ChunkRef[];
			/** Of one that is there: what it held is not in it any more, as something else was put in its place. A new file may hold it now. */
			replaces?: true;
			/**
			 * Of a new file: those it may be, that are missing on this device or went lately, and those it's a copy of as another kind of file. If
			 * one of them is closed to somebody, this one stays so until its person shares it. Always there, empty when it's none of them: a device
			 * that looked says so. (Older servers don't know any of these.)
			 */
			mayBe?: FileId[];
			/** Those of `mayBe` whose text it has, with changes made to it. That counts wherever it is now, unlike a name. */
			alike?: FileId[];
			/** Those of `mayBe` that are at their place, with something else in them: this one is a copy of what they held, and their folder stays the one it is. */
			stays?: FileId[];
			/** All of `mayBe` are closed to somebody, and there are more such than it may list. */
			mayBeMore?: boolean;
			/** Files that are there and hold the same: if one of them is closed to somebody, others get this one a little later. */
			copyOf?: FileId[];
			/**
			 * Of a new file: the one it is, that was deleted elsewhere while it was written in on this device. Whoever was kept from that waits
			 * for this one until its person shares it. Only for a server that says it knows this (`ClosedAnswer.takesBack`).
			 */
			was?: FileId;
	  }
	| {
			op: 'note';
			path: string;
			/** A new note's first Yjs state, base64. */
			update: string;
			mtime: number;
			/** A large note: one Yjs state per segment, in order (then \`update\` is ignored). */
			segments?: string[];
			/** Obsidian made it empty: held from others while it's typed, whatever it holds now (servers 0.1.35+). */
			madeEmpty?: boolean;
			/** A PDF's annotations note that its device sent before with no answer, as it was then. Answered by `CommitResult.had`. */
			unanswered?: boolean;
			/** As a `put`'s. */
			mayBe?: FileId[];
			alike?: FileId[];
			stays?: FileId[];
			mayBeMore?: boolean;
			copyOf?: FileId[];
			was?: FileId;
	  }
	/**
	 * `has`: what the device has of a note, a state vector (base64) for each of its segments. A note's `base` says nothing of what is in
	 * it: with text in it that the device hasn't got, nothing is deleted, and the answer is `conflict` with the file as it is. Without
	 * it (a device from before it, or one that never had the text) the server goes by what it told the device (`VaultCore.unheard`).
	 * A server from before it takes no notice.
	 */
	| { op: 'delete'; fileId: FileId; base: number; has?: NoteHas }
	/**
	 * `unseen`: the device found it moved, with nothing that told of it. What that would open to whoever
	 * couldn't see it waits for its owner to share it. `read`: how far
	 * the device had read the log when its person moved it. A file that was closed after that waits as well.
	 */
	| { op: 'rename'; fileId: FileId; to: string; base: number; unseen?: boolean; read?: number }
	/**
	 * The caller renamed a folder: their folder settings move with it (send it before that folder's renames). `unseen`: found by a device,
	 * with nothing that told of it. Closed as a whole at its old place, it's marked Private at the new one, unless somebody else has one of
	 * the files that are in it now and came from elsewhere (`joined`; `many`: more than `LIMITS.mayBeMost`). `read`: as a `rename`'s.
	 */
	| { op: 'folder'; from: string; to: string; unseen?: boolean; read?: number; joined?: { fileId: FileId; to: string }[] | 'many' };

/**
 * A Private mark an owner set in the Sharing view: on one of their files (`target` is its id, so it follows renames)
 * or on a folder (`target` is its path, matched in any letter case; it moves with the owner's folder renames).
 * It covers only its owner's own files, and combines with their rules: the strictest wins.
 */
export interface PathSetting {
	kind: 'file' | 'folder';
	target: string;
	level: 'hidden';
}

/** A folder its person marked Private, with nothing in it any more though it had (`GET sharing/look-back`; an older server: 404). */
export interface LeftMark {
	/** As marked. */
	folder: string;
	/** The folder its files seem to be in now, which isn't Private as a whole; null when they aren't found together anywhere. */
	now: string | null;
	/** Some of its files that are in `now`, a hundred at most. */
	files: FileId[];
}

/** One person's access to one of the reader's own files, as the Sharing view shows it. */
export interface SharingAccess {
	person: PersonId;
	level: Level;
	/** Opening up to this level once `loosenAt` passes (the 30-second waits). */
	pending: Level | null;
	loosenAt: number | null;
	/** Kept strict after someone else's change, until the owner shares it as it is now. */
	held: boolean;
}

/** One file the reader can see, for the Sharing view. */
export interface SharingEntry {
	fileId: FileId;
	/** Where the reader sees it (with its owner's name added after a clash). */
	path: string;
	owner: PersonId;
	/** What the reader may do with it. */
	level: Level;
	/** The reader's own files only: who else gets it, and why. */
	mine?: {
		access: SharingAccess[];
		/** The note says `Private: true`. */
		property: boolean;
		/** It can't be read as a whole (a property that stands twice, say), and it's closed by that. */
		unreadable?: Unreadable;
		/** The reader's Sharing-view settings that cover it (its own, and its folders'). */
		settings: PathSetting[];
		/** Ids of the reader's rules whose filter matches it (for anyone). */
		rules: string[];
		/** New, waiting for its device's live edits before its first 30 seconds start. */
		waiting: boolean;
		/** One of those that waits for the reader now, as it couldn't be told which note it belongs to (`HeldFile.unclear`; never from an older server). */
		unclear?: true;
		/** Made by an AI access that has the reader's Private files, and kept from everybody until they share it (`HeldFile` `agent-made`). */
		agentMade?: true;
		/** It waits for the reader to share it, as no note of theirs embeds it (`HeldFile.unshown`; never from an older server). */
		unshown?: true;
	};
}

export interface SharingTree {
	/** The server's clock, for counting down `loosenAt`. */
	now: number;
	entries: SharingEntry[];
	/** All of the reader's settings, including folders with none of their files in them now. */
	settings: PathSetting[];
}

/**
 * A note's frontmatter block, exactly as written (empty when it has none), at its current version: what an on-demand
 * placeholder holds of the note on a device that hasn't downloaded it.
 */
export interface NoteHead {
	fileId: FileId;
	version: number;
	head: string;
}

/** `POST files/at`: what the server has at some paths at this moment, as the caller sees them. */
export interface FilesAtAnswer {
	/**
	 * By path as it was asked, spelled in the same letter case. `hash`: a note's is the SHA-256 of its text as UTF-8, null when the
	 * text is over `LIMITS.noteTextsNoteMax`; any other file's is its content hash (over its chunks' hashes).
	 * `changed`: when the server got its last change (saved, moved, or opened to the caller), ms since epoch by the server's
	 * clock; at times a little late. Missing from a server before it, and when it isn't known. For somebody who has only just
	 * joined, or an agent whose folders were widened, it is the file's last change, not when they got to see it.
	 */
	files: Record<string, { kind: FileKind; hash: string | null; changed?: number }>;
	/** Paths where the caller sees no file. */
	none: string[];
	/** Paths not looked at, as the notes read came to `LIMITS.noteTextsBytes`: to be asked for again. */
	later: string[];
}

/** Whether anybody but the person who asks sees a file: never who, nor how many. */
export type OthersSee = boolean | 'unknown';

/**
 * Whether an AI access of the person who asks gets the file at a path, or a new one there: `true`, or what keeps it back from all of
 * their accesses that work now.
 *
 * - `no-folder`: no access was given a folder it lies in.
 * - `not-there`: there is no file, and nothing would go there.
 * - `hidden`: it is of a kind that is never given, such as a hidden folder.
 * - `private`: somebody else doesn't see it, and the access goes without Private files.
 * - `new`: it is new, and waits for a moment as any new file does.
 */
export type AgentsGet = true | 'no-folder' | 'not-there' | 'hidden' | 'private' | 'new';

/** `POST files/others`, by path as asked. */
export interface OthersSeeAnswer {
	files: Record<string, OthersSee>;
	folders: Record<string, OthersSee>;
	/** Only when asked for with `agents`. A path that can't be told is left out. Missing from an older server. */
	agents?: { files: Record<string, AgentsGet>; folders: Record<string, AgentsGet> };
}

export type CommitResult =
	/** `waits`, on one of a commit's: something new waits for the caller, or was marked Private for them (`GET held`). */
	| { ok: true; fileId: FileId; version: number; waits?: true }
	/** `joined`, with `path-taken`: a PDF's second annotations note, which is in `current` now with all it held: nothing of it is left to keep. `had`: for an
	 * `unanswered` op, the text that note got from this device before (its SHA-256). Nothing was done with what the op brought: it's an edit of that text, for its device to make. */
	| { ok: false; code: import('./errors').ErrorCode; current?: FileMeta; joined?: true; had?: string };

/**
 * `POST files/over`: `edit`, it's a change like any other; `replace`, the caller's file there goes, and what is there now goes up as a new
 * one; `beside`, the file is somebody else's and stays as it is, and what is there now goes to a name beside it. An older server: 404.
 */
export interface OverAnswer {
	over: 'edit' | 'replace' | 'beside';
}

/** `POST files/closed`: those of the files asked about that somebody is kept from, also of ones that went lately. An older server: 404. */
export interface ClosedAnswer {
	closed: FileId[];
	/** This server knows `CommitOp.was`. Missing from an older one. */
	takesBack?: true;
	/** So are copies in lanes, whose original somebody is kept from or not: a new file that may be one of those (`CommitOp.mayBe`) is tied to it. As above. */
	copies?: true;
}

/**
 * `POST files/new`, asked by an agent's machine: of the files that a new one may be or hold a part of, those that somebody would get to see
 * by it who doesn't have them, or of which that can't be told. An older server: 404.
 */
export interface NewFileAnswer {
	shows: FileId[];
}

/** A folder that is Private since it was found under another name, or its files were (`GET held`). */
export interface MarkedFolder {
	folder: string;
	/** The name it had. */
	was: string;
}

/**
 * What closes a note that can't be read as a whole.
 * - It says Private, in a line of properties that can't be read (`says-private`), or of some that aren't at its top (`off-top`).
 * - It says nothing of that: its properties can't be read (`as-it-was`), or a link or a tag in it is too long to read (`long-link`). So
 *   whoever didn't have it doesn't get it, nor does somebody for whom its owner has a rule that only its properties could answer.
 */
export type Unreadable = 'says-private' | 'off-top' | 'as-it-was' | 'long-link';

/** A note of the asker's that others, or some of them, don't get as it can't be read as a whole (`GET held`). */
export interface UnreadNote {
	fileId: FileId;
	path: string;
	why: Unreadable;
}

/** After an update the server read every note again: how many of the asker's files others don't get any more, and when that was over (`GET held`). */
export interface UpdateLeft {
	files: number;
	/** How many stay with somebody, who changed them or shows them in a note of theirs. One may have left others, too. */
	stay?: number;
	at: number;
}

export interface Person {
	personId: PersonId;
	name: string;
	admin: boolean;
	removed: boolean;
	/**
	 * Their sync colour (`#rrggbb`), set by their own devices from the "Cursor colour" setting (0.1.32+). Absent
	 * until one of their devices has sent it, and from older servers: then a colour is worked out from the id.
	 */
	color?: string;
}

export interface Device {
	deviceId: DeviceId;
	personId: PersonId;
	name: string;
	revoked: boolean;
	/**
	 * 'widget': the phone app's limited key (absent from servers before 0.1.21, which treat every device as full).
	 * Servers before 0.1.36 also sent `folders`, the only folders such a key then saw.
	 */
	kind?: 'full' | 'widget';
	/** When the device last signed in (ms); absent until it signs in on a server that records it. */
	lastSeen?: number;
	/**
	 * The build it reported when it last signed in (`SessionRequest.build`): Oxidian's version for a full device,
	 * the companion app's own for a widget key. Absent until it signs in on a server that records it (0.1.32+).
	 */
	build?: string;
}

/**
 * Whether the devices that sync one file are on a given build or later (`GET files/<id>/builds`, 0.1.32+), so a
 * device writes something new into the file only when every other one keeps it. Counts only, never which devices:
 * a reader isn't shown other people's devices.
 */
export interface FileBuilds {
	/**
	 * The devices counted: every full device, not removed, of each person who may read the file now or once a
	 * sharing wait ends; and, when the request names a companion build, their widget keys (before server 0.1.36,
	 * only those whose folders held the file).
	 */
	devices: number;
	/** How many of them last reported an older build, or none at all (see `buildAtLeast`). */
	behind: number;
}

/**
 * Something a person's devices are told about: a device joined as them with their recovery link
 * ('recovery-used'), or with a join link someone else made for them ('device-joined'); or one of their phones (a
 * widget key) made a join link that adds a full device or a person ('phone-link'), or set up its link confirmation
 * (registered its step-up key) more than 10 minutes after it was paired ('step-up-key'), which someone holding the
 * phone's leaked key could do first; or one of their devices made a workspace for an AI agent ('agent-made'), which gives
 * whoever holds its key part of what they see. `deviceId` and `deviceName` are the device that joined, or that did it.
 * → GOTCHA: only plugins from 0.6.2 show 'phone-link' and 'step-up-key' as themselves, and one from before agents shows
 *   'agent-made' as news about the device; up to 0.6.1 every kind but 'device-joined' reads as a recovery link used. So the
 *   server sends those three only to devices that reported 0.6.2 or later, and holds them back from older ones
 *   (server/src/core/people.ts `showsPhoneNotices`).
 */
export interface PersonNotice {
	id: number;
	kind: 'recovery-used' | 'device-joined' | 'phone-link' | 'step-up-key' | 'agent-made';
	deviceId: DeviceId;
	deviceName: string;
	at: number;
	/** 'device-joined': the name of the person who made the link. */
	by?: string;
	/** 'phone-link' only: the kind of link the phone made (a device of the person's own, or a new person). */
	link?: 'device' | 'person';
	/** 'agent-made' only: the workspace's name. */
	agent?: string;
}

/**
 * The kinds of invite: 'person' adds someone new; 'device' adds a full device to a person; 'widget' pairs a
 * phone app with a limited key. A 'person' or 'device' code can also be used by the phone app (`ClaimRequest.phone`),
 * which then gets a limited key and a second code for an Obsidian vault on the same phone.
 */
export type InviteKind = 'person' | 'device' | 'widget';

/** An invite that hasn't been used and hasn't expired, as listed in settings (to its maker, or to any admin). */
export interface OpenInvite {
	/** Names the invite to `cancelInvite`; can't be used to join. */
	id: string;
	/**
	 * The code, only for whoever made the invite. An admin listing someone else's invite gets no code: with a
	 * person's own link an admin could join as them, and the person wouldn't be told.
	 */
	code?: string;
	kind: InviteKind;
	/** Who it adds a device to; null for a new person. */
	personId: PersonId | null;
	/** When it stops working (ms). */
	expires: number;
	/** When it was made (ms); 0 for invites made before servers recorded it. */
	created: number;
}

/**
 * What a join page may show about a join code without using it up: who it's for and who made it. The server
 * answers null for a code that is used, expired, cancelled, a recovery code, or never existed.
 */
export interface JoinInfo {
	kind: 'person' | 'device';
	/** The person a device joins as; absent for a new person. */
	personName?: string;
	/** That person's id, so an already-paired phone can tell whether a link is for the person it's paired as. */
	personId?: string;
	/** Who made the link. */
	by: string;
	/** The vault's folder name on the device that made the link: the suggested folder name on the new device. */
	vaultName: string;
	expires: number;
	/**
	 * The oldest release of the Windows setup program that is fit for use (`SETUP_OLDEST`), added by the server to
	 * `/info`: one after 0.2.0 that is older asks the person to download it again. Absent from an older server.
	 */
	setupOldest?: string;
}

/**
 * GET `/join/<vault>/<code>/folders` (server 0.1.31+): the vault's top-level folders, for the setup program's
 * onboarding step (a new person's name, this device's name, what it keeps). It is also that step's GATE: the
 * choices are applied by the vault's own synced copy of the plugin, so a 200 means they will be. Refusals, checked
 * in this order:
 * - 409 `{"error":"invite-used"}`: the code can't be used (used, expired, cancelled, a widget or recovery code, a
 *   removed person's link, an unknown vault). Nothing to set up.
 * - 409 `{"error":"plugin-too-old"}`: the vault's copy of Oxidian is older than `JOIN_CHOICES_PLUGIN` (or has none
 *   synced): it would ignore every choice. Skip the WHOLE step and write the join file without choices.
 * - 403 `{"error":"forbidden"}`: a device code made by someone for another person's device (the answer would show
 *   the maker that person's own folders). Skip the folder choice; a device name may still be written.
 * - 404: a server older than 0.1.31. Skip the whole step, as for `plugin-too-old`.
 *
 * With `?nested=1` the answer is `JoinNestedFolders` instead (every depth); without it, always this one.
 */
export interface JoinFolders {
	/**
	 * Each top-level folder holding at least one file both the joiner and the code's maker may see, by name
	 * (case-insensitively, A to Z), at most `LIMITS.joinFoldersMax`. A person code counts what a newcomer sees now
	 * (files in their first 30 seconds don't count yet). Hidden folders (`.obsidian`, `.trash`…) and files at the
	 * vault's top level are left out. May be up to a minute old.
	 */
	folders: JoinFolder[];
}

/** One top-level folder: its name (a path of one part, as `JoinFolderChoice.path` takes it) and what's in it. */
export interface JoinFolder {
	name: string;
	/** Files in it, at any depth (hidden subfolders' too), that the joiner would get. */
	files: number;
	/**
	 * The total size of its files other than notes, in bytes: roughly what keeping it here downloads. Notes count
	 * as 0 (the server keeps them as edits, and knows no size for them); they're small next to pictures and PDFs.
	 */
	bytes: number;
}

/**
 * GET `/join/<vault>/<code>/folders?nested=1` (server 0.1.33+): the vault's folders at EVERY depth, for a setup
 * program that shows them as a tree. The same gate, refusals, privacy and one-minute keeping as `JoinFolders`
 * (which stays the answer without `?nested=1`, unchanged for setup programs already out).
 *
 * → GOTCHA: a server older than 0.1.33 ignores `?nested=1` and answers `JoinFolders`, whose entries carry no
 *   `path`. Those are top-level folders: read a missing `path` as `name` and the answer is a tree one level deep.
 */
export interface JoinNestedFolders {
	/**
	 * Each folder, at any depth, holding at least one file both the joiner and the code's maker may see (counted as
	 * for `JoinFolders`). Ordered part by part, each part case-insensitively A to Z, so a folder's subfolders follow
	 * it straight away (`Notes`, `Notes/Deep`, `Notes b`). Hidden folders (a part starting with `.`) are left out with
	 * everything under them, at any depth. At most `LIMITS.joinFoldersMax`: the top level first (its first ones, as
	 * `JoinFolders`), then each deeper level only if all of it fits; a level that doesn't is left out with everything
	 * deeper, and the folders above it carry `more`. So every listed folder's parent is listed too, and no folder
	 * shows only some of its subfolders. Its top-level entries are worked out as `JoinFolders`' folders are, but the
	 * two shapes are kept apart (a minute each), so two answers may differ by what changed in between.
	 */
	folders: JoinNestedFolder[];
}

/** One folder of `JoinNestedFolders`: where it is (as `JoinFolderChoice.path` takes it), and what's in it. */
export interface JoinNestedFolder extends JoinFolder {
	/**
	 * Its full path, parts joined by `/`, with no `/` at either end; its last part is `name`. Folders differing only
	 * in letter case are one, each part spelled as the first in A-to-Z order, so a child's path starts with its
	 * parent's path and a `/`.
	 */
	path: string;
	/**
	 * It has subfolders that weren't listed: the answer reached `LIMITS.joinFoldersMax` at their depth (server
	 * 0.1.33+; absent otherwise). They are chosen with it (a choice covers everything below), and can't be chosen
	 * about one by one.
	 */
	more?: true;
}

/**
 * What `/join/<vault>/<code>/folders` adds with `&files=1` (to either answer), for a setup program that offers a mode
 * per file: the files themselves, filtered exactly as the folders are (what both the joiner and the code's maker may
 * see). Without `files=1` neither field is sent, nor to a setup program older than `SETUP_OLDEST`; a server that
 * doesn't know `files=1` sends neither either.
 */
export interface JoinFilesListing {
	/**
	 * Each such file, ordered part by part as the folders are (case-insensitively A to Z), at most
	 * `LIMITS.joinFilesMax`. Files in or under a hidden folder (a part starting with `.`) are left out, as the folders
	 * leave those out; files at the vault's top level are listed.
	 */
	files?: JoinListedFile[];
	/** More files were there than `LIMITS.joinFilesMax`: `files` holds the first of them only. Offer folders only. */
	filesTruncated?: true;
}

/** One file of `JoinFilesListing`: its path (as `JoinFolderChoice.path` takes it) and size in bytes. */
export interface JoinListedFile {
	path: string;
	size: number;
}

/** Who is signed in, as carried in a session token or socket ticket. */
export interface Principal {
	vault: VaultId;
	person: PersonId;
	device: DeviceId;
}

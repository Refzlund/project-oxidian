/** Constants both ends read. Change one here and the plugin, the server and the tests all follow. */
export const LIMITS = {
	/**
	 * A device gathers an open note's edits this long before sending them (the first after a pause goes at once).
	 * → KEY: short on purpose: two people in one note must see each other type live. 1.5 s (until 2026-12-16)
	 *   kept to a 1,000-request hour but made collaboration feel seconds behind; see Sync (design) → Staying cheap.
	 */
	liveBatchMs: 50,
	/** A device's cursor goes out at most this often while it moves (the latest position). */
	awarenessMs: 50,
	/** While typing, a device tells the server how far its edits got at most this often (sooner when a new file waits). */
	markEveryMs: 30_000,
	/**
	 * While a note is being typed in, its log entry (which makes every device without it open fetch it) is written
	 * at most this often; devices with it open get every edit at once anyway.
	 */
	noteLogMs: 30_000,
	/**
	 * A new note's first logged change waits at most this long after its creation, not `noteLogMs`: Obsidian makes a
	 * note empty and its first text follows, which a device without the note open learns of only from the log.
	 * → NOTE: one log entry more per new note; typing after it is gathered by `noteLogMs` as before.
	 */
	noteFirstLogMs: 2_000,
	/**
	 * While a device's socket is down, it reads the server's log this often (log only, no disk scan), so a change made
	 * elsewhere doesn't wait for the next full pass (a minute): 360 reads an hour while disconnected, none once the
	 * device is removed or its Oxidian too old to connect. The socket is tried again only when a read gets through
	 * after reads that didn't, and keeps its backoff, so a socket blocked where HTTP works costs no extra tickets.
	 */
	offlinePollMs: 10_000,
	/**
	 * Files synced at once, per device kind: the requests of a small file are latency, not bandwidth, so a few in
	 * flight go nearly that many times faster. Leaves room in a browser's 6 connections per host for live notes and
	 * the rest; a phone holds whole files in memory while reading them, so it runs fewer.
	 */
	transfersDesktop: 4,
	transfersMobile: 2,
	/**
	 * Most file bytes held at once across the files syncing together, so large files never stack up in memory (a
	 * chunk is up to `chunkMax`; the Worker holds each one whole, in an isolate of 128 MB). A file counts as its size,
	 * at most one chunk where files stream from disk (its chunks go one at a time), its whole size where they're read
	 * whole (a phone: `VaultFs.readsWhole`); one larger than this runs alone.
	 */
	transferBytes: 32 * 1024 * 1024,
	/** Most bytes a device holds of notes that it fetched before their turn, and as many again of small files. */
	aheadBytes: 8 * 1024 * 1024,
	/** FastCDC chunk sizes, in bytes. */
	chunkMin: 512 * 1024,
	chunkAvg: 2 * 1024 * 1024,
	chunkMax: 16 * 1024 * 1024,
	/** Most chunk hashes one "which are missing?" request may ask about. */
	missingBatch: 1000,
	/** Most operations in one commit. */
	commitBatch: 200,
	/** Files a new one says it may be (`CommitOp.mayBe`), and files from elsewhere in a moved folder (`joined`). Of more, it says so. */
	mayBeMost: 50,
	/** Files asked about in one `files/closed`, or told of in one `files/replaced`. */
	closedMost: 1000,
	/** Most log entries one changes request returns. */
	changesPage: 500,
	/** How long a socket ticket lasts. */
	ticketMs: 60_000,
	/** How long an HTTP session token lasts. */
	sessionMs: 10 * 60_000,
	/** How far a device's signed time may be from the server's. */
	clockSkewMs: 5 * 60_000,
	/**
	 * How long a new note made EMPTY is held from other people after its owner's last edit to it, by default
	 * (`noteHoldChoices`): Obsidian makes a new note empty and its name and first words are typed after, so there is
	 * time to add `Private: true` before they leave. Also how long a new attachment from a device before it marked
	 * after its commits is held (see `Files.holdNew` on the server).
	 */
	holdMs: 30_000,
	/**
	 * The lengths a person may choose for that hold of their own new empty notes ("Hold my new notes from others
	 * while I type their name"): 30 s (the default), 5 s, or none.
	 */
	noteHoldChoices: [30_000, 5_000, 0],
	/**
	 * How long any other new file is held from other people: a note made with its text (its `Private` is read from
	 * that first upload), or an attachment, counted from its device's first mark after its commit (which brings the
	 * embed typed with it). Only for a device that says it sends that mark (`markAfter`); an older one's new files are
	 * held `holdMs`, as every new file was (see `Files.holdNew` on the server).
	 */
	newFileHoldMs: 1_000,
	/** How long an owner's loosening waits for a quiet file. */
	loosenQuietMs: 30_000,
	/** Conflict copies per file per day, and per sync pass. */
	conflictsPerFileDay: 3,
	conflictsPerPass: 20,
	/** Conflict copies in the whole vault (made by any device) past which no more are made until someone allows it. */
	conflictsInVault: 200,
	/** Largest WebSocket message, in bytes (Cloudflare allows 32 MiB; we stay well under). */
	messageMax: 1024 * 1024,
	/** Largest Yjs update part. */
	updatePartMax: 512 * 1024,
	/** Segment sizes for live notes, in UTF-16 code units of text. */
	segmentTarget: 256 * 1024,
	segmentSplitAt: 512 * 1024,
	segmentHardCap: 1024 * 1024,
	/**
	 * A new note larger than this (in characters) syncs as a whole file, without live editing. Its first upload
	 * carries every segment in one commit, which has to fit through the Worker and the Durable Object's call limits.
	 */
	noteLiveMax: 16 * 1024 * 1024,
	/**
	 * `POST notes/texts` (the setup program's note download): most ids one request may name; the UTF-8 bytes of
	 * note text one answer carries before the rest go to `later`; and the largest
	 * note it sends at all, in UTF-8 bytes: a larger one is listed in `large` and left for Oxidian to fetch in
	 * segments. Together they keep an answer, and the Durable Object building it, far under its 128 MB.
	 */
	// → GOTCHA: servers up to 0.2.0 refuse more than 100 ids (`bad-request`): a client sending more must fall back.
	noteTextsBatch: 500,
	noteTextsBytes: 4 * 1024 * 1024,
	noteTextsNoteMax: 2 * 1024 * 1024,
	/**
	 * `POST notes/states` (a device that has many notes to fetch for the first time): most notes one request may name; the
	 * bytes of Yjs state one answer carries before the rest go to `later`; and the most of one note, which is listed in
	 * `large` past it and fetched by itself. Lower than for the texts: the vault reads each note into a document of its own,
	 * and everybody else waits until the answer is made. That is also why the rest goes to `later` after so many large ones:
	 * they add nothing to the answer, and one that was edited a great deal takes the longest to read.
	 */
	noteStatesBatch: 200,
	noteStatesBytes: 2 * 1024 * 1024,
	noteStatesNoteMax: 1024 * 1024,
	noteStatesLarge: 4,
	/** Most paths one `POST files/at` may name. The notes it hashes are held to `noteTextsBytes` and `noteTextsNoteMax`. */
	filesAtBatch: 1000,
	/** Most paths one `GET snapshot` may name (`below`). Of more, a client asks for the whole list. */
	belowMost: 100,
	/** Memory budget for loaded note segments on the server, in bytes. */
	noteMemoryBudget: 32 * 1024 * 1024,
	/** Updates stored for a note before it's compacted into one. */
	compactEvery: 200,
	/** Invites expire after a day. */
	inviteMs: 24 * 3600_000,
	/** A new person's first link lasts longer: people don't always act on an invite the same day. */
	personInviteMs: 7 * 24 * 3600_000,
	/** Batcher: how often small writes go out. */
	batchMs: 1000,
	/**
	 * The longest filter of a sharing rule or a subscription, all of it as JSON, in UTF-16 code units; one text or groups. A
	 * calendar view's is the longest anything but a hand writes: its base's, of which the server reads 256 KB
	 * (`BASE_READ_MAX`). It leaves room for 15,000 folders in a row.
	 * → GOTCHA: servers up to 0.11.13 take a filter that is one text up to 4000 characters.
	 */
	filterChars: 500_000,
	/** The filters of all of a person's sharing rules together: each is asked of every file of theirs. */
	rulesChars: 1_000_000,
	/** A person's or a device's name, in UTF-16 code units after trimming (the server refuses longer). */
	nameMax: 80,
	/**
	 * How many days a file "On demand" may stay unused on a device before it goes back to a placeholder: the
	 * default, and the most a device may choose (0 means never).
	 */
	demandDays: 7,
	demandDaysMax: 90,
	/**
	 * Most folders the setup program is offered (`/join/…/folders`, with or without `?nested=1`) and most `folders`
	 * choices a join file carries: one number, so a choice for every folder offered fits.
	 * → NOTE: not raised for the nested tree: a vault's copy of Oxidian drops the choices past its own build's number
	 *   (those folders are then kept), so a larger offer would quietly lose choices on every copy already out.
	 */
	joinFoldersMax: 500,
	/**
	 * Most `folders` choices a join file carries (`joinFileChoices` drops the rest: those paths are kept). Larger than
	 * `joinFoldersMax` because the phone app and the setup program also choose per FILE, not only per folder offered.
	 * → GOTCHA: a vault's copy of Oxidian from before this number reads only its first `joinFoldersMax` choices. A
	 *   writer giving more than that must know the vault's copy is new enough, or put the choices that matter first.
	 */
	joinChoicesMax: 5000,
	/**
	 * Most files `/join/…/folders?files=1` lists (`JoinFilesListing`); past it the answer says `filesTruncated` and
	 * the setup program offers folders only.
	 */
	joinFilesMax: 20_000,
	/**
	 * `POST chunks/bundle` (and a phone's `presync/<code>/chunks/bundle`): most hashes one request may name, and most
	 * chunk bytes one answer carries; a hash past that is answered absent, to be asked for again. Equal to `chunkMax`,
	 * so the first chunk that may be sent always fits an answer, and asking again always gets somewhere.
	 * → NOTE: 32 keeps one answer's subrequests (the vault check, one vault call and a read per chunk) well under the
	 *   Workers free plan's 50.
	 */
	chunkBundleMax: 32,
	chunkBundleBytes: 16 * 1024 * 1024,
	/** Safety brake: a pass that would delete more than this share of the vault stops and asks. */
	deleteBrakeShare: 0.5,
	deleteBrakeMin: 20,

	// ── Agents (agents.ts) ──
	/** The latest end a workspace may be given, in days from now. Unless one is chosen it has none (`NO_END`). */
	agentDaysMax: 365,
	/** Folders one workspace may name. */
	agentFoldersMax: 50,
	/** Most hidden folders chosen for one workspace (`Agent.hidden`). */
	agentHiddenMax: 50,
	/**
	 * How many of a workspace's machines `GET agents` lists, the latest first: it's asked for every few seconds while an agent
	 * works, and any number may have joined. `GET agents/<id>/use` has them all.
	 */
	agentMachinesListed: 20,
	/**
	 * A machine or a chat not heard of for this long is forgotten. A machine that comes back joins with the key as a new one,
	 * and sends what it still had; what a chat changed stays listed, under its id.
	 */
	agentForgetMs: 90 * 86_400_000,
	/** Chats one machine may name as at work in its folder, and the longest id of one. */
	agentChatsAtOnce: 20,
	agentChatIdMax: 100,
	/**
	 * Files one workspace may delete in an hour before its deletes are refused (`delete-brake`) until its person allows them.
	 * A safeguard rather than a quota: nothing else about how much a workspace does is limited.
	 */
	agentDeletesHour: 100,
	/** The program's own brake, stricter than a person's: a pass deleting this many and this share, or more than `max`, stops. */
	agentDeleteBrakeShare: 0.2,
	agentDeleteBrakeMin: 5,
	agentDeleteBrakeMax: 50,
	/** A folder counts as being worked in this long after a change; one file's change is written down at most this often. */
	agentWorkingMs: 2 * 60_000,
	agentChangeEveryMs: 30_000,
	/** The plugin is told at most this often that its agents, or the vault's folder settings, changed. */
	agentNudgeMs: 10_000,
	/** A file on an agent's disk goes up once nothing wrote to it for this long, and one file at most this often. */
	agentQuietMs: 2_000,
	agentFileEveryMs: 10_000,
	/** Without a socket the program reads the log every `offlinePollMs`, slowing to this once nothing changes. */
	agentPollIdleMs: 60_000,
	/** The largest file the program sends unless told otherwise. */
	agentFileMax: 100 * 1024 * 1024,
	/** A claim frees itself this long after its machine was last heard from; the program renews it well before. */
	claimMs: 5 * 60_000,
	claimRenewMs: 2 * 60_000,
	/** Lanes one workspace, all its chats together, or one person themselves, may have open at a time. */
	lanesOpenMax: 100,
	/** Paths one lane call may name. */
	laneBatch: 200,
	/** The largest text a tool writes, most characters one read answers, and most entries one list or search page holds. */
	agentWriteChars: 2 * 1024 * 1024,
	agentReadChars: 200_000,
	agentPage: 500,
	/** Notes and characters one search call reads at most before it answers with `next`. */
	agentSearchFiles: 400,
	agentSearchChars: 8 * 1024 * 1024
} as const;

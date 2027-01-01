import { ERROR_MESSAGES, isErrorCode, laneFolders, LIMITS, olderVersion, randomId, SyncError, type AgentsGet, type CommitOp, type CommitResult, type Claim, type ErrorCode, type FileId, type FileMeta, type FoldersState, type Level, type LogEntry, type OthersSee, type PersonNotice, type SubscriptionSpec } from '@oxidian/protocol';
import { mendWrites, ofAWrite, PART, waitsBeside } from './cut-short';
import { clearOwnCopies, isOwnCode, neededToStart, ownCodeDir, OwnUpdates, runsOxidian } from './plugin-code';
import { isStartable, PluginStaging } from './plugin-staging';
import { conflictName, deviceFilesOf, foldPath, isText, pluginCodeDir, syncs } from '@oxidian/paths';
import { AgentApi } from './agent-api';
import { atServer, type AskedAlong, type AtServer, type ByteHash, type InTheWay } from './at-server';
import { Api } from './api';
import { diskState, sameAsSynced, standsForText, syncBlob, uploadTogether } from './blob-sync';
import { Bringer, type Fetching } from './bringer';
import { Connection, type ConnectionHandlers } from './connection';
import { BASE_TEXT_MAX, classify, ConflictCapError, willSync, conflictPath, deleteRefused, freePath, mayDelete, moveToUnsaved, isAsSeen, putAside, REFUSED_DELETE, seenHere, textHash, unsavedCopy, type Ctx, type PathScope, CONFIG_BACKUP, sendDelete } from './context';
import { Emitter, type EngineEvents } from './events';
import { isContent, renamedAndGone } from './deleted-there';
import { MadeHere } from './made-here';
import { EDITED_NOTES, NoteDocs, PUT_OVER, type LiveNote, type LivePresence } from './live-notes';
import { NoteMerges } from './note-merges';
import { agentsGet, othersAndAgents, othersSee, type AskedPath } from './others-see';
import { lastRead, moveAside, noteAsSynced, notesAhead, readSaved, syncNoteLocal, syncNoteRemote, takeIntoOpen, writeNote } from './note-sync';
import { AsPut } from './as-put';
import { MadeEmpty } from './made-empty';
import { movedBy, movedByAll, movedOnce, type Move } from './moved-by';
import { sameStat } from './landing';
import { foldersInPlace, type AtItsPlace } from './where-it-was';
import { MobileData, ownFile, WaitingForWifi, type WaitReason } from './mobile-data';
import { OutgoingGate, type HeldFileHere } from './outgoing';
import { MayBe } from './may-be';
import { foundAgain, movedUnseen, olderCopies, type UnseenMove, type UnseenMoves } from './moved-unseen';
import { OwedMoves, whyNotMoved, whyStillThere, type HeldFolderMove, type OwedMove } from './owed-moves';
import { brakeTripped } from './planner';
import { realClock, type DeleteBrake, type DeletedBy, type Entry, type LocalStore, type Ports, type Stat, type TraceEvent, type Unseen } from './ports';
import { KeyedPool } from './pool';
import { inRepo } from './git-repos';
import { batchable, uploadNewFiles } from './new-files';
import { Progress, PullCount, type SyncProgress } from './progress';
import { forgetSettled } from './sent-before';
import { Transfers } from './transfers';
import { importSetupSeed } from './setup-seed';
import { putEmpty, replaceNote, settleSwap, standInOf, swapped, type StandsFor, type Swap } from './swap';
import { asItWent, GIVES_WAY, recordKeys, trackedPaths, TreeStore, unchanged, type DeletedHere, type TreeRecord } from './tree';
import { HARDLY_MS, JustWritten, PLUGIN_MS, type MergeRecords } from './just-written';
import { LatelyGone, type Explained } from './lately-gone';
import { MarkedAgain } from './marked-again';
import { alikeTexts, elsewhere, missedMoves, nameOf, sameNames } from './missed-moves';
import { openCopies, type OpenCopiesFound } from './open-copies';
import { changedOnlyIn, changeOf, FOLDER_ID_FILE, folderIdIn, folderVerdict, newFolderId, presence, STORE_DEVICE, STORE_FOLDER, type FolderChange } from './folder-identity';
import { folderOfAll, modeFor, withMode, within, type DeviceMode, type DeviceModeSetting } from './device-modes';
import { frontmatterBlock } from '@oxidian/metadata';
import { foldersOf, foldersThatCount, leftOut, mayBeEmptied, spread, staysBehind, takenAway, type Found } from './emptied';
import { Wave } from './wave';
import { joinTexts } from '@oxidian/notes';

/** Store key: folders and files renamed here that the server hasn't been told of yet, in order (`OwedRename`; see `SyncEngine.folderRenamed`). */
const FOLDER_MOVES = 'folder-moves';
/**
 * Store key prefix: a move the vault told of whose turn hasn't come (`enqueueMove`), one key each. With Obsidian ended before it has, it's
 * still known at the next start what went where.
 */
const MOVE_COMING = 'move-coming:';
/** So many files are asked about one by one in `becameOf`; of more, the server's whole list says it at once. */
const ASKED_ONE_BY_ONE = 10;
/** So many pages of the server's log are read for `movedThere`: what this device sent itself is in it too, thousands of files maybe. */
const LOG_PAGES_FOR_MOVES = 10;
/** So often a new agent's machine asks where the log ends while the server still looks through it, before it reads all of it itself. */
const END_ASKED_MAX = 200;
/** Store key: files (ids) that another device moved to where this one syncs nothing: their records stay where they were (`movedOut`). */
const MOVED_OUT = 'moved-out';
/** Store key: what this device keeps of the vault (see `device-modes.ts`). Never sent anywhere. */
const DEVICE_MODES = 'device-modes';
/**
 * Store key: files missing here that are to come again (ids): what an agent's machine deleted and asked for again, or an emptied folder's.
 * Forgotten before the next scan, and fetched.
 */
const TAKE_BACK = 'device-take-back';
/**
 * Store key: files still to leave this device (ids), as their folder was chosen "Not on this device".
 * → KEY: one of them that is missing went as was chosen, whoever took it away, and is only forgotten here (`notChosen`). So the list is kept
 *   before the choice itself is, and one that was deleted before the choice isn't on it. And a file's record goes after the file: whatever ends that
 *   on the way, or fails in it, the file is still known, and still on this list.
 */
const TO_REMOVE = 'device-to-remove';
/** Store key: parts still to download again. */
const TO_FETCH = 'device-to-fetch';
/** Store key: the files (paths) that a version before this one was removing by choice as it ended. It took their records out first. */
const REMOVING = 'device-removing';
/** So many files are looked at together before they are removed: one after the other, thousands of them take a phone many seconds. */
const REMOVED_AT_ONCE = 50;
/** A file that the disk doesn't let go of is tried again at the next pass, then after a minute, two, four and so on, and at last once in so long. */
const LOCKED_LONGEST_MS = 60 * 60_000;
/** Store keys: when each file was last used here (file id → ms), placeholders to download, notes whose frontmatter changed. */
const USED = 'device-used';
const TO_DOWNLOAD = 'device-to-download';
const STALE_HEADS = 'device-stale-heads';
/**
 * Store key: server changes waiting for Wi-Fi (file id → `WaitingRemote`), over the mobile-data limits (see
 * mobile-data.ts). The size decides, without asking the server, whether one may go yet. A new file of the person's own
 * over them arrives as a placeholder in `TO_DOWNLOAD` instead.
 */
const WAITING_WIFI = 'mobile-waiting';

/** A server change waiting for Wi-Fi, as the server last gave it. */
interface WaitingRemote {
	/** The file's size there, in bytes: what the limits are asked about. */
	size: number;
	/** Its path there: what the status names while this device has no file for it yet. */
	path: string;
}
/** Store key: placeholders moved in the vault whose rename the server doesn't have yet ({ file id, its path there }). */
const PLACEHOLDER_MOVES = 'placeholder-moves';
/** Store key: files deleted here whose path a moved placeholder took before the delete went up ({ file id, base }). */
const PLACEHOLDER_DELETES = 'placeholder-move-deletes';
/** Store key: set once this device was looked over for files an older Oxidian was freeing when Obsidian ended (see `markFreed`). */
const FREED_CHECKED = 'device-freed-checked';
/** Obsidian's own trash folder: a placeholder moved there was deleted, never moved. */
const TRASH = '.trash/';
/**
 * How long a placeholder deleted here waits before its delete goes up: a move made outside Obsidian (a file manager)
 * reaches it as a delete and a create, a moment apart, and the pair must read as one move (see `checkPlaceholders`).
 */
const PLACEHOLDER_SETTLE_MS = 1_000;
/**
 * Vault events this close together are one burst (a paste of many files, a sync tool, a script): the first goes at
 * once, the rest gather until the vault has been quiet this long, then go together (new files in batches, the rest
 * several at once). A burst gathers at most `BURST_MAX_MS`, then goes, and gathering starts again.
 */
const BURST_MS = 50;
const BURST_MAX_MS = 500;
/**
 * On a person's device, missing files are counted once none more was met for `GONE_QUIET_MS`, or `GONE_LONGEST_MS` after the first that
 * wasn't counted yet. That finds the many. The few wait until their wave is over (`SyncEngine.toldGone`).
 */
const GONE_QUIET_MS = 300;
const GONE_LONGEST_MS = 3_000;
/**
 * How long nothing more may go until a wave of deletes made here is over: `GONE_QUIET_MS` for a few, this once so many went within a minute.
 * → NOTE: a plugin that deletes one file after the other looks like a person for its first few. They can't wait any longer without every
 *   ordinary delete waiting as long.
 */
const MANY_QUIET_MS = 2_500;
const MANY_GO = 5;
/**
 * The same for another program's. One that empties a folder slowly has gone on by then, and one that writes a folder anew, as a build or a
 * Git switch does, has done so.
 */
const ANOTHER_QUIET_MS = 10_000;
/** How often a folder's id is looked for once it isn't there, `GONE_QUIET_MS` apart: whoever sets a vault up may be just writing it. */
const ID_LOOKS = 4;
/** Of more known files with one content, only those are looked for that have the time of what is there too (`SyncEngine.cameTo`). */
const ALIKE_MOST = 8;
/** What went, or was made, within this long before counts along. */
const GONE_TOGETHER_MS = 60_000;
/** No missing file waits longer for the end of its wave: another program may make files and take them away for as long as the computer runs. */
const LONGEST_WAIT_MS = 600_000;
/** Store key: files whose delete was told of, and hasn't been counted or hasn't gone yet (`KeptGone`): the first `KEPT_GONE` of them. */
const TOLD_GONE = 'told-gone';
/** So many of these the next start knows of. More of them are asked about anyway, or were a few of very many. */
const KEPT_GONE = 20;
/** Store key: names of missing files that another known one has now, or may have, as long as nothing was told of that (`SyncEngine.nameWaits`). */
const NAMES_LEFT = 'names-left';
/** Store key: the files (ids) that came here while a wave of missing ones went on that wasn't over as Obsidian ended (`SyncEngine.cameSince`). */
const CAME_SINCE = 'came-since-gone';
/** Why a file chosen "Not on this device" is still here: open in an editor, something in it isn't sent yet, or the disk doesn't let go of it (`locked`). */
type StaysFor = 'open' | 'unsent' | 'locked';

/** The first server with notes' frontmatter for placeholders. Older ones: notes are kept whole, only other files go on demand. */
const NOTE_HEADS_SERVER = '0.1.29';
/**
 * The first server that keeps each person's sync colour. Not 0.1.30, where it was written: 0.1.31 was released
 * (setup onboarding) without it, so only 0.1.32 and later have `people/color`.
 */
const PERSON_COLOR_SERVER = '0.1.32';
/** Store key: how many days unused before a file on demand goes back to a placeholder (0: never). Per device. */
const DEMAND_DAYS = 'device-demand-days';
/** Store key prefix: one key per file this person may only read, by id (see `SyncEngine.mayOnlyRead`). */
const READ_ONLY = 'ro:';
/** Store key prefix, with a path after it: a file in a Git repository here that the vault has no more there, or not for this person (`LeftWithGit`). */
const LEFT_WITH_GIT = 'left-with-git:';
/** Store key: the device id whose join choices (`Ports.joinChoices`) are in place; until then each start applies them. */
const JOIN_CHOICES_FOR = 'join-choices-applied';
/**
 * Store key: set while a first read of the whole log is under way, so one a restart cut short still counts its
 * downloads from the server's list of files (see `SyncProgress.pull`). Cleared once the read reaches the end.
 */
const READING_ALL = 'reading-whole-log';
/**
 * Store key: set once a read of the log has reached its end. Until then a read from the log's start is a first
 * sync (new, or after the store started over for another folder: then its proven records stay, and its position
 * goes); after, it's a device reading back its own uploads, which needs no list to count them.
 */
const READ_THROUGH = 'log-read-through';
/** How often, at most, the place in the log is kept while a page of it is applied (`placeKept`). */
const PLACE_EVERY_MS = 1_000;
/** Store key: the vault's exact folders as last heard (`FoldersState.exact`), so they're known before the server answers. */
const EXACT_FOLDERS = 'exact-folders';
/**
 * Store key: this agent's machine still has to compare what it has with what it may see now (`rescope` in the log).
 * Written before the position moves past that entry, so a crash or a lost connection only puts it off.
 */
const RESCOPE = 'rescope-owed';
/**
 * Store key: server changes to files left alone for then ([file id, its path there]), see `leaveIgnored`. The log is read past them, so
 * one that no longer is left alone is asked for by this list.
 */
const IGNORED_CHANGES = 'ignored-changes';
/**
 * Store key: the ids of synced files this agent's machine was leaving alone at its last scan (see `leftAlone`). Kept, as what
 * says so can go together with the file: after `rm -rf dist`, nothing on the disk tells the next process it was build output.
 */
const LEFT_ALONE = 'left-alone';
/**
 * Store key: the ids of the files the brake stopped the delete of. Kept, or files made since would make them a small
 * enough share of all, and the next pass would delete them with nobody asked.
 */
const HELD_DELETES = 'held-deletes';
/** Without a socket, which folders are exact is asked again this often (over one, the server says when that changed). */
const FOLDERS_EVERY_MS = 10 * 60_000;
/**
 * A socket the server closed for good though the key still works (`letGo`) is tried again this seldom at last; and after this
 * long without such a close, soon again.
 */
const LET_GO_MAX_MS = 60 * 60_000;
const LET_GO_FORGOTTEN_MS = 2 * LET_GO_MAX_MS;
/** How long a stand-in is left alone that the disk wouldn't have replaced, at first and at most (`SyncEngine.downloadPlaceholder`). */
const STAND_IN_KEPT_MS = 60_000;
const STAND_IN_KEPT_MAX_MS = 30 * 60_000;
/**
 * After so many downloads failing one after the other, with none in between that worked, the server is asked for something else
 * (`SyncEngine.isInReach`). When that fails too, no more is asked of it for now. Else it was those files, that it fails over or that something
 * on the way holds back, and all others come.
 */
const OUT_OF_REACH_AFTER = 8;
/** How long `flush` waits for files something still writes to, unless told; and how often it looks at them meanwhile. */
const FLUSH_WAIT_MS = 30_000;
const FLUSH_LOOK_MS = 500;
/** How often `flush` asks for a turn in which nothing but reads of the log is left, before it answers what is so by then. */
const FLUSH_TURNS = 5;
/** How long it waits at least, once its own pass is over, for what else is queued. Files that change all the time have more queued without end: then it says that it isn't done. */
const FLUSH_SETTLE_MS = 5_000;
/** A pass for what was refused with news unread (`SyncEngine.passForRefused`) comes at once, but no sooner than this after the one before: reads may fail and work in turns. */
const REFUSED_PASS_MS = 10_000;
/** How many reads of the log `idle` waits for once there is nothing else to do: the one under way, and one begun after that. */
const READS_AWAITED = 2;
/** How long the server's word holds that a new file has to wait here (`SyncEngine.showsBy`), unless `flush` asks: each of them costs a request. */
const SHOWED_MS = 30 * 60_000;
/** A file left with Git (`LEFT_WITH_GIT`): what was last synced of it, and why it has no record. */
interface LeftWithGit extends Pick<TreeRecord, 'fileId' | 'kind' | 'hash' | 'size' | 'mtime' | 'seen'> {
	/** `closed`: this person may not see it any more. `moved`, `deleted`: by others, out of the folder or altogether. */
	why: 'closed' | 'moved' | 'deleted';
	/** It was only a stand-in for the file (`TreeRecord.placeholder`). */
	standIn: boolean;
	/** The repository's folder; the outermost, when one lies in another. */
	repo: string;
	/** It's a new file of this person's: they changed it, or took it out of that folder. Listed until it has a record, as it may still be closed to them before it goes up. */
	goes?: boolean;
	/** Of one that is `closed`: what this person made of it, as last seen on the disk. It's told by that where it was moved unseen (`leftMovedUnseen`). */
	theirs?: { hash: string; size: number; mtime: number };
	/** Of one that is `closed`: it was seen to be gone from a folder that is no repository. Something else made there since is a file of this person's own. */
	gone?: boolean;
}
/** It as 0.5.0 wrote it down: with those four alone. */
type StoredLeft = Pick<LeftWithGit, 'fileId' | 'kind' | 'hash' | 'why'> & Partial<Omit<LeftWithGit, 'size' | 'mtime' | 'standIn' | 'repo'>>;

/** What a store keeps when it starts over for another folder: this device's own choices, and whose it is. */
const KEPT_FOR_ANOTHER_FOLDER = [DEVICE_MODES, DEMAND_DAYS, JOIN_CHOICES_FOR, STORE_DEVICE];
/** What a device takes from a store it shared with another device (`Ports.adoptFrom`): its own choices only. */
const TAKEN_FROM_A_SHARED_STORE = [DEVICE_MODES, DEMAND_DAYS];

/**
 * `start` was given a store another device keeps its state in (two pairings sharing one, from before each pairing
 * had its own). The engine refuses it rather than read the other device's file list as this folder's.
 */
export class StoreOfAnotherDevice extends Error {
	constructor(readonly owner: string) {
		super('This sync database belongs to another device.');
	}
}
/** `start`: this isn't the folder any more for which it was settled that sync may start (`Ports.folder`). Nothing was changed. */
export class FolderReplaced extends Error {
	constructor() {
		super("The vault's folder was replaced as sync was starting.");
	}
}
const DAY_MS = 86_400_000;
/** How long a folder seen to be in no Git repository isn't asked about again, for new files that come down into it. */
const PLAIN_FOLDERS_MS = 1_000;
/** How often the disk is looked at for where a missing file is now, when it has moved on each time before that is used. */
const MOVED_ON_LOOKS = 3;

/**
 * @description Which of `parts` (folders or files, as `within` takes them) a path is in, by its own path and each
 *   folder above it: a lookup per level rather than a scan of every part per file.
 * @returns the part as listed, or undefined
 */
function partFinder(parts: readonly string[]): (path: string) => string | undefined {
	const byKey = new Map(parts.map((p) => [p.toLowerCase(), p]));
	return (path) => {
		const lower = path.toLowerCase();
		for (let at = lower.indexOf('/'); at >= 0; at = lower.indexOf('/', at + 1)) {
			const part = byKey.get(lower.slice(0, at));
			if (part !== undefined) return part;
		}
		// '' is the whole vault.
		return byKey.get(lower) ?? byKey.get('');
	};
}

/** Whether a path is one of `moves`' ends, or in a folder that is (a folder's ends in `/`). */
function amongMoves(moves: ReadonlyMap<string, number>, path: string): boolean {
	for (const end of moves.keys()) if (end.endsWith('/') ? path.startsWith(end) : path === end) return true;
	return false;
}

/**
 * A record after its file was renamed on the server: a placeholder keeps the server's new version apart.
 * → GOTCHA: the record keeps its own recorded time and size, never the disk's: the file may have been written into
 *   since it moved (offline, or while the queue was busy), and taking the disk's would record that edit as already
 *   synced, so it would never be read, and the next change from elsewhere would overwrite it. A rename keeps the
 *   file's time, so an unchanged file still reads as unchanged.
 */
function movedRecord(rec: TreeRecord, path: string, version: number): TreeRecord {
	return rec.placeholder ? { ...rec, path, placeholder: { ...rec.placeholder, version } } : { ...rec, path, version };
}

/** A name on the server for a file that is in another one's way there for a moment. */
function asideOf(path: string): string {
	const dot = path.lastIndexOf('.');
	return dot > path.lastIndexOf('/') ? `${path.slice(0, dot)} (moving)${path.slice(dot)}` : `${path} (moving)`;
}

/** A file whose delete may not go yet (`SyncEngine.toldGone`). */
interface WaitingGone {
	/** Where it was. */
	at: string;
	by: DeletedBy | null;
	/** When it was found missing. */
	since: number;
	/** What it waits for by itself, as it only passed here (`SyncEngine.isPassing`) or was to leave this device. Else that is the wave of all that went the same way. */
	passing?: Wave;
}

/** A look at the whole vault: what one after it is the first to find missing went since, and Obsidian, being open, tells of that any moment. */
interface LastLook {
	since: number;
	/** The files (ids) that weren't at their places then. */
	absent: ReadonlySet<string>;
}

/** One of those, as the next start knows it (`TOLD_GONE`): its id, and who deleted it. */
type KeptGone = [fileId: string, by: DeletedBy | null];

/** A delete the vault told of, whose look is still to come. */
interface ToldGone {
	/** The file that was there by then, when it was a known one. */
	fileId: string | undefined;
	at: number;
	/** Who deleted it, where that is known. */
	by?: DeletedBy | null;
	/** See `DeletedHere.was`. */
	was?: DeletedHere['was'];
	/** Another file has the name since. (Said of one that wasn't known then.) */
	taken?: true;
}

/** A folder renamed here, or one file on its own (`file`), that the server hasn't been told of. */
interface OwedRename {
	from: string;
	to: string;
	file?: true;
	/** How often the server failed over it (see `MOVE_TRIES`). */
	tries?: number;
	/** Found on the disk, with nothing that told of it (moved-unseen.ts): what it opens is for its owner to say. */
	unseen?: true;
	/** How far the log was read here when it was made: a file that was closed after that isn't opened by it. */
	read?: number;
	/** As the server is told (`CommitOp`): files from elsewhere that are in this folder now. */
	joined?: Extract<CommitOp, { op: 'folder' }>['joined'];
	/** `to` was chosen here, as the vault has another file at the name it was given (`underOtherName`): it may lie there on the disk still. */
	still?: string;
	/** What it was written down as while it waited for its turn (`MOVE_COMING`): a start that finds both has one move, not two. */
	key?: string;
}

/** What `PLACEHOLDER_MOVES` holds: a stand-in that moved here, or a file whose record went along at once as they do, with where the server has it. */
interface StandInMove extends Pick<OwedRename, 'from' | 'unseen' | 'read'> {
	fileId: string;
}

/** What `PLACEHOLDER_DELETES` holds: a file whose place a stand-in took, and what it was (one written down by an older version doesn't say). */
interface StandInDelete extends Omit<Extract<CommitOp, { op: 'delete' }>, 'op'> {
	was?: { path: string; hash: string };
}

/** How often a server that fails over a move (5xx) holds back the rest of sync. After that sync goes on without it, and it's tried at each read. */
const MOVE_TRIES = 3;
/** Once it failed over so many in one go, it isn't asked about the others then: they wait as well. */
const MOVES_FAILED_MOST = 20;

/** How a move came about: whether nothing told this device of it, or else what this device knew by then. */
type Made = Pick<OwedRename, 'unseen' | 'read'>;

/** What the server is told of how a move came about. (Where that isn't known, as of one an older version wrote down: of nothing in the log.) */
const asMade = ({ unseen, joined, read }: Made & Pick<OwedRename, 'joined'>): Made & Pick<OwedRename, 'joined'> => (unseen ? { unseen, ...(joined ? { joined } : {}) } : { read: read ?? 0 });

/** How several moves came about that go as one: nothing told of it if that is so of one, else by the least that was known. */
const allMade = (moves: readonly Made[]): Made => (moves.some((m) => m.unseen) ? { unseen: true } : moves.length ? { read: Math.min(...moves.map((m) => m.read ?? 0)) } : {});

/** A file that isn't, or isn't for the server, where it is or was here: `there` null, that isn't known, or it's nowhere. */
interface Elsewhere {
	here: string;
	there: string | null;
}
/** Whether a move put something at `path`: the file itself, or a folder it's in. */
const putAt = (move: OwedRename, path: string): boolean => (move.file ? move.to === path : path.startsWith(`${move.to}/`));
/** Whether one of two moves has a name of the other's, or one inside or around it: then they are only right one after the other. */
const areTied = (a: Move, b: Move): boolean => [a.from, a.to].some((name) => [b.from, b.to].some((other) => within(name, other) || within(other, name)));
/** Of moves that are left, those that wait for the server: all but those of folders that it failed over itself, and what has to do with one of these. */
function movesHeld(left: readonly OwedRename[]): OwedRename[] {
	const given = left.filter((m) => !m.file && (m.tries ?? 0) >= MOVE_TRIES);
	let held = left.filter((m) => !given.includes(m));
	// (It grows on the way: one has to do with the next.)
	for (const other of given) {
		given.push(...held.filter((m) => areTied(other, m)));
		held = held.filter((m) => !given.includes(m));
	}
	return held;
}
/** Whether moves brought what was at `path` elsewhere, and then something else to that place. */
function overtaken(moves: readonly OwedRename[], path: string): boolean {
	let at = path;
	for (const m of moves) {
		const next = movedOnce(at, m);
		if (next === at && at !== path && m.file && m.to === at) return true;
		at = next;
	}
	return false;
}
/**
 * @description The moves `later` for a file that isn't given the name `dest` before them, as this device has another there since (a stand-in, whose record
 *   goes along with its moves at once): it goes to where they brought it in one go, before the rest of them.
 * @param made - how the move to `dest` came about
 * @returns `later` as it was where the rest would take it along by its name; what became of it is seen on the disk then
 */
function straightOn(rec: TreeRecord, dest: string, later: readonly OwedRename[], made: Made): readonly OwedRename[] {
	let at = dest;
	const by = [made];
	const rest = later.filter((m) => {
		const was = at;
		at = movedOnce(at, m);
		if (at !== was) by.push(m);
		return !m.file || at === was;
	});
	if (movedBy(rest, at) !== at) return later;
	return at === rec.path ? rest : [{ from: rec.path, to: at, file: true, ...asMade(allMade(by)) }, ...rest];
}
/** Where what is at `path` was before a move; undefined when the move didn't bring it there. */
const cameFrom = (m: OwedRename, path: string): string | undefined =>
	m.file ? (m.to === path ? m.from : undefined) : path.startsWith(`${m.to}/`) ? m.from + path.slice(m.to.length) : undefined;
/**
 * A file that something else takes away and puts back within this long was saved that way (an editor's safe save, Git, a sync tool): it's
 * the same file. Counted only where its delete still waits for its turn: one that was seen to be gone is deleted, however soon.
 */
const SAVED_ANEW_MS = 2_000;

/** What choosing what this device keeps did. */
export interface DeviceModeResult {
	/** Files removed from this device (they stay on the server and on other devices). */
	removed: string[];
	/** Files left here, and why. */
	kept: { path: string; reason: StaysFor }[];
	/** Files downloaded because this device keeps them again. */
	downloaded: string[];
}

/** A choice of what this device keeps, made but for the files that come down for it (`chooseMode`). */
interface ChosenMode {
	/** The file or folder, without a slash at its end. */
	folder: string;
	mode: DeviceMode | null;
	result: DeviceModeResult;
	/** Whether something may have to come down. */
	comes: boolean;
}

/** A file named for deleting. One that can be read as more than one path is given as those: it's the first that is missing here. */
export type DeleteName = string | readonly string[];

export interface FlushOptions {
	/** Deletes the brake holds back go too, in this pass alone. */
	allowDeletes?: boolean;
	/**
	 * Of the missing files these are deleted, in this pass alone, though the brake would hold them back. What else is missing is held
	 * back then, however few it is and whenever it went missing: a yes for some files is none for another.
	 */
	allowDelete?: readonly DeleteName[];
	/** Folders whose move is held (`FlushReport.moves`) move with all their files in the vault, in this pass alone. */
	allowMoves?: boolean;
	/** Of the new files that wait as they may be one that went missing here, or hold a part of it (`LatelyGone`): these go up, in this pass alone. */
	allowNew?: readonly string[];
	/** How long to wait for files something still writes to (`Outgoing` `wait`). Default 30 seconds; 0: not at all. */
	waitMs?: number;
}

/** What `SyncEngine.flush` found. */
export interface FlushReport {
	/** The server has everything on this device that syncs. */
	done: boolean;
	/** Files whose content here the server doesn't have yet, and why, for whoever asked: a later try may send them. */
	waiting: { path: string; why: string }[];
	/** Those that never go as they are: `Ports.outgoing` or the server refused them, and what to do is the agent's. */
	refused: { path: string; why: string }[];
	/** Folders moved here whose move would take along files in the vault that aren't on this machine (`FlushOptions.allowMoves`). */
	moves: HeldFolderMove[];
	/**
	 * What kept the rest from being tried: null when nothing did. `offline`: the network, or a server in trouble. `local`:
	 * something else (`error`), mostly this machine's own disk or store. Two brakes stop deletes: `delete-brake`, this machine's own
	 * (`Ports.deleteBrake`): too many files are missing here, and none of those in `UnsentReport.missing` was deleted there
	 * (`FlushOptions.allowDeletes` deletes them, `allowDelete` the ones it names); `deletes-refused`, the server's: this
	 * workspace deleted too many files in an hour, and the ones left stay there until it may again, whatever is allowed here.
	 */
	stopped: 'offline' | 'limited' | 'local' | 'delete-brake' | 'deletes-refused' | 'signed-out' | null;
	/** With `local`: what went wrong. */
	error?: unknown;
	/** Of the files named for deleting (`FlushOptions.allowDelete`), those that weren't missing here: nothing was done about them. */
	notMissing?: string[];
}

/** What isn't on the server (`SyncEngine.unsent`). `missing`: the files that aren't here, whose delete a pass would send, or hold back. */
export interface UnsentReport extends Pick<FlushReport, 'waiting' | 'refused' | 'moves'> {
	missing: string[];
}

/** Refusals that stand for a file as it is: trying the same content again only brings the same answer. */
const FOR_GOOD: ReadonlySet<string> = new Set(['bad-request', 'too-large']);

/** A note open in at least one editor. */
interface Opening {
	/** How many editors have it. */
	panes: number;
	/** What was read in from its file as the first of them opened it. */
	last: string;
	/** Reads in what was saved into the file since (`readSaved`): once, before any of them gets the note. */
	read?: Promise<boolean>;
}

/**
 * The sync engine: a feed of the server's log, a scan of the disk, and one queue that orders all of it. Inside one
 * queued task, a pass or a read of the log syncs several files at once (`KeyedPool`), never two on one path. It runs
 * the same inside Obsidian and in tests.
 */
export class SyncEngine {
	readonly api: Api;
	readonly events = new Emitter();
	private readonly ctx: Ctx;
	private readonly conn: Connection;
	private readonly notes: NoteDocs;
	private readonly tree: TreeStore;
	/**
	 * The notes and files this person may only read, by id (see `mayOnlyRead`), as the server last said: the level a
	 * file arrived with, the level opening a note answered with, or a save refused as read-only. Kept in the store.
	 */
	private readOnly = new Set<string>();
	/** Files whose level `checkLevel` asked the server for this session (each once a session). */
	private levelChecked = new Set<string>();
	private queue: Promise<void> = Promise.resolve();
	private queued = 0;
	/** How many of those only read the log (`enqueueRead`): the one under way, if it's one, and those that wait. */
	private readsQueued = 0;
	/** Whether a pass went on to its next file though a read of the log was asked for (`lookAll`), and none got through since. */
	private newsPutOff = false;
	/** Whether such a read was due since and didn't get through, as it failed or this engine is stopped: nothing is sent then (`pullBetween`). */
	private newsUnread = false;
	/** Why the latest read of the log failed (null: it didn't). */
	private readFailed: unknown = null;
	/** Whether something was refused because of that, and no pass has gone over everything since. */
	private refusedUnread = false;
	/** When the latest pass for such things was asked for, and what stops the next one (null: none is waited for). */
	private refusedPassAt = -Infinity;
	private refusedTimer: (() => void) | null = null;
	/** Whether a look at the files told to wait is queued that hasn't begun. */
	private heldQueued = false;
	/** How many such reads have ended. */
	private readsEnded = 0;
	/** How many of those queued only say what a `flush` answers (`reportInTurn`). */
	private reportsQueued = 0;
	/** Those of them that may be answered before their turn: each says whether it was (`reportInTurn`). */
	private readonly reportsDue = new Set<() => void>();
	/** The files of a burst that is queued and hasn't begun, as long as those told of next can be looked at with them (`flushBurst`). */
	private burstQueued: Set<string> | null = null;
	private position = 0;
	/** Whether that was read from the store since the start. */
	private positionKnown = false;
	private pulling: Promise<void> | null = null;
	private pullAgain = false;
	private started = false;
	private ready: Promise<void> | null = null;
	private deletesAllowed = false;
	/** The files the person was asked about when they said yes (`confirmDeletes`), until the scan that deletes them. */
	private answered: ReadonlySet<string> = new Set();
	/** What `deleteOnly` was asked for, per asking: each name's readings, and which of them was missing here, once one was. */
	private readonly named = new Map<readonly DeleteName[], { readings: readonly string[]; is: string | null }[]>();
	private readonly again = new Set<string>();
	/** When a pass's deletes stop and ask (`Ports.deleteBrake`). */
	private get brake(): DeleteBrake {
		return this.ports.deleteBrake ?? { share: LIMITS.deleteBrakeShare, min: LIMITS.deleteBrakeMin };
	}
	/** The last scan looked at every path (it wasn't stopped, braked or cut short by the request limit). */
	private scanFinished = false;
	/** A scan since the start got to every file here: one not recorded by now stays so for a reason (`onDevice`). */
	private wentThroughAll = false;
	/** On an agent's machine: whether a scan since the start has looked for what went missing while the program was off. */
	private missingKnown = false;
	private readonly progressOf = new Progress();
	/** What may go up now, and what is held here and why (outgoing.ts). */
	private readonly leaving: OutgoingGate;
	/** New files that are ones she had marked Private: see marked-again.ts. */
	private readonly markedAgain: MarkedAgain;
	/** Stops the next look at files told to wait (`lookAtHeldSoon`; null: none is armed). */
	private heldTimer: (() => void) | null = null;
	/** The latest pass over everything: its number, whether it got all the way through, and what stopped it if not. */
	private lastPass: { n: number; whole: boolean; /** Whole, but for a read of the log that failed: it is once that is made up for (`pullNow`). */ butForRead?: boolean; stopped: 'offline' | 'limited' | 'local' | null; error?: unknown } = { n: 0, whole: true, stopped: null };
	/** A pass is running. */
	private passing = false;
	/** Waits for deletes to stop coming before a pass counts them (`leftToScan`; null: none came). */
	private deletesTimer: (() => void) | null = null;
	/** The last refusal of each path since it was looked at, by its code. */
	private readonly refusals = new Map<string, string>();
	/** Changes the server never took, moved to `.oxidian/unsaved/` since the last `flush` told of them: path → copy. */
	private readonly movedAside = new Map<string, string>();
	/** Files that are here again though they were deleted here (`Ctx.cameBack`), since the last `flush` told of them: id → where they were, and whether they came back for words in them. */
	private readonly cameBack = new Map<string, { was: string; hasWords: boolean }>();
	/** This agent's machine can't sign in any more (`signed-out`): nothing is tried until the next `start`. */
	private signedOut: 'unauthorized' | 'agent-ended' | null = null;
	/** The vault's exact folders and claims, as last heard. */
	private foldersNow: FoldersState = { exact: [], claims: [] };
	private foldersAt = -Infinity;
	/** The server said which folders are exact since this start: until then nothing of it is read (`wholePass`). */
	private foldersKnown = false;
	/** When `letGo` last asked, and how long it waits before it may again. */
	private letGoAt = -Infinity;
	private letGoWait = 0;
	/** `IGNORED_CHANGES`, and whether it changed since it was saved. */
	private readonly ignoredChanges = new Map<string, string>();
	private ignoredChanged = false;
	/** `LEFT_ALONE`. */
	private leftAloneIds = new Set<string>();
	/** `HELD_DELETES`. */
	private heldDeletes = new Set<string>();
	/** The missing files whose deletes the scan under way sends: answered, or never asked about. */
	private deletesGoing: ReadonlySet<string> = new Set();
	/**
	 * Missing files (ids) that this person was asked about and wanted deleted, and that the server keeps, as they may only read there:
	 * neither asked about nor tried again until the next start, or they're back. Agents' machines have `REFUSED_DELETE` for it.
	 * → KEY: the server's word, to a delete. What this device believes of a file's level can be old (`mayOnlyRead`): files left out of
	 *   the count by that would be deleted unasked.
	 */
	private readonly keptThere = new Set<string>();
	/** The moves made here that the vault doesn't have yet (agents' machines only). */
	private readonly owed: OwedMoves;
	/** `FlushOptions.allowMoves`, until its pass is over. */
	private movesAllowed = false;
	/** Notes the server just refused an edit of, until that's dealt with (`refusedNote`): their document says nothing of it any more. */
	private readonly refusing = new Set<string>();
	/** What `wantBack` was asked for, per asking. */
	private readonly wanted = new Set<string[]>();
	/** How long until the next read of the log without a socket (see `Ports.poll`). */
	private pollWait: number;
	/** A full pass is queued and hasn't started: another request for one joins it. */
	private passQueued = false;
	/**
	 * The paths being looked at now (`look`), each with the last problem (an error or a refusal) reported while it
	 * runs, or null: the look failed if it has one. Several run at once in a pass (see `problem`).
	 */
	private readonly looking = new Map<string, string | null>();
	/**
	 * How many files a pass or a read of the log syncs at once, and the bytes they may hold (see `KeyedPool`). A file
	 * counts as its size up to `chunk`: the largest chunk where files stream, everything where they're read whole.
	 */
	private readonly pool: { size: number; budget: number; chunk: number };
	/** A push (or a poll) asked for the log to be read, and no read has started since (see `pull`). */
	private pullWanted = false;
	/** A quiet read of the log is queued (`readLogQuietly`): another waits for it rather than queueing twice. */
	private quietRead = false;
	/** Stops the next read of the log while the socket is down (see `schedulePoll`). */
	private stopPoll: (() => void) | null = null;
	/** Placeholders deleted here, waiting for `checkPlaceholders`; and new files that may be one of them moved. */
	private readonly placeholdersGone = new Map<string, ToldGone>();
	private readonly maybeMoved = new Set<string>();
	/** Stops the pending `checkPlaceholders` (null: none pending). */
	private placeholderCheck: (() => void) | null = null;
	/** Files an older Oxidian may have left half freed, by id, that couldn't be looked at yet (`markFreed`): not synced until they are. */
	private unlooked = new Set<string>();
	/** Server changes that failed to apply for a reason other than the network or limits, tried again each pass. */
	private readonly retryRemote = new Map<string, string>();
	/** Of those, the ones (ids) that were set aside while they were being applied (`Ctx.comesLater`): they aren't through with that. */
	private readonly notThrough = new Set<string>();
	/** What went missing on an agent's machine, for the new files that may be it (null: a person's device). */
	private readonly gone: LatelyGone | null = null;
	/** `FlushOptions.allowNew`, until its pass is over. */
	private newAllowed: ReadonlySet<string> = new Set();
	/** The mobile-data limits and their hourly meter (see mobile-data.ts). */
	private readonly mobile: MobileData;
	/** Where each server change waiting for Wi-Fi goes, by file id: `WAITING_WIFI`'s paths, for `waitingUnder` to ask at once. */
	private wifiPaths = new Map<string, string>();
	/** The page of the log read last ended among a plugin's code files: more of them may follow on the next one. */
	private codeOpen = false;
	/** This start found plugin code staged: a read cut short within a page may have ended among it, so it is looked at on the first page. */
	private codeLeft = false;
	/** Who waits for a turn to change Oxidian's own code (`changeOwnCode`). */
	private readonly codeTurns = new Set<CodeTurn>();
	/** Wakes the engine when the hour's mobile data makes room again (null: not armed). */
	private hourTimer: (() => void) | null = null;
	/** Moves queued and not done yet, per destination (a folder's ends in `/`): see `placeholderMayChange`. */
	private readonly movesTo = new Map<string, number>();
	/** Moves queued and not started yet, per source (a folder's ends in `/`): see `Ctx.movingFrom`. */
	private readonly movesFrom = new Map<string, number>();
	/** The same moves, per destination: a file there that sync doesn't know is the one moved, never a new one. */
	private readonly movesAhead = new Map<string, number>();
	/** Moves queued or going up now, in order (`movedAway`). */
	private readonly moving: (OwedRename & {
		begun?: true;
		key?: string;
		/** A file that's new to sync was given the name of this known one, with nothing that told of its delete: gone while Obsidian was closed, say. */
		onto?: string;
	})[] = [];
	/** Those written down for the server (`folderMoves`), as long as the rest of sync waits for them. */
	private owedNow: readonly OwedRename[] = [];
	/** What is done once moves have gone up, by what it's for (`waitsForMove`). */
	private readonly afterMoves = new Map<string, () => Promise<unknown>>();
	/** Passes clearing unused files (`evictIdle`) queued or running. */
	private evictions = 0;
	/**
	 * Whether this start found the store empty: no device had used it before (this pairing's very first start, or
	 * the first since its store was lost). Set while `start` loads; false before then.
	 */
	newStore = false;

	private readonly ports: Ports;

	constructor(given: Ports) {
		// → KEY: whatever changes the vault's files does so through these (`ownFolder`).
		const ports: Ports = given.folderChanged ? { ...given, fs: changedOnlyIn(given.fs, () => this.ownFolder()) } : given;
		this.ports = ports;
		const clock = ports.clock ?? realClock;
		this.api = new Api(ports.fetch, ports.device, ports.keys, clock.now, ports.build);
		this.color = ports.presence?.color ?? null;
		this.tree = new TreeStore(ports.store, (ports.clock ?? realClock).now);
		this.pollWait = this.pollTimes.active;
		this.api.onSignedOut = (code) => this.endSession(code);
		this.leaving = new OutgoingGate(ports.outgoing, ports.fs, this.events, clock, async (path) => (await this.ctx.transfers.hashFile(path)).hash, () => this.lookAtHeldSoon());
		this.owed = new OwedMoves(ports.store);
		this.leaving.unmoved = (path) => (this.owed.empty ? null : this.owed.whyAt(path, this.tree.get(path)?.fileId));
		if (this.api.forAgent) {
			this.gone = new LatelyGone({
				store: ports.store,
				fs: ports.fs,
				tree: this.tree,
				now: clock.now,
				hashOf: async (path) => (await this.ctx.transfers.hashFile(path)).hash,
				textOf: (fileId) => this.textThere(fileId),
				oneAudience: () => this.api.oneAudience && this.audienceKnown,
				newWaits: () => this.api.newWaits,
				shows: (path, files) => this.showsBy(path, files),
				staysAnyway: ({ path, ...stat }) => this.leaving.staysAnyway(path, stat),
				hears: () => this.conn.connected,
				waits: (fileId) => this.copiesLeft.has(fileId)
			});
			this.leaving.last = (path, stat) => this.mayComeNew(path, stat);
		}
		const handlers: ConnectionHandlers = {
			message: (msg) => {
				if (msg.t === 'head' || msg.t === 'welcome') this.progressOf.head = Math.max(this.progressOf.head, msg.head);
				if (msg.t === 'sub' || msg.t === 'sub-answer') return this.events.emit('subscription', msg);
				if (msg.t === 'head') this.trace('head', { head: msg.head, position: this.position });
				if (msg.t === 'head' && msg.head > this.position) this.pull();
				else if (msg.t === 'notice') this.showNotices([msg.notice]);
				else if (msg.t === 'changed') {
					if (msg.what === 'agents') this.events.emit('agents-changed', {});
					else if (msg.what === 'held') this.events.emit('waits-to-be-shared', {});
					else this.enqueue(() => this.readFolders());
				} else if (msg.t === 'welcome') {
					this.enqueue(() => this.readFolders());
					if (msg.notices?.length) this.showNotices(msg.notices);
					this.notes.batches = !!msg.version && !olderVersion(msg.version, '0.1.17');
					this.serverVersion = msg.version ?? null;
					this.knowsCopies = null;
					this.sendColor();
					this.notes.reopenAll();
					this.notes.welcomed(msg.mark ?? 0, msg.owed);
					if (msg.head > this.position) this.pull();
				} else this.notes.handle(msg);
			},
			frame: (frame) => this.notes.frame(frame),
			state: (connected) => {
				if (!connected) this.notes.disconnected();
				// Cut off from the push: the log is read now and then instead (see `schedulePoll`).
				if (connected) this.cancelPoll();
				else this.schedulePoll();
				this.status();
			}
		};
		this.conn = new Connection(this.api, ports.socket, clock, handlers, !!ports.poll);
		this.notes = new NoteDocs(
			this.api,
			ports.store,
			this.conn,
			clock,
			(fileId) => {
				// Known at once: the delete of that note may have its turn before the words do.
				if (this.tree.leftFile(fileId)) this.wordsCame.add(fileId);
				return this.enqueue(() => this.writeArrived(fileId), false, true);
			},
			ports.presence ?? { name: ports.device.deviceId, color: '#7c3aed' }
		);
		if (ports.liveBatchMs !== undefined) {
			this.notes.batchMs = ports.liveBatchMs;
			this.notes.awarenessMs = Math.min(LIMITS.awarenessMs, ports.liveBatchMs);
			// Tests that send every edit at once (0) mark at once too.
			if (ports.liveBatchMs === 0) this.notes.markEveryMs = 0;
		}
		this.api.onRemoved = (removed) => this.events.emit('removed', removed);
		this.markedAgain = new MarkedAgain({
			api: this.api,
			store: ports.store,
			holds: async (path) => {
				const stat = await ports.fs.stat(path);
				if (!stat) return null;
				const hasText = isText(classify(this.ctx, path), path) && stat.size <= BASE_TEXT_MAX;
				return { hash: (await this.ctx.transfers.hashFile(path)).hash, text: hasText ? await ports.fs.readText(path) : null };
			},
			passes: transient,
			textOf: (chunks) => this.ctx.transfers.text({ chunks } as FileMeta)
		});
		// (Told once they are looked at: one that is marked again waits no more.)
		this.api.waiting = (ops, results) => void this.markAgain(() => this.markedAgain.made(ops, results)).then(() => this.events.emit('waits-to-be-shared', {}));
		this.api.trace = (event, fields) => {
			if (event === 'send') this.pollSooner();
			this.trace(event, fields);
		};
		this.pool = {
			size: Math.max(1, ports.transfers ?? LIMITS.transfersDesktop),
			budget: ports.transferBytes ?? LIMITS.transferBytes,
			// A file read whole (a phone) holds all of it at once; otherwise one chunk at a time.
			chunk: ports.fs.readsWhole ? Infinity : (ports.chunking?.max ?? LIMITS.chunkMax)
		};
		this.notes.refused = (fileId, code) => {
			this.refusing.add(fileId);
			this.enqueue(async () => {
				let isLeft = true;
				try {
					await this.refusedNote(fileId, code);
					isLeft = false;
				} finally {
					this.refusing.delete(fileId);
					this.notes.settled(fileId, isLeft && !this.api.forAgent);
				}
			});
		};
		this.notes.claimed = (fileId, claim) => {
			const path = this.tree.byFile(fileId)?.path;
			if (path && claim) this.leaving.refusedByClaim(path, claim as Claim);
		};
		this.notes.leveled = (fileId, level) => this.enqueue(() => this.learnLevel(fileId, level));
		// Unsent edits that wouldn't merge onto a note's new segments: kept as a conflict copy, or, past a conflict
		// cap (or with the note gone), in .oxidian/unsaved/ under a name of its own: never thrown away.
		this.notes.layoutConflict = (fileId, text) =>
			this.enqueue(async () => {
				const rec = this.tree.byFile(fileId);
				try {
					if (!rec) throw new Error('gone');
					const copy = await conflictPath(this.ctx, rec.path);
					await this.ports.fs.writeText(copy, text);
					this.events.emit('conflict', { path: rec.path, copy });
					// (On a person's device the vault tells of the new file.)
					if (this.api.forAgent) this.ctx.again(copy);
				} catch (e) {
					const path = rec?.path ?? `${fileId}.md`;
					await this.saveUnsaved(path, text, conflictName(path, this.ctx.label, '', this.ctx.clock.now()));
					if (e instanceof ConflictCapError) this.conflictCapped(e);
				}
			});
		this.notes.progress = this.progressOf;
		const unkept = (what: string, why: unknown) => `${what} couldn't be kept on this device (${why instanceof Error ? why.message : String(why)}). Trying again.`;
		this.notes.unkept = (fileId, error) => {
			if (fileId) this.events.emit('error', { message: unkept('Its changes', error), path: this.tree.byFile(fileId)?.path });
			else if (error !== undefined) this.events.emit('error', { message: unkept('The list of notes with changes not sent yet', error) });
			this.status();
		};
		this.progressOf.unkept = () => {
			const { fileIds, why } = this.notes.refusedNotes;
			return fileIds.flatMap((id) => this.tree.byFile(id)?.path ?? []).map((path) => ({ path, message: unkept('Its changes', why) }));
		};
		this.progressOf.toCome = () => this.stillToCome();
		this.events.on('error', ({ message, path }) => {
			this.progressOf.lastError = { message, path, at: clock.now() };
			this.problem(path, message);
		});
		this.events.on('unsaved', ({ path, copy }) => void this.movedAside.set(path, copy));
		this.events.on('conflict', ({ path, copy }) => this.gone?.copied(path, copy));
		this.events.on('refused', ({ path, code }) => {
			// It waits for the folder to be free (`OutgoingGate`): nothing failed.
			if (code === 'claimed') return;
			// The move of a file, not the file: `OwedMoves` says why.
			if (this.owed.has(this.tree.get(path)?.fileId)) return;
			// Read-only files are the person's access, not a failure; anything else is.
			if (code === 'forbidden') {
				// A file synced here: the server has just said this person may only read it.
				const fileId = this.tree.get(path)?.fileId;
				if (fileId) this.enqueue(() => this.learnLevel(fileId, 'read'));
				else this.leaving.forbid(path);
				return;
			}
			this.refusals.set(path, code);
			const message = isErrorCode(code) ? ERROR_MESSAGES[code] : code;
			this.problem(path, message);
			this.progressOf.lastError = { message, path, at: clock.now() };
		});
		this.mobile = new MobileData(ports.store, clock, ports.network, ports.mobileData, (reason) => {
			if (reason === 'hour') void this.wakeWhenHourHasRoom();
		});
		this.ctx = {
			api: this.api,
			fs: ports.fs,
			store: ports.store,
			tree: this.tree,
			transfers: new Transfers(this.api, ports.fs, ports.chunking, this.progressOf, this.mobile, () => clock.now()),
			notes: this.notes,
			events: this.events,
			progress: this.progressOf,
			clock,
			label: ports.presence?.name ?? ports.device.deviceId,
			configDir: ports.configDir ?? '.obsidian',
			exclusions: ports.exclusions ?? [],
			deviceFiles: deviceFilesOf(ports.configDir ?? '.obsidian', ports.deviceFiles),
			gitRepos: [],
			ignored: (path) => this.leftovers.has(path) || !!ports.ignored?.(path),
			leaving: this.leaving,
			isExact: (path) => this.foldersNow.exact.some((folder) => within(path, folder)),
			learnFolders: () => this.readFolders(),
			deletesHeld: false,
			counted: ports.deleteBrake || ports.ignored ? new Set() : null,
			askedAbout: (path) => this.outOfSight(path) || this.comesAgain(path) || (!this.deletesGoing.has(path) && (!!this.askedStill(path) || !this.isCounted(this.tree.left(path) ?? this.tree.get(path)))),
			comesLater: async (path, hasWords = false) => {
				const rec = this.tree.get(path);
				if (!rec || !this.isAway(rec.fileId)) return false;
				if (hasWords) this.ctx.newWords.add(rec.fileId);
				this.retryRemote.set(rec.fileId, path);
				this.notThrough.add(rec.fileId);
				await this.saveRetries();
				return true;
			},
			newWords: new Set(),
			goneAtClose: new Set(),
			notTheirs: (path) => {
				const rec = this.askedStill(path);
				if (rec && !this.api.forAgent) this.keptThere.add(rec.fileId);
			},
			gone: this.gone,
			notTaken: (fileId) => (this.api.forAgent ? this.notes.notSent(fileId) || this.refusing.has(fileId) : this.notes.isOnlyHere(fileId)),
			conflicts: 0,
			conflictLog: [],
			conflictAllowed: new Set(),
			adoptConfig: false,
			adoptPaths: new Set(),
			configAdopted: [],
			saveConflictLog: () => ports.store.set('conflict-log', this.ctx.conflictLog),
			refused: new Map(),
			keptOwn: new Map(),
			held: new Set(),
			letGo: new Map(),
			inQuestion: new Map(),
			savedOpen: new Map(),
			asPut: new AsPut(),
			putBeside: new Set(),
			apartTold: new Set(),
			merges: ports.merges ?? new NoteMerges(),
			justWritten: new JustWritten(() => clock.now()),
			olderThan: async (path, fileId, now, last) => {
				const how = await this.ports.savedHere?.(path, now);
				return how === 'in step' ? null : this.ctx.justWritten.older(fileId, now, last, how ? PLUGIN_MS : HARDLY_MS);
			},
			mayBe: new MayBe({
				store: ports.store,
				tree: this.tree,
				api: this.api,
				now: () => clock.now(),
				// (One that can't be looked at isn't known to be there.)
				isMissing: async (rec) => !!this.tree.leftFile(rec.fileId) || (!this.unsettled(rec) && !this.ctx.movingFrom(rec.path) && (await this.isGone(this.placeOf(rec)).catch(() => true))),
				told: () => [...this.told].flatMap(([path, { fileId, was }]) => ((rec) => (rec ? [{ rec, was }] : []))(fileId === undefined ? this.tree.get(path) : this.tree.byFile(fileId))),
				placeOf: (rec) => this.placeOf(rec),
				isAsSynced: (rec) => this.holdsAsSynced(rec),
				openNotes: () => notesAhead(this.ctx).flatMap((fileId) => this.tree.byFile(fileId) ?? this.tree.leftFile(fileId) ?? []),
				openText: (fileId) => this.notes.text(fileId),
				hasText: (path) => isText(classify(this.ctx, path), path),
				textOf: (path) => this.textOnDisk(path),
				hashOf: async (path) => (await this.ctx.transfers.hashFile(path)).hash,
				hashOfText: (text) => this.ctx.transfers.hashText(text),
				statOf: (path) => ports.fs.stat(path).catch(() => null),
				headOf: (path) => firstBytes(ports.fs, path).catch(() => null),
				madeBy: (path, mtime) => ((mtime === undefined ? this.madeHere.has(path) : this.madeHere.isWrittenHere(path, mtime)) ? 'here' : (this.ports.madeBy?.(path) ?? null) && 'another')
			}),
			madeEmpty: new MadeEmpty(ports.store, (e) => this.events.emit('error', { message: `Could not save which new notes were made empty: ${e instanceof Error ? e.message : String(e)}` })),
			again: (path) => this.again.add(path),
			// (A program that keeps a log goes on writing in it: cleared each time, the file would come down again for each line.)
			changedHere: async (path) => (modeFor(path, this.modes) === 'demand' ? this.markUsed(path) : undefined),
			movingFrom: (path) => amongMoves(this.movesFrom, path),
			waitsForMove: (path, key, then) => this.waitsForMove(path, key, then),
			whileStarted: (answer) => this.whileStarted(answer),
			ownFolder: () => this.ownFolder(),
			cameBack: (rec, hasWords = false) => {
				if (this.api.forAgent && !this.isWanted(rec)) this.cameBack.set(rec.fileId, { was: rec.path, hasWords });
			}
		};
		this.api.onMarked = () => this.ctx.mayBe.marksChanged();
		const { commit } = this.api;
		// → KEY: here, as new, moved and deleted files, and changed ones that aren't notes, all go by this one call. (What is written in a note that the vault
		//   has goes by the notes' own, and is joined with what others wrote there, read or not.)
		this.api.commit = async (ops, marker) => {
			if (ports.folderChanged) await this.ownFolder();
			if (this.newsUnread) {
				this.refusedUnread = true;
				throw this.unreadError();
			}
			return commit(ops, marker);
		};
		this.madeHere = new MadeHere(ports.store, () => this.clock(), (path) => !!this.tree.get(path));
		this.ctx.staging = new PluginStaging(this.ctx);
		this.ctx.ownUpdates = new OwnUpdates(this.ctx, ports.ownCodeByUpdaterOnly ?? false);
	}

	on<K extends keyof EngineEvents>(event: K, fn: (value: EngineEvents[K]) => void): () => void {
		return this.events.on(event, fn);
	}

	async start(): Promise<void> {
		if (this.started) return;
		this.started = true;
		this.folderId = null;
		this.folderLeft = false;
		this.missingKnown = false;
		this.wentThroughAll = false;
		this.noticed = !!this.ports.deleteBrake;
		this.audienceKnown = false;
		this.lookedFor.clear();
		this.absentThen = null;
		// A new session: a first sync left unfinished asks for the server's list once more (see `wholeCount`).
		this.wholeCount = null;
		this.wholeListAsked = false;
		this.signedOut = null;
		this.foldersKnown = false;
		this.positionKnown = false;
		this.api.tryKeyAgain();
		// The store may have started over since (another folder), or been changed while stopped: read it again.
		this.usedCache = null;
		this.ready = (async () => {
			await this.claimStore();
			if (this.ports.adoptFrom && !(await trackedPaths(this.ports.store)).length) await this.takeFrom(this.ports.adoptFrom);
			// (Of another folder's store nothing is left: this folder came with the build that is in it.)
			const isAnew = await this.checkFolder();
			// (That file is there by now, on every device.)
			this.ignoresCase = (await this.ports.fs.stat(FOLDER_ID_FILE.toUpperCase()).catch(() => null)) !== null;
			await this.ctx.ownUpdates!.begin(this.newStore || isAnew);
			await this.tree.load();
			await this.ctx.madeEmpty.load();
			await this.madeHere.load();
			this.owedNow = await this.folderMoves();
			this.leftWithGit.clear();
			this.halfForgotten.clear();
			this.locked.clear();
			for (const key of await this.ports.store.keys(LEFT_WITH_GIT)) {
				const left = (await this.ports.store.get<StoredLeft>(key))!;
				this.leftWithGit.set(key.slice(LEFT_WITH_GIT.length), { size: -1, mtime: 0, standIn: false, repo: '', ...left });
			}
			this.readOnly = new Set((await this.ports.store.keys(READ_ONLY)).map((key) => key.slice(READ_ONLY.length)));
			this.levelChecked = new Set();
			await this.notes.load();
			this.position = (await this.ports.store.get<number>('position')) ?? 0;
			this.positionKnown = true;
			// (Those told of since the start: nothing was read in between.)
			for (const move of this.moving) move.read ??= this.position;
			// Files the Windows setup program downloaded before Obsidian first opened: recorded as synced before the
			// first read of the log and before the join choices, so the replay moves, updates or deletes them rather
			// than meeting strangers at synced paths (see setup-seed.ts).
			if (this.position === 0) await importSetupSeed(this.ctx, this.ports.device);
			this.foldersNow = { exact: (await this.ports.store.get<string[]>(EXACT_FOLDERS)) ?? [], claims: [] };
			this.ignoredChanges.clear();
			for (const [fileId, path] of (await this.ports.store.get<[string, string][]>(IGNORED_CHANGES)) ?? []) this.ignoredChanges.set(fileId, path);
			this.leftAloneIds = new Set((await this.ports.store.get<string[]>(LEFT_ALONE)) ?? []);
			if (this.api.forAgent) await this.owed.load();
			await this.gone?.load();
			this.heldDeletes = new Set((await this.ports.store.get<string[]>(HELD_DELETES)) ?? []);
			for (const fileId of await this.listed(TAKE_BACK)) this.takingBack.add(fileId);
			this.notAsked = new Map((await this.toFetch()).map((path) => [path, null]));
			for (const fileId of (await this.ports.store.get<string[]>(MOVED_OUT)) ?? []) this.movedOut.add(fileId);
			this.modes = (await this.ports.store.get<DeviceModeSetting[]>(DEVICE_MODES)) ?? [];
			this.toLeave = new Set(await this.listed(TO_REMOVE));
			const gone = (await this.ports.store.get<KeptGone[]>(TOLD_GONE)) ?? [];
			this.goneKept = JSON.stringify(gone);
			const names = (await this.ports.store.get<string[]>(NAMES_LEFT)) ?? [];
			this.namesKept = JSON.stringify(names);
			for (const path of names) this.leavesName(path);
			this.cameBefore = new Set((await this.ports.store.get<string[]>(CAME_SINCE)) ?? []);
			if (this.cameBefore.size) await this.ports.store.delete(CAME_SINCE);
			for (const [fileId, by] of gone) {
				const rec = this.recordOf(fileId);
				if (rec) this.gather(rec, undefined, by);
			}
			// What this machine leaves alone is learned from a look at its disk (an ignore file, a repository): before anything comes
			// down, or the first read of the log would write into it.
			if (this.ports.ignored) {
				await this.ports.fs.list();
				this.ctx.gitRepos = this.ports.fs.gitRepos();
			}
			this.standInsFrom = new Map((await this.placeholderMoves()).map((m) => [m.fileId, m.from]));
			await this.movesUnheard();
			this.quietDays = (await this.ports.store.get<number>(DEMAND_DAYS)) ?? LIMITS.demandDays;
			await this.findLeftovers();
			this.ctx.conflictLog = (await this.ports.store.get<{ path: string; at: number }[]>('conflict-log')) ?? [];
			await this.markFreed();
			await this.settleSwaps();
			this.rememberWifiPaths(await this.waitingRemote());
			await this.ctx.staging!.resume();
			this.codeLeft = this.ctx.staging!.any;
			this.progressOf.first = !(await this.ports.store.get<boolean>(READ_THROUGH));
			this.ctx.adoptConfig = !!this.ports.adoptConfig && !(await this.ports.store.get<boolean>('config-settled'));
			if (this.ctx.adoptConfig) {
				// What this device had when it joined, recorded once (a restart part-way keeps the same list).
				let atJoin = await this.ports.store.get<string[]>('config-at-join');
				if (!atJoin) {
					atJoin = (await this.ports.fs.list()).map((e) => e.path).filter((p) => p.startsWith(this.ctx.configDir + '/'));
					await this.ports.store.set('config-at-join', atJoin);
				}
				this.ctx.adoptPaths = new Set(atJoin);
			}
			this.progressOf.position = this.position;
			for (const fileId of (await this.ports.store.get<string[]>('new-words')) ?? []) this.ctx.newWords.add(fileId);
			for (const [fileId, key, copies] of (await this.ports.store.get<[string, string, true?][]>('retry-remote')) ?? []) {
				this.retryRemote.set(fileId, key);
				if (copies) this.copiesLeft.add(fileId);
				this.progressOf.failed.set(key.replace(/^hidden:/, ''), 'Not synced yet; tried again on the next pass.');
			}
			// (REPORT: until it succeeds nothing is compared, and each pass asks again before it does anything.)
			for (const notice of [() => this.noticeLeft(), () => this.noticeEmptied()]) {
				await notice().catch((e: unknown) => this.events.emit('error', { message: e instanceof Error ? e.message : String(e) }));
			}
			await this.applyJoinChoices();
		})();
		try {
			await this.ready;
		} catch (e) {
			// PROPAGATE: nothing may sync on a half-loaded engine (or without the join choices): passes see `started`.
			this.started = false;
			throw e;
		}
		// Stopped while loading: stays stopped.
		if (!this.started) return;
		this.conn.start();
		if (!this.conn.connected) this.schedulePoll();
		this.queuePass();
	}

	/**
	 * @description The network came back, or the app is in front again (the plugin calls this on the window's
	 *   `online` and the document turning visible). A socket that's down reconnects now rather than at the end of
	 *   its backoff (up to 30 s), one that looks open is pinged so a dead one is found in 10 s, and the log is read
	 *   at once, so what changed elsewhere meanwhile shows without waiting for either.
	 */
	nudge(): void {
		if (!this.started) return;
		if (this.signedOut) return;
		const go = () => {
			if (!this.started) return;
			this.trace('nudge', { connected: this.conn.connected });
			this.conn.nudge();
			this.readLogQuietly('nudge');
		};
		if (!this.ports.folderChanged) return go();
		// → KEY: first of all. The app may have been away for long, and what is read of the log is written into the folder.
		this.ownFolder().then(go, (e: unknown) => {
			// REPORT, where the disk gave no answer: the next pass asks again. (Another folder was told of.)
			if (!this.folderLeft) this.events.emit('error', { message: `Couldn't look at the vault's folder: ${e instanceof Error ? e.message : String(e)}` });
		});
	}

	/**
	 * @description The device's network changed (`Ports.network` answers differently now: Wi-Fi back, mobile data,
	 *   abroad), or the person's mobile-data limits did. Files waiting for Wi-Fi go now, when they may: a pass reads
	 *   the limits again and looks at each.
	 */
	networkChanged(): void {
		if (!this.started || !this.mobile.waiting.size) return;
		// Refused under the old network: the pass finds again whatever still waits under the new one.
		this.mobile.waiting.clear();
		this.queuePass();
	}

	/**
	 * @description The files waiting for Wi-Fi (or for the hour's mobile data to make room), by path, with why: what
	 *   the plugin's status says. Empty on Wi-Fi once a pass has run.
	 */
	waitingForWifi(): ReadonlyMap<string, WaitReason> {
		return this.mobile.waiting;
	}

	/** Arms one wake-up for when the hour's mobile data has room again: a pass then sends what waited for it. */
	private async wakeWhenHourHasRoom(): Promise<void> {
		if (this.hourTimer) return;
		// Armed before the store is read, so refusals arriving together arm only one.
		this.hourTimer = () => {};
		let at: number | null;
		try {
			at = await this.mobile.roomAt();
		} catch (e) {
			// REPORT: no wake-up is armed; what waits goes at the next pass, or on Wi-Fi.
			this.hourTimer = null;
			this.events.emit('error', { message: `Couldn't read this hour's mobile data: ${e instanceof Error ? e.message : String(e)}` });
			return;
		}
		// Nothing counted, and still refused: the file is larger than a whole hour allows. No hour makes room for it;
		// it waits for Wi-Fi (`networkChanged`).
		if (at === null || !this.started) {
			this.hourTimer = null;
			return;
		}
		this.hourTimer = this.clock().after(Math.max(1_000, at - this.clock().now()), () => {
			this.hourTimer = null;
			if (this.started) this.queuePass();
		});
	}

	/**
	 * While the socket is down, reads the log every `LIMITS.offlinePollMs` (the log only, never a scan of the disk),
	 * so a change made elsewhere doesn't wait for the next full pass; or as `Ports.poll` says, slower each time until
	 * something comes or goes (`pollSooner`). Stops once the socket is back, or the engine is, or the connection gave up
	 * for good (this device removed, or its Oxidian too old: the server refuses it anyway).
	 */
	private schedulePoll(wait = this.pollWait): void {
		if (this.stopPoll || !this.started || this.signedOut) return;
		this.stopPoll = this.clock().after(wait, () => {
			this.stopPoll = null;
			if (!this.started || this.conn.connected) return;
			if (this.conn.stopped) {
				if (!this.api.forAgent) return;
				const left = this.letGoAt + this.letGoWait - this.clock().now();
				if (left > 0) return this.schedulePoll(left);
				this.enqueue(() => this.letGo());
				return;
			}
			this.pollWait = Math.min(this.pollWait * 2, this.pollTimes.idle);
			this.trace('poll', {});
			// No socket to say when they change. (Before the log: what comes down is merged or not by which folders are exact.)
			if (this.clock().now() - this.foldersAt >= FOLDERS_EVERY_MS) this.enqueue(() => this.readFolders());
			this.readLogQuietly('poll');
			this.schedulePoll();
		});
	}

	private cancelPoll(): void {
		this.stopPoll?.();
		this.stopPoll = null;
		this.pollWait = this.pollTimes.active;
	}

	/** How often the log is read without a socket: at first, and once nothing comes of it. */
	private get pollTimes(): { active: number; idle: number } {
		const { activeMs = LIMITS.offlinePollMs, idleMs = activeMs } = this.ports.poll ?? {};
		return { active: activeMs, idle: Math.max(activeMs, idleMs) };
	}

	/** Something came from the server or went to it: without a socket, the log is read often again, starting now. */
	private pollSooner(): void {
		if (this.pollWait === this.pollTimes.active) return;
		this.pollWait = this.pollTimes.active;
		if (!this.stopPoll) return;
		this.stopPoll();
		this.stopPoll = null;
		this.schedulePoll();
	}

	/**
	 * The server closed an agent's machine's socket for good: its workspace ended or has a new key, or the machine was dropped
	 * for newer ones. One request asks which, showing the key: refused, the engine is signed out; otherwise it goes on. Closed
	 * for good again and again, it asks half as often each time (`LET_GO_MAX_MS`).
	 */
	private async letGo(): Promise<void> {
		if (!this.started || this.signedOut) return;
		const now = this.clock().now();
		this.letGoWait = now - this.letGoAt > LET_GO_FORGOTTEN_MS ? this.pollTimes.active : Math.min(this.letGoWait * 2, LET_GO_MAX_MS);
		this.letGoAt = now;
		try {
			await this.api.changes(this.position);
		} catch (e) {
			// RECOVER: signed out was told by the refusal itself (`endSession`); out of reach, it's asked again below.
			if (!transient(e)) throw e;
		}
		if (!this.started || this.signedOut) return;
		this.conn.start();
		this.schedulePoll();
	}

	/** This agent's machine can't sign in any more: the socket, the polling and the passes stop, and nothing is asked again. */
	private endSession(code: 'unauthorized' | 'agent-ended'): void {
		if (this.signedOut) return;
		this.signedOut = code;
		this.cancelPoll();
		this.conn.stop();
		this.events.emit('signed-out', { code });
	}

	/**
	 * Queues one read of the log whose network failures are expected (offline, the app just woken), so they aren't
	 * reported: the next poll, or the socket once back, tries again. Wanted like a push's (`pullWanted`), so a scan
	 * under way reads it between two files rather than this waiting for the scan.
	 */
	private readLogQuietly(reason: 'poll' | 'nudge'): void {
		// Closed for good (this device removed, its Oxidian too old): the server refuses it anyway.
		if (this.conn.stopped) return;
		this.pullWanted = true;
		if (this.quietRead) return;
		this.quietRead = true;
		this.enqueueRead(async () => {
			this.quietRead = false;
			// Read already, between two files of a scan.
			if (!this.pullWanted || !(await this.loaded())) return;
			try {
				this.trace('pull', { reason });
				await this.pullNow();
			} catch (e) {
				// RECOVER: a read that couldn't reach the server waits for the next poll, push or pass; anything else is a
				// real failure, reported as any read's is.
				if (!transient(e)) throw e;
			}
		});
	}

	/**
	 * Whether the last read of the log reached the server. When one does after reads that didn't, with the socket
	 * still down, the network is back: the socket is tried now (see `readLog`).
	 */
	private logReachable = true;

	/** A debug line with its time (see `Ports.trace`). The caller builds `fields` either way; nothing more is when no one listens. */
	private trace(event: TraceEvent, fields: Record<string, unknown>): void {
		const out = this.ports.trace;
		if (out) out(event, { at: this.clock().now(), ...fields });
	}

	/**
	 * An error or refusal was reported: it fails the look at its own path, if one is running. One naming no path fails
	 * the look running when it's the only one (as when looks went one at a time); with several, none can be blamed.
	 */
	private problem(path: string | undefined, message: string): void {
		if (path !== undefined) {
			if (this.looking.has(path)) this.looking.set(path, message);
			return;
		}
		if (this.looking.size === 1) for (const key of this.looking.keys()) this.looking.set(key, message);
	}

	/**
	 * Marks the store as this device's, or refuses one another device already marked.
	 * @throws StoreOfAnotherDevice
	 */
	private async claimStore(): Promise<void> {
		const { deviceId } = this.ports.device;
		let owner = await this.ports.store.get<string>(STORE_DEVICE);
		if (owner && owner !== deviceId && owner === this.ports.formerDevice) {
			// The same machine under the id it has now. Its join choices stay applied: they may have been changed since.
			// (They go first: a crash in between leaves the store the former id's, and this runs again.)
			if ((await this.ports.store.get<string>(JOIN_CHOICES_FOR)) === owner) await this.ports.store.set(JOIN_CHOICES_FOR, deviceId);
			await this.ports.store.set(STORE_DEVICE, deviceId);
			owner = deviceId;
		}
		if (owner && owner !== deviceId) throw new StoreOfAnotherDevice(owner);
		this.newStore = !owner;
		if (!owner) await this.ports.store.set(STORE_DEVICE, this.ports.device.deviceId);
	}

	/**
	 * Before anything is loaded: whether the store's file list is this folder's (`folder-identity.ts`). When it isn't,
	 * the folder's state is forgotten (nothing deleted anywhere), and the folder fills from the server. A folder without an
	 * id gets one, and the store records it.
	 * → GOTCHA: a start may be cut short at any step of this. `folder-identity.ts` says why the order is what it is.
	 * @returns whether it started over
	 */
	private async checkFolder(): Promise<boolean> {
		const { store, fs, folder } = this.ports;
		const here = await this.folderIdHere();
		if (folder !== undefined && here !== folder) throw new FolderReplaced();
		const known = (await store.get<string>(STORE_FOLDER)) ?? null;
		const tracked = await trackedPaths(store);
		const verdict = await folderVerdict(tracked.length, known, here, async () =>
			presence(
				tracked,
				// (Those that can't be seen now say nothing against this folder.)
				[...(await this.listDisk()).map((e) => e.path), ...tracked.filter((path) => this.outOfSight(path))],
				this.ctx.configDir
			)
		);
		// A store that has a place in the log and lists nothing: it may have lost its list. Read on from there, what came before would never
		// come. (Where the ids say that it is this folder's, it is taken at its word: a vault may well be empty.)
		const lostList = !tracked.length && !(here && known === here) && (await store.get<number>('position')) !== undefined;
		const startsOver = verdict === 'other-folder' || verdict === 'not-here' || lostList;
		const id = here ?? newFolderId();
		if (!here) {
			// (All of it was looked at since: a vault may just be being set up here, which has written its own.)
			if (folder !== undefined && (await this.folderIdHere())) throw new FolderReplaced();
			await fs.writeText(FOLDER_ID_FILE, id);
		}
		if (startsOver) {
			const { keys, proven } = await this.provenState(store);
			for (const key of KEPT_FOR_ANOTHER_FOLDER) keys.add(key);
			// → KEY: in this order, whatever order the store lists them in, as a start may be cut short after any one:
			//   - the place in the log first. A list with nothing in it any more is taken for this folder's: read on from the old place, what
			//     came before that would never come;
			//   - the records after everything else: as long as one is left, the next start starts over too, and clears the rest;
			//   - last, what says which notes hold an edit not sent. Without it, such a note's record would be taken for proven.
			const [listed] = recordKeys({ path: '', fileId: '' });
			const rest = (await store.keys('')).filter((key) => !keys.has(key) && key !== EDITED_NOTES && key !== 'position');
			await store.delete('position');
			for (const key of rest) if (!key.startsWith(listed)) await store.delete(key);
			for (const key of rest) if (key.startsWith(listed)) await store.delete(key);
			await store.delete(EDITED_NOTES);
			if (verdict === 'other-folder' || verdict === 'not-here') this.events.emit('folder-reset', { reason: verdict, files: tracked.length, kept: proven });
		}
		if (known !== id) await store.set(STORE_FOLDER, id);
		this.folderId = id;
		return startsOver;
	}

	/** The id of the folder that this engine runs in (`checkFolder`), or null as long as that isn't settled. */
	private folderId: string | null = null;
	/** The folder isn't the one any more that this engine started in, and it is being stopped for that (`Ports.folderChanged`). */
	private folderLeft = false;
	/** The folder's id is being looked at just now. */
	private folderAsked: Promise<void> | null = null;

	/**
	 * Makes sure that the folder is still the one that this engine started in. Asked before anything of it is compared or sent, and before
	 * anything is written into it.
	 * → WHY: on a phone Obsidian stays open for days. The folder was deleted meanwhile, and the vault installed again at the same path: what
	 *   the new one didn't bring was deleted for everyone, and where it was another person's, the files of both went to both (2026-12-26).
	 * → KEY: only an id that is really gone, or really another, counts. A disk that gives no answer says nothing: nothing is sent then either, and
	 *   it is asked again next time.
	 * → NOTE: it takes one read of a small file, which all who ask meanwhile share.
	 * @throws when it isn't, or can't be told
	 */
	private ownFolder(): Promise<void> {
		this.folderAsked ??= this.askFolder().finally(() => (this.folderAsked = null));
		return this.folderAsked;
	}

	/** The look itself of `ownFolder`, and what follows where the folder isn't this engine's any more. */
	private async askFolder(): Promise<void> {
		const { folderChanged } = this.ports;
		if (!folderChanged || this.folderId === null) return;
		const refuse = () => {
			throw new Error("The vault's folder isn't the one that sync started in any more.");
		};
		if (this.folderLeft) refuse();
		let here = await this.folderIdHere();
		for (let i = 1; here === null && i < ID_LOOKS; i++) {
			await this.pause(GONE_QUIET_MS);
			here = await this.folderIdHere();
		}
		if (here === this.folderId) return;
		this.folderLeft = folderChanged(here !== null ? 'other' : (await this.idless()).is);
		refuse();
	}

	/**
	 * @description The folder that has lost its id, as it is now. Also once this engine is stopped: whoever is to give it another one looks at it
	 *   until nothing in it changes any more.
	 * @returns `is`: see `FolderChange`; `paths`: of every file in it
	 * @throws when it can't be listed
	 */
	async idless(): Promise<{ is: Exclude<FolderChange, 'other'>; paths: string[] }> {
		const paths = (await this.listDisk()).map((e) => e.path);
		return { is: changeOf(this.tree.all().map(this.places()), paths, this.ctx.configDir, ownCodeDir(this.ctx)), paths };
	}

	/**
	 * The keys of a store's records that this folder's disk proves (the file at the recorded path has the recorded
	 * content; for a placeholder, the placeholder's): what may be kept, or taken, of a list that isn't this folder's
	 * own. Notes' live state isn't kept with them (the engine fetches it again, as for a note it hasn't opened); their
	 * agreed text is. A note with edits the server may not have (`EDITED_NOTES`) is never kept: it proves nothing.
	 * Nothing is changed.
	 */
	private async provenState(from: LocalStore): Promise<{ keys: Set<string>; proven: number }> {
		const keys = new Set<string>();
		let proven = 0;
		// → GOTCHA: a note edited here and maybe not sent proves nothing: its record and agreed text already hold the
		//   edit (they're written when the disk is read in, before it goes up), so keeping them would make the
		//   server's text read as a deliberate removal of that edit. Left out, it's a stranger at its path: adopted
		//   if the server's text is the same, else kept as a conflict copy. The list is saved before the agreed text
		//   (`agree` waits for it), so no agreed edit is missing from it.
		// → NOTE: an entry goes once the server's count is known to pass it (a welcome, or a mark sent over HTTP), so
		//   the list can hold a note already sent: that costs a conflict copy where a merge would have done.
		// → NOTE: a store two pairings shared (from before each pairing had its own, `takeFrom`) holds the list of
		//   whichever pairing saved it last, pruned by that pairing's own count: a note only the other pairing edited
		//   may be missing from it, and is then kept as it was before this list was read here.
		const unsent = new Set(((await from.get<[string, number][]>(EDITED_NOTES)) ?? []).map(([fileId]) => fileId));
		for (const path of await trackedPaths(from)) {
			const rec = (await from.get<TreeRecord>(recordKeys({ path, fileId: '' })[0])) ?? null;
			// (RECOVER: one that can't be looked at proves nothing, and doesn't keep sync from starting.)
			if (!rec || unsent.has(rec.fileId) || !(await this.diskProves(rec).catch(() => false))) continue;
			proven++;
			for (const key of recordKeys(rec)) keys.add(key);
			// A note's agreed text is what its record's hash is of, which the disk just proved: kept with it, a disk edit
			// made later merges against it (after the server's state is fetched) rather than against nothing.
			if (rec.kind === 'note') keys.add(`text:${rec.fileId}`);
		}
		return { keys, proven };
	}

	/** Whether the disk holds exactly what a record says was last synced there. */
	private async diskProves(rec: TreeRecord): Promise<boolean> {
		const stat = await this.ports.fs.stat(rec.path);
		if (!stat) return false;
		if (rec.kind === 'note') return (await textHash(await this.ports.fs.readText(rec.path))) === rec.hash;
		return unchanged(rec, stat) || (await this.diskHashIs(rec.path, rec.hash));
	}

	/**
	 * Copies, into this device's new store, its choices and the records its disk proves from the store it shared
	 * with another device (`Ports.adoptFrom`), which is only read.
	 */
	private async takeFrom(shared: LocalStore): Promise<void> {
		const { keys } = await this.provenState(shared);
		for (const key of TAKEN_FROM_A_SHARED_STORE) keys.add(key);
		for (const key of keys) {
			const value = await shared.get<unknown>(key);
			if (value !== undefined) await this.ports.store.set(key, value);
		}
	}

	/** This folder's id (`FOLDER_ID_FILE`), or null when it has none, or not a usable one. @throws when it's there and can't be read */
	private async folderIdHere(): Promise<string | null> {
		try {
			return folderIdIn(await this.ports.fs.readText(FOLDER_ID_FILE));
		} catch (e) {
			// RECOVER: it isn't there. (Read first: that is all it takes where it is.)
			if (!(await this.ports.fs.stat(FOLDER_ID_FILE))) return null;
			throw e;
		}
	}

	/**
	 * Whether loading (and the join choices) finished, waiting for it. A full pass asks first, so nothing
	 * comes down before the choices are in place, nor at all after a failed start (whose caller has the error).
	 */
	private async loaded(): Promise<boolean> {
		// RECOVER: a failed load is `start`'s to report (it threw it to its caller and cleared `started`).
		await this.ready?.catch(() => undefined);
		return this.started;
	}

	/**
	 * The choices made before joining (`Ports.joinChoices`), as part of loading: before the socket opens and before
	 * any pass, so nothing comes down under the old choices. Applied at every start until the store marks them done
	 * for this device (`JOIN_CHOICES_FOR`), so a crash or a failure part-way applies them again next time. Parents
	 * go before their subfolders, so the nearest setting wins whatever order the file listed them in.
	 * @throws what `setDemandDays` or storing the choices throws (`start` then fails)
	 */
	private async applyJoinChoices(): Promise<void> {
		const choices = this.ports.joinChoices;
		if (!choices) return;
		if ((await this.ports.store.get<string>(JOIN_CHOICES_FOR)) === this.ports.device.deviceId) return;
		if (choices.quietDays !== undefined) await this.setDemandDays(choices.quietDays);
		const depth = (path: string) => (path === '' ? 0 : path.split('/').length);
		const folders = [...(choices.folders ?? [])].sort((a, b) => depth(a.path) - depth(b.path));
		for (const { path, mode } of folders) await this.applyDeviceModeNow(path, mode);
		await this.ports.store.set(JOIN_CHOICES_FOR, this.ports.device.deviceId);
	}

	/**
	 * The app is about to go: tells the others now that this person is in no file any more (`NoteDocs.goingAway`).
	 * → NOTE: there is no time left to ask whose folder this is (`ownFolder`): nothing is read from it, and an engine that has left it says nothing.
	 */
	goingAway(): void {
		if (this.started && !this.folderLeft) this.notes.goingAway();
	}

	async stop(): Promise<void> {
		if (this.started && this.toldGone.size) this.queueTask(() => this.judgeGone({ last: true }));
		this.started = false;
		this.forgetAhead();
		for (const giveUp of [...this.untilStopped]) giveUp();
		this.cancelPoll();
		this.hourTimer?.();
		this.hourTimer = null;
		this.placeholderCheck?.();
		this.placeholderCheck = null;
		this.heldTimer?.();
		this.heldTimer = null;
		this.deletesTimer?.();
		this.deletesTimer = null;
		this.goneTimer?.();
		this.goneTimer = null;
		this.longestTimer?.();
		this.longestTimer = null;
		this.byHere.halt();
		this.byAnother.halt();
		for (const { passing } of this.toldGone.values()) passing?.halt();
		this.burstEnd?.();
		this.burstEnd = null;
		this.refusedTimer?.();
		this.refusedTimer = null;
		// A start still loading finishes first (it then stays stopped), so its store isn't closed under it.
		await this.ready?.catch(() => undefined);
		this.conn.stop();
		await this.idle();
		this.toldGone.clear();
		this.nameWaits.clear();
		this.namesUnseen.clear();
		this.byHere.clear();
		this.byAnother.clear();
		this.askWaits = false;
		// After the last catch-up: nothing the notes armed may fire once this engine is stopped (`NoteDocs.stop`).
		await this.notes.stop();
		await this.ctx.madeEmpty.settled();
		await this.madeHere.settled();
	}

	/** Ends each wait of `whileStarted`. */
	private readonly untilStopped = new Set<() => void>();

	/**
	 * What `answer` brings, unless this engine is stopped first (`Ctx.whileStarted`): a stop doesn't wait for that request, and whatever
	 * would follow on its answer doesn't happen.
	 * @throws what `answer` throws; a `network` SyncError once the engine is stopped
	 */
	private whileStarted<T>(answer: Promise<T>): Promise<T> {
		return new Promise<T>((resolve, reject) => {
			const giveUp = () => reject(new SyncError('network'));
			this.untilStopped.add(giveUp);
			void answer.then(resolve, reject).finally(() => this.untilStopped.delete(giveUp));
			if (!this.started) giveUp();
		});
	}

	/** Subscribes over the socket; the answer and later changes arrive as 'subscription' events. */
	subscribe(spec: SubscriptionSpec): boolean {
		return this.conn.send(JSON.stringify({ t: 'subscribe', sub: spec }));
	}

	get connected(): boolean {
		return this.conn.connected;
	}

	/** What's happening now and what has travelled since the engine started, for a status display. */
	get progress(): SyncProgress {
		// (Files known to be missing, asked about or to come again, have a record here and nothing else.)
		const missing = [...new Set([...this.heldDeletes, ...this.takingBack])].filter((fileId) => this.recordOf(fileId)).length;
		return this.progressOf.snapshot(this.conn.connected, this.busy(), this.tree.size - missing - this.unseenFiles);
	}

	/** What a file on the disk says; null: it's too much, or nothing is there. */
	private async textOnDisk(path: string): Promise<string | null> {
		const { fs } = this.ports;
		return ((await fs.stat(path))?.size ?? Infinity) <= BASE_TEXT_MAX ? fs.readText(path) : null;
	}

	/**
	 * @description The person's own files that look like copies or backups of ones they marked Private, and that somebody sees who doesn't see those (open-copies.ts).
	 *   They're for a question to the person: nothing is changed here. Not on the machine of an AI access.
	 * @param left - those that the person has answered for
	 */
	async copiesOthersSee(left: readonly FileId[] = []): Promise<OpenCopiesFound> {
		if (this.api.forAgent) return { copies: [], isMore: false };
		const { entries } = await this.api.sharingTree();
		return openCopies({
			entries,
			left,
			here: (fileId) => {
				const rec = this.tree.byFile(fileId);
				return rec && !rec.placeholder ? { path: this.placeOf(rec), hash: rec.hash, size: rec.size } : null;
			},
			hasText: (path) => isText(classify(this.ctx, path), path),
			// RECOVER: one that can't be read isn't named.
			textOf: (path) => this.textOnDisk(path).catch(() => null),
			headOf: (path) => firstBytes(this.ports.fs, path).catch(() => null)
		});
	}

	/** One full pass: the server's changes, then the disk's. Resolves when everything queued is done. */
	async syncNow(): Promise<void> {
		this.queuePass();
		await this.idle();
	}

	/**
	 * @description Sends everything on this device that syncs, and says whether the server has it all: for a machine about to
	 *   go away. Unlike `syncNow` it never takes silence for success: it's done only when a whole pass, begun after the
	 *   call, looked at every file, the server's log was read, and the server answered for every file and every note's edit.
	 *   Files something still writes to are looked at again until they go or `waitMs` is up.
	 *   By then, or a few seconds after its pass, it's answered whatever else is queued: not done, if that is more than reads of the log.
	 * → NOTE: a file made or changed after the call is sent too when the vault told of it (`fileChanged`), but isn't promised.
	 */
	async flush(options: FlushOptions = {}): Promise<FlushReport> {
		const until = this.clock().now() + (options.waitMs ?? FLUSH_WAIT_MS);
		const before = this.lastPass.n;
		let settled = until;
		if (options.allowDeletes) this.allowDeletes();
		const names = options.allowDelete?.length ? options.allowDelete : null;
		const namesOver = names && this.deleteOnly(names);
		if (options.allowMoves) this.movesAllowed = true;
		if (options.allowNew) this.newAllowed = new Set(options.allowNew);
		// Asked for, it's asked anew what waits here.
		this.showed.clear();
		// Who holds which folder may have changed since it was heard: every file is tried.
		this.leaving.forgetClaims();
		try {
			// (It may have gone up a moment ago.)
			for (const path of options.allowNew ?? []) await this.gone?.meant(path);
			this.queuePass();
			await this.queue;
			settled = Math.max(until, this.clock().now() + FLUSH_SETTLE_MS);
			await this.idle({ reads: false, until: settled });
			while (this.mayGoOn() && this.leaving.waiting().length && this.clock().now() < until) {
				const wait = Math.min(FLUSH_LOOK_MS, until - this.clock().now());
				await new Promise<void>((resolve) => void this.clock().after(wait, resolve));
				this.queueLookAtHeld();
				await this.idle({ reads: false, until });
			}
			const notes = this.mayGoOn() ? await this.notes.confirm() : null;
			if (notes?.error) this.stoppedBy(notes.error);
			await this.idle({ reads: false, until: settled });
		} catch (e) {
			// RECOVER: the answer says so (`local`): this machine's store fails outside a pass too.
			this.cutBy(e);
		} finally {
			// This pass alone: one that never got to its deletes (offline) must not leave them allowed for a later one.
			if (options.allowDeletes) this.deletesAllowed = false;
			if (options.allowMoves) this.movesAllowed = false;
			if (options.allowNew) this.newAllowed = new Set();
		}
		const report = await this.reportInTurn(before, settled);
		const notMissing = ((names && this.named.get(names)) ?? []).flatMap(({ readings, is }) => (is === null ? [readings[0]] : []));
		namesOver?.();
		return { ...report, ...(notMissing.length ? { notMissing } : {}) };
	}

	/**
	 * @description From now on, until what this answers is called, a missing file is deleted in the vault only when it's one of these
	 *   (`FlushOptions.allowDelete`). Before `start` too, whose first pass would otherwise send a few deletes without asking.
	 */
	deleteOnly(names: readonly DeleteName[]): () => void {
		// (Said already, for the pass that `start` made: what that found missing counts, and whoever said it first ends it.)
		if (this.named.has(names)) return () => {};
		this.named.set(names, names.map((name) => ({ readings: typeof name === 'string' ? [name] : name, is: null })));
		return () => void this.named.delete(names);
	}

	/** Whether anything more can go up now: running, signed in, and not stopped by the network or the server's limits. */
	private mayGoOn(): boolean {
		return this.started && !this.signedOut && this.lastPass.stopped === null;
	}

	/**
	 * What `flush` answers, said in a turn of its own in the queue.
	 * → KEY: then nothing is under way. A read of the log, which `flush` doesn't wait for when it only follows another, may be putting a file aside or have
	 *   left one to be looked at again: in the middle of that nothing yet says so.
	 * @param until - from then on it's answered between any two things in the queue, if there is more to do: so it isn't done, whatever comes of the rest
	 */
	private async reportInTurn(before: number, until: number): Promise<FlushReport> {
		for (let tries = FLUSH_TURNS; ; tries--) {
			this.reportsQueued++;
			const report = await new Promise<FlushReport | null>((resolve) => {
				const early = () => {
					if (this.onlyReadsLeft() || this.clock().now() < until) return;
					this.reportsDue.delete(early);
					resolve(this.flushReport(before));
				};
				this.reportsDue.add(early);
				this.enqueue(async () => {
					if (this.reportsDue.delete(early)) resolve(this.onlyReadsLeft() || tries <= 0 ? this.flushReport(before) : null);
					this.reportsQueued--;
				});
			});
			if (report) return report;
			await this.idle({ reads: false, until });
		}
	}

	/** (In a turn of the queue: `reportInTurn`.) */
	private flushReport(before: number): FlushReport {
		const pass = this.lastPass;
		const held = this.progressOf.paused ? 'delete-brake' : this.ctx.deletesHeld ? 'deletes-refused' : null;
		// A pass cut short for a reason nobody named (the engine was stopped): never taken for done.
		const cut = pass.n > before && pass.whole ? null : 'local';
		// The log couldn't be read, for a reason that is neither the network's nor the server's: that one is told, not that the server is out of reach.
		const unread = (this.refusedUnread || pass.butForRead) && this.readFailed !== null && !transient(this.readFailed) ? this.readFailed : null;
		const stopped = this.signedOut ? 'signed-out' : pass.stopped === 'local' ? 'local' : (held ?? (unread === null ? (pass.stopped ?? cut) : 'local'));
		const { waiting, refused } = this.notSent();
		const moves = this.owed.asked();
		for (const [path, copy] of this.movedAside) refused.push({ path, why: `The server didn't take this change. Your version is kept in ${copy}.` });
		this.movedAside.clear();
		for (const [fileId, { was, hasWords }] of this.cameBack) {
			const path = this.tree.byFile(fileId)?.path;
			// (Not here yet: it's said once it is. Or moved here, and the server hasn't taken that yet.)
			if (path === undefined || this.owed.has(fileId) || this.standInsFrom.has(fileId)) continue;
			this.cameBack.delete(fileId);
			const since = hasWords ? 'Someone else wrote in it' : 'It was renamed, moved, or given to somebody else in the vault';
			// → KEY: that it's somewhere else now says nothing of who moved it, or when. It may have gone along with its folder, by this agent's own hand, without
			//   having been on the disk just then. So it's told of wherever it is, and nothing is said of how it came there.
			const [at, where] = path === was ? ['', 'once more'] : [`, at "${path}" now`, 'there'];
			refused.push({ path: was, why: `${since} before it was deleted here, so it's here again${at}. If you still mean to delete it, delete it ${where}.` });
		}
		// (With something refused as the news was unread, a pass is still to come.)
		return {
			done: stopped === null && !waiting.length && !refused.length && !moves.length && !this.refusedUnread && this.onlyReadsLeft() && !this.waitsForWave() && !this.notes.pending(),
			waiting,
			refused,
			moves,
			stopped,
			...(stopped === 'local' ? { error: pass.error ?? unread ?? new Error('Sync was stopped before it had looked at everything.') } : {})
		};
	}

	/**
	 * What isn't on the server as far as the looks so far know: held, failed, waiting for Wi-Fi, or a note's edit unconfirmed.
	 * @param onDisk - the disk as just listed. Without it, a file is only known to be where a look has met one
	 */
	private notSent(onDisk?: ReadonlySet<string>): Pick<FlushReport, 'waiting' | 'refused'> {
		const refused = new Map<string, string>();
		const waiting = new Map<string, string>();
		for (const fileId of this.notes.unsentNotes()) {
			const path = this.tree.byFile(fileId)?.path;
			if (path) waiting.set(path, "The server hasn't confirmed its last change yet.");
		}
		for (const [path, reason] of this.mobile.waiting) waiting.set(path, new WaitingForWifi(reason).message);
		for (const [path, why] of this.progressOf.failed) (FOR_GOOD.has(this.refusals.get(path) ?? '') ? refused : waiting).set(path, why);
		for (const { path, kind, why } of this.leaving.list()) (kind === 'refused' || kind === 'forbidden' ? refused : waiting).set(path, why);
		const isThere = (path: string) => onDisk?.has(path) || !!this.tree.get(path) || waiting.has(path) || refused.has(path);
		const moves = this.movesOwed().filter(({ move, rec }) => !this.owed.withFolder(move, rec.path));
		const why = new Map(moves.map(({ move, rec }) => [move, whyStillThere(move, rec.path, { isFree: !isThere(move.from) })]));
		for (const { move, rec } of moves) (move.waits ? waiting : refused).set(rec.path, why.get(move)!);
		for (const path of refused.keys()) waiting.delete(path);
		const list = (of: Map<string, string>) => [...of].map(([path, why]) => ({ path, why })).sort((a, b) => a.path.localeCompare(b.path));
		return { waiting: list(waiting), refused: list(refused) };
	}

	/** What is held on this device and why (`HeldKind`): waiting for quiet, refused, or in a folder someone else holds. */
	heldHere(): HeldFileHere[] {
		return this.leaving.list();
	}

	/**
	 * @description Whether the server has exactly what the files at `paths` hold, by its own word for this question (at-server.ts), or
	 *   why not as far as the looks so far know: `flush` has them looked at and sent.
	 * @param sha256 - what to take a file's SHA-256 with; made anew for each that is read, right before
	 * @param along - for whoever asks about many files, often, or for several at a time
	 */
	async atServer(paths: readonly string[], sha256: (path: string) => ByteHash, along?: AskedAlong): Promise<Map<string, AtServer>> {
		if (!(await this.loaded())) return new Map(paths.map((path) => [path, { state: 'unknown', reason: 'sync-off' }]));
		const forbidden = new Set(this.leaving.list().flatMap((f) => (f.kind === 'forbidden' ? [f.path] : [])));
		const way = (path: string): InTheWay => {
			const { stopped, whole } = this.lastPass;
			const offline = stopped === 'offline' || (!this.conn.connected && !whole);
			return {
				stopped: this.signedOut || this.conn.stopped ? 'off' : stopped === 'limited' ? 'limited' : offline ? 'offline' : null,
				keptOff: this.deviceModeOf(path) === 'skip',
				deletesPaused: this.progressOf.paused,
				readOnly: this.mayOnlyRead(path) || this.ctx.keptOwn.has(path) || forbidden.has(path),
				conflictLimit: !!this.progressOf.conflictCap?.paths.includes(path),
				failed: this.progressOf.failed.get(path)
			};
		};
		return atServer(this.ctx, this.api, paths, sha256, way, along);
	}

	/**
	 * @description Whether anybody else in the vault sees what is at some paths, or a new file there, by the server's word now
	 *   (others-see.ts): never who, nor how many. What isn't sure is `unknown` or missing.
	 * → KEY: "nobody" only where the folder and its files are certainly those the server means, before it's asked and after: here (`areInPlace`), and
	 *   there (`movedThere`). What waits in other folders, to be sent, deleted or answered, says nothing about it.
	 */
	async othersSee(asked: readonly AskedPath[]): Promise<Map<string, OthersSee>> {
		if (!(await this.loaded())) return new Map();
		const before = await this.asItIs(asked);
		const seen = await this.othersSeeNow(asked);
		await this.keepSure(seen, asked, before);
		return seen;
	}

	private othersSeeNow(asked: readonly AskedPath[]): Promise<Map<string, OthersSee>> {
		return othersSee(this.api, asked, (path) => willSync(this.ctx, path) && this.deviceModeOf(path) !== 'skip');
	}

	/** What is so before the server is asked: where each known file is, how many moves were told of, and which of the paths have their folder in its place. */
	private async asItIs(asked: readonly AskedPath[]) {
		const [places, moves] = [new Map(this.tree.all().map((rec) => [rec.fileId, rec.path])), this.movesTold];
		return { places, moves, inPlace: await this.areInPlace(asked) };
	}

	/**
	 * Takes back that nobody sees a file, where its folder wasn't certainly in its place before the server was asked, or isn't now, or where a file of it got
	 * another place in between, whoever moved it: that is over by now, and isn't seen any more.
	 */
	private async keepSure(seen: Map<string, OthersSee>, asked: readonly AskedPath[], before: Awaited<ReturnType<SyncEngine['asItIs']>>): Promise<void> {
		const closed = asked.filter(({ path }) => seen.get(path) === false);
		if (!closed.length) return;
		// (The log says where files are, the server's word where folders are. Asked for between two readings of the log with no move from one to the other, both are
		// of the same moment.)
		const first = await this.movedThere();
		const read = this.renamesRead;
		const again = first ? await this.othersSeeNow(closed) : null;
		const there = again && (await this.movedThere());
		const since = [...before.places].flatMap(([fileId, was]): Elsewhere[] => ((is) => (is !== undefined && foldPath(is) === foldPath(was) ? [] : [{ here: was, there: is ?? null }]))(this.tree.byFile(fileId)?.path));
		const now = there && this.renamesRead === read && this.movesTold === before.moves ? await this.areInPlace(closed, [...there, ...since]) : new Set();
		for (const { path } of closed) if (!before.inPlace.has(path) || !now.has(path) || again?.get(path) !== false) seen.set(path, 'unknown');
	}

	/**
	 * @description Whether an AI access of this person gets what is at some paths, or a new file there, or why not, by the server's word
	 *   now. What can't be told is missing, and so is everything from an older server.
	 */
	async agentsGet(asked: readonly AskedPath[]): Promise<Map<string, AgentsGet>> {
		return (await this.loaded()) ? agentsGet(this.api, asked, (path) => willSync(this.ctx, path) && this.deviceModeOf(path) !== 'skip') : new Map();
	}

	/** `othersSee` and `agentsGet` of the same paths, in one request. */
	async othersAndAgents(asked: readonly AskedPath[]): Promise<{ others: Map<string, OthersSee>; agents: Map<string, AgentsGet> }> {
		if (!(await this.loaded())) return { others: new Map(), agents: new Map() };
		const before = await this.asItIs(asked);
		const both = await othersAndAgents(this.api, asked, (path) => willSync(this.ctx, path) && this.deviceModeOf(path) !== 'skip');
		await this.keepSure(both.others, asked, before);
		return both;
	}

	/**
	 * @description Those of some paths whose folder the server has where it is here, with every folder above it: none of these was moved, by a move that
	 *   waits or by one that nothing told of yet (where-it-was.ts), and none is being moved into them.
	 * → NOTE: nothing is known before the first look at everything: what was moved while Obsidian was closed is found by that.
	 * @param elsewhere - files that aren't where they were or where the server has them: they count for the folders that they are in no more
	 */
	private async areInPlace(asked: readonly AskedPath[], elsewhere: readonly Elsewhere[] = []): Promise<Set<string>> {
		if (this.signedOut || !this.absentThen) return new Set();
		const folderOf = ({ path, folder }: AskedPath) => (folder ? path.replace(/\/$/, '') : path.slice(0, Math.max(0, path.lastIndexOf('/'))));
		const standIns = (await this.placeholderMoves()).map(({ fileId, from }) => ({ from, to: this.tree.byFile(fileId)?.path ?? from }));
		const moves = [...this.owedNow, ...(await this.folderMoves()), ...standIns];
		// (Those that wait for their turn last: one that came meanwhile is among them.)
		const ends = [...[...moves, ...this.moving].flatMap(({ from, to }) => [from, to]), ...this.movesTo.keys(), ...this.movesFrom.keys()].map((path) => path.replace(/\/$/, ''));
		const isMoving = (folder: string) =>
			ends.some((end) => within(end, folder) || within(folder, end)) || elsewhere.some(({ here, there }) => within(here, folder) && !(there !== null && within(there, folder)));

		const isMissing = ({ fileId }: TreeRecord) => this.toldGone.has(fileId) || this.heldDeletes.has(fileId) || this.absentThen!.has(fileId);
		const files = this.keptRecords().map((rec) => ({ path: rec.path, rec, missing: isMissing(rec) }));
		const isInPlace = await foldersInPlace(asked.map(folderOf), files, async ({ rec }): Promise<AtItsPlace> => {
			// (RECOVER: one that the disk says nothing of proves nothing, and isn't known to be gone.)
			const stat = await this.ports.fs.stat(rec.path).catch(() => undefined);
			if (!stat) return stat === null ? 'nothing' : 'other';
			return sameStat(stat, rec) || (await this.isOpenNote(rec)) ? 'same' : 'other';
		});
		return new Set(asked.flatMap((one) => (!isMoving(folderOf(one)) && isInPlace(folderOf(one)) ? [one.path] : [])));
	}

	/** Told by the log, also of files that aren't known here: a folder may have been moved with them. */
	private countRenames(entries: readonly LogEntry[]): void {
		this.renamesRead += entries.filter(({ action }) => action === 'rename').length;
	}

	/** Whether the note at a place is the one open in an editor: its record keeps the time from before it was opened. */
	private async isOpenNote({ fileId, path }: TreeRecord): Promise<boolean> {
		if (!this.ctx.held.has(fileId)) return false;
		// (RECOVER: one that can't be read isn't known to be it.)
		const [there, open] = await Promise.all([this.ports.fs.readText(path), this.notes.text(fileId)]).catch(() => [null, undefined]);
		return there === open;
	}

	/**
	 * @description Where the files are here that the server has somewhere else by now, moved by another device: read from its log for that alone, and nothing is
	 *   done with it. So it doesn't matter how long this device is busy before it reads the log itself.
	 * @returns null: it can't be said, or too much has happened since
	 */
	private async movedThere(): Promise<Elsewhere[] | null> {
		// (What was read, and couldn't be done here yet or never will be, is behind this device's place in the log.)
		const behind = () =>
			[...this.retryRemote, ...[...this.movedOut].map((fileId) => [fileId, null] as const)].flatMap(([fileId, path]): Elsewhere[] => {
				const here = this.tree.byFile(fileId)?.path;
				return here === undefined ? [] : [{ here, there: path?.startsWith('hidden:') ? null : path }];
			});
		const left = behind();
		try {
			for (let pages = 0; pages < LOG_PAGES_FOR_MOVES; pages++) {
				// (Read on from where the last question got to, unless the device itself is past that by now.)
				if (this.readAhead.to < this.position) this.readAhead = { to: this.position, places: new Map() };
				const { places } = this.readAhead;
				const page = await this.api.changes(this.readAhead.to);
				this.countRenames(page.entries);
				for (const entry of page.entries) if (entry.action !== 'hidden') places.set(entry.file.fileId, entry.file.path);
				if (places === this.readAhead.places) this.readAhead.to = Math.max(this.readAhead.to, page.next);
				if (page.more) continue;
				const moved = [...places].flatMap(([fileId, path]): Elsewhere[] => {
					const here = this.tree.byFile(fileId)?.path;
					return here !== undefined && foldPath(here) !== foldPath(path) ? [{ here, there: path }] : [];
				});
				return [...left, ...behind(), ...moved];
			}
		} catch (e) {
			// RECOVER: out of reach, so nobody can say it.
			if (!(e instanceof SyncError)) throw e;
		}
		return null;
	}

	/**
	 * @description What on this device isn't on the server, without asking it or sending anything: the disk against what was
	 *   last synced, with why for what sync has looked at already. For a status; `flush` is what makes sure.
	 */
	async unsent(): Promise<UnsentReport> {
		await this.loaded();
		const entries = await this.listDisk();
		this.ctx.gitRepos = this.ports.fs.gitRepos();
		const onDisk = new Set(entries.map((e) => e.path));
		const { waiting, refused } = this.notSent(onDisk);
		const known = new Set([...waiting, ...refused].map((f) => f.path));
		for (const e of entries) {
			if (known.has(e.path) || !syncs(classify(this.ctx, e.path))) continue;
			const rec = this.tree.get(e.path);
			if (unchanged(rec, e) || (rec && (await this.stillAsSynced(rec)))) continue;
			waiting.push({ path: e.path, why: rec ? 'Changed here; not sent yet.' : 'New here; not sent yet.' });
		}
		const missing = this.keptRecords().filter((r) => !onDisk.has(r.path) && !this.owed.has(r.fileId) && !this.isWanted(r)).map((r) => r.path);
		waiting.sort((a, b) => a.path.localeCompare(b.path));
		return { waiting, refused, moves: this.owed.asked(), missing: missing.sort((a, b) => a.localeCompare(b)) };
	}

	/**
	 * @description The synced files this device leaves alone (in a Git repository, or `Ports.ignored`) that aren't as last synced:
	 *   what was changed in them stays here. Asks the server nothing.
	 */
	async changedLeftAlone(): Promise<string[]> {
		await this.loaded();
		await this.ports.fs.list();
		this.ctx.gitRepos = this.ports.fs.gitRepos();
		const changed: string[] = [];
		for (const rec of this.tree.all()) {
			if (this.leftAlone(rec.path) && !(await this.isGone(rec.path)) && !(await this.stillAsSynced(rec))) changed.push(rec.path);
		}
		return changed.sort((a, b) => a.localeCompare(b));
	}

	/** Whether a file whose time doesn't prove it (`unchanged`) still holds what was last synced. Not known of one that can't be read. */
	private async stillAsSynced(rec: TreeRecord): Promise<boolean> {
		try {
			const stat = await this.ports.fs.stat(rec.path);
			if (stat && unchanged(rec, stat)) return true;
			return rec.placeholder ? await this.placeholderIntact(rec) : await this.diskProves(rec);
		} catch {
			// RECOVER: told as changed, among the others.
			return false;
		}
	}

	/**
	 * Whether this device leaves a path alone: ignored (`Ports.ignored`), or in a Git repository, which its own remote keeps.
	 * Such a file is on the disk or not as whoever works there likes, and says nothing about the one in the vault.
	 * → GOTCHA: a vault that is a repository itself (`.git` at its root, the repository '') syncs all the same.
	 */
	private leftAlone(path: string): boolean {
		return !!this.ports.ignored?.(path) || this.ctx.gitRepos.some((repo) => repo !== '' && within(path, repo));
	}

	/**
	 * @description Whether a path is in a Git repository on this device, by the disk as it is now (`inRepo`).
	 * @param fresh - false: a folder asked about within the last second isn't asked about again. For a file this device doesn't
	 *   have, of which a page of the log can bring very many; never for one that may be deleted, moved or written over
	 * @throws when the disk won't say: whatever was to be done waits, as for any file that fails
	 */
	private inRepository(path: string, fresh = true): Promise<boolean> {
		const now = this.clock().now();
		if (Math.abs(now - this.plainFolders.at) >= PLAIN_FOLDERS_MS) this.plainFolders = { at: now, seen: new Set() };
		return inRepo(this.ctx, path, fresh ? undefined : this.plainFolders.seen);
	}

	/** Folders just seen to be in no repository, and since when. */
	private plainFolders = { at: 0, seen: new Set<string>() };

	/**
	 * Whether a file of this person's is Git's to keep here (`inRepository`): what became of it in the vault takes nothing out of the
	 * repository's folder, and changes nothing in it.
	 * → NOTE: not on an agent's machine. What its workspace may not see any more goes from there, wherever it lies.
	 */
	private async staysWithGit(path: string): Promise<boolean> {
		return !this.api.forAgent && (await this.inRepository(path));
	}

	/** By path: the files Git keeps here that this device has no record of any more (`LEFT_WITH_GIT`). */
	private readonly leftWithGit = new Map<string, LeftWithGit>();

	/**
	 * Forgets a synced file that stays in a repository's folder though the vault has it there no more, or not for this person.
	 * → KEY: written down, so that it never goes up as a new file, which others who lost it would then get again: not while Git has the
	 *   folder, and not once it doesn't (`settleLeftWithGit`).
	 */
	private async leaveWithGit({ path, fileId, kind, hash, size, mtime, seen, placeholder }: TreeRecord, why: LeftWithGit['why']): Promise<void> {
		await this.listWithGit(path, { fileId, kind, hash, size, mtime, seen, why, standIn: !!placeholder, repo: this.repoOver(path) });
		const rec = this.tree.byFile(fileId);
		if (rec) await this.forget(rec);
	}

	/** The Git repository a path is in, as last seen: the outermost one. */
	private repoOver(path: string): string {
		return this.ctx.gitRepos.filter((repo) => repo !== '' && within(path, repo)).sort((a, b) => a.length - b.length)[0] ?? '';
	}

	/** Others deleted a file that stayed with Git, after they had moved it out of its folder. */
	private async deletedSince(fileId: string): Promise<void> {
		for (const [path, left] of [...this.leftWithGit]) if (left.fileId === fileId && left.why === 'moved') await this.listWithGit(path, { ...left, why: 'deleted' });
	}

	/**
	 * A file that stayed with Git, after others had moved it out of its folder or deleted it, is closed to this person: as one that is
	 * closed there, it goes if it's as it was last synced, and stays, never to be sent, when they changed it.
	 */
	private async closedSince(fileId: string): Promise<void> {
		for (const [path, left] of [...this.leftWithGit]) {
			if (left.fileId !== fileId || left.why === 'closed') continue;
			// It went up as a new file of theirs by now, and is one.
			if (this.tree.get(path)) {
				await this.notLeftWithGit(path);
				continue;
			}
			const closed = (await this.asTheirs(path, { ...left, why: 'closed', goes: undefined }, true))!;
			// Written down first: cut short, it isn't sent either.
			await this.listWithGit(path, closed);
			if (!closed.theirs || runsOxidian(this.ctx, path) || !(await this.asLeft(path, left, closed.theirs.hash))) continue;
			await this.ports.fs.remove(path, false);
			await this.notLeftWithGit(path);
		}
	}

	/** Whether what is at a path is what was last synced of it. @param hash - its content's, as it is now */
	private async asLeft(path: string, { kind, hash: was }: LeftWithGit, hash: string): Promise<boolean> {
		return (kind === 'note' ? await textHash(await this.ports.fs.readText(path)) : hash) === was;
	}

	/**
	 * One closed to this person, with what they made of it as it is on the disk now (`LeftWithGit.theirs`), or seen to be gone.
	 * → KEY: with a repository there it's never gone, and whatever is there is it. Its files come and go with its branches, and change
	 *   unseen while they are away.
	 * @param withGit - its folder is a repository, or it isn't known to be none
	 * @returns null when that was gone, and what is there now is something else: a file of their own. Never `withGit`
	 */
	private async asTheirs(path: string, left: LeftWithGit, withGit: boolean): Promise<LeftWithGit | null> {
		const stat = await this.ports.fs.stat(path);
		if (!stat) return withGit || left.gone ? left : { ...left, gone: true };
		if (!left.gone && left.theirs?.mtime === stat.mtime && left.theirs.size === stat.size) return left;
		const { hash } = await this.ctx.transfers.hashFile(path);
		// (Back as it was, it's the same one.)
		if (!withGit && left.gone && hash !== left.theirs?.hash && !(await this.asLeft(path, left, hash))) return null;
		return { ...left, gone: undefined, theirs: { hash, size: stat.size, mtime: stat.mtime } };
	}

	/**
	 * This person moved a file that stayed with Git. With its repository, or inside that folder, it's as before. Taken out of it, it's a
	 * new file of theirs, wherever the vault's own is; but not one that is closed to them.
	 * @param repo - the repository's new folder, when that was moved with everything in it
	 */
	private async leftMoved(from: string, to: string, repo?: string): Promise<void> {
		const left = this.leftWithGit.get(from);
		if (!left) return;
		const was = left.repo || this.repoOver(from);
		let now = repo ?? (was !== '' && within(to, was) ? was : null);
		// (While the disk won't say, it isn't taken for a new file.)
		if (now === null && was !== '' && (await this.movedAlong(was, to).catch(() => true))) now = this.repoOver(to) || was;
		await this.leftNowAt(from, to, now === null ? { ...left, goes: left.why !== 'closed' && !left.standIn } : { ...left, repo: now });
	}

	/** (Written down at its new place first: cut short, it's on the list twice, and never on none.) */
	private async leftNowAt(from: string, to: string, left: LeftWithGit): Promise<void> {
		await this.listWithGit(to, left);
		await this.notLeftWithGit(from);
	}

	/** Whether a path a file was moved to is in the repository it was in, that folder renamed and this told of file by file. */
	private async movedAlong(repo: string, to: string): Promise<boolean> {
		return !(await this.ports.fs.isRepo(repo)) && (await this.inRepository(to));
	}

	/**
	 * A file closed to this person that was moved where nothing told of it (another program, or Obsidian not running): the one at `path`,
	 * when it is what they had made of that. It's listed there from now on.
	 */
	private async leftMovedUnseen(path: string): Promise<LeftWithGit | undefined> {
		if (!this.leftWithGit.size || this.tree.get(path)) return undefined;
		const closed = [...this.leftWithGit].filter(([, left]) => left.why === 'closed' && left.theirs?.size);
		const stat = closed.length ? await this.ports.fs.stat(path) : null;
		if (!stat) return undefined;
		let hash: string | undefined;
		for (const [was, left] of closed) {
			if (left.theirs!.size !== stat.size || (await this.ports.fs.stat(was))) continue;
			hash ??= (await this.ctx.transfers.hashFile(path)).hash;
			if (hash !== left.theirs!.hash) continue;
			const found = { ...left, gone: undefined };
			await this.leftNowAt(was, path, found);
			return found;
		}
		return undefined;
	}

	private async listWithGit(path: string, left: LeftWithGit): Promise<void> {
		this.leftWithGit.set(path, left);
		await this.ports.store.set(LEFT_WITH_GIT + path, left);
	}

	private async notLeftWithGit(path: string): Promise<void> {
		if (this.leftWithGit.delete(path)) await this.ports.store.delete(LEFT_WITH_GIT + path);
	}

	/**
	 * Another file of the vault comes to where one is that stayed with Git, in a folder that is no repository any more: at a start the log
	 * is read before anything has looked at the disk. What isn't a new file of this person's goes first, or a copy of it would be made
	 * beside the one that comes, and sent. Theirs is kept as any other: beside it.
	 * @throws when the disk refuses: the file that comes is then tried again
	 */
	private async makeRoomFor({ path, fileId }: FileMeta): Promise<void> {
		const left = this.leftWithGit.get(path);
		if (!left || left.fileId === fileId || this.tree.get(path) || runsOxidian(this.ctx, path) || (await this.inRepository(path))) return;
		const stat = await this.ports.fs.stat(path);
		if (left.why === 'closed' && !(await this.asTheirs(path, left, false))) return this.notLeftWithGit(path);
		const now = stat && (await this.ctx.transfers.hashFile(path)).hash;
		const same = !!stat && (await this.asLeft(path, left, now!));
		if (stat && left.why !== 'closed' && (left.goes || !same)) return;
		if (same) await this.ports.fs.remove(path, true);
		else if (stat) await putAside(this.ctx, path, now!, stat, { closed: true });
		await this.notLeftWithGit(path);
	}

	/** Every file that stayed with Git (`settleLeft`). After a look at the disk, before anything it found goes up. */
	private async settleLeftWithGit(entries: readonly Entry[]): Promise<void> {
		if (!this.leftWithGit.size) return;
		const plain = new Set<string>();
		for (const path of [...this.leftWithGit.keys()]) await this.settleLeft(path, plain);
		// One of them may be what was found at another place.
		const sizes = new Set([...this.leftWithGit.values()].flatMap((left) => (left.theirs?.size ? [left.theirs.size] : [])));
		for (const { path, size } of entries) if (sizes.has(size) && !this.tree.get(path) && !this.leftWithGit.has(path)) await this.settleLeft(path, plain);
	}

	/**
	 * @description A file that stayed with Git, in a folder that may be no repository any more. One changed since is kept aside when
	 *   it was closed to this person, as when access to a file is lost elsewhere, and is a new file otherwise. One still as it was
	 *   last synced goes, to the trash. But not one that others deleted: this may be the last copy, and whoever makes an ordinary
	 *   folder of a repository doesn't mean to empty it. It stays as it is, and isn't sent, until it's changed.
	 * @param plain - folders found to be no repository just now (`inRepo`)
	 * @returns whether what is there now is a file like any other
	 */
	private async settleLeft(path: string, plain?: Set<string>): Promise<boolean> {
		try {
			let left = this.leftWithGit.get(path) ?? (await this.leftMovedUnseen(path));
			if (!left) return true;
			const held = !!this.tree.get(path);
			// (What Oxidian runs from is neither taken away nor sent.)
			if (!held && runsOxidian(this.ctx, path)) return false;
			const withGit = await inRepo(this.ctx, path, plain);
			if (left.why === 'closed' && !held) {
				const now = await this.asTheirs(path, left, withGit);
				if (!now) {
					await this.notLeftWithGit(path);
					return true;
				}
				if (now !== left) await this.listWithGit(path, now);
				left = now;
			}
			if (withGit) return false;
			const stat = held ? null : await this.ports.fs.stat(path);
			if (stat && left.goes) return true;
			// Nothing told where it went: it may be found elsewhere yet.
			if (!stat && !held && left.why === 'closed' && left.theirs?.size) return false;
			const stays = left.why === 'deleted' && !left.standIn;
			if (stat && stays && unchanged({ path, version: 0, ...left }, stat)) return false;
			const now = stat && (await this.ctx.transfers.hashFile(path)).hash;
			const same = !!stat && (await this.asLeft(path, left, now!));
			if (same && stays) {
				await this.listWithGit(path, { ...left, ...stat, seen: this.clock().now() });
				return false;
			}
			if (stat && !same && left.why !== 'closed') {
				await this.listWithGit(path, { ...left, goes: true });
				return true;
			}
			if (same) await this.ports.fs.remove(path, true);
			else if (stat) await putAside(this.ctx, path, now!, stat, { closed: true });
			await this.notLeftWithGit(path);
			this.clearFailure(path);
			return true;
		} catch (e) {
			// REPORT: it stays listed, so it isn't sent. The next pass tries again.
			this.fileFailed(path, e);
			return false;
		}
	}

	/**
	 * The records the disk is compared with. Not of files left alone, or that don't sync here: a folder that becomes a Git repository, or
	 * is excluded, deletes none of them. On an agent's machine nor of files missing since they were left alone (`forgetLeftAlone`), or gone from the vault with a copy still to be
	 * kept aside (`copiesLeft`).
	 */
	private keptRecords(): TreeRecord[] {
		const kept = this.tree.all().filter((r) => !this.leftAlone(r.path) && syncs(classify(this.ctx, r.path)) && !this.keptThere.has(r.fileId));
		return this.ctx.counted ? kept.filter((r) => !this.leftAloneIds.has(r.fileId) && !this.copiesLeft.has(r.fileId)) : kept;
	}

	/** The vault's exact folders and the claims on its folders, as last heard (`folders-changed` when they change). */
	folderState(): FoldersState {
		return this.foldersNow;
	}

	/**
	 * @description Asks the server which folders are exact and who holds which. Never throws: out of reach, what was last
	 *   heard stands, and is asked again after the next welcome. A server from before agents has none.
	 */
	private async readFolders(): Promise<void> {
		if (!this.started || this.signedOut) return;
		this.foldersAt = this.clock().now();
		let state: FoldersState;
		try {
			state = await new AgentApi(this.api).folders();
		} catch (e) {
			const older = e instanceof SyncError && (e.code === 'not-found' || e.status === 404);
			if (!older) {
				// RECOVER offline and at the server's limits; REPORT anything else.
				// Without a socket: again in a minute, not in ten.
				this.foldersAt += 60_000 - FOLDERS_EVERY_MS;
				if (!transient(e)) this.events.emit('error', { message: `Couldn't ask which folders are kept exact: ${e instanceof Error ? e.message : String(e)}` });
				return;
			}
			state = { exact: [], claims: [] };
		}
		const was = this.foldersNow;
		this.foldersNow = state;
		this.foldersKnown = true;
		if (JSON.stringify(was.exact) !== JSON.stringify(state.exact)) await this.ports.store.set(EXACT_FOLDERS, state.exact);
		// People are never held back by a claim: they only see it.
		if (this.api.forAgent) this.leaving.setClaims(state.claims);
		if (JSON.stringify(was) !== JSON.stringify(state)) this.events.emit('folders-changed', state);
		const free = this.leaving.unclaimed();
		const mayMove = this.movesOwed().some(({ move, rec }) => move.code === 'claimed' && !this.claimInTheWay(move, rec));
		if (free.length || mayMove)
			this.enqueue(async () => {
				await this.sendOwed();
				await this.lookBurst(free);
			});
	}

	/**
	 * Looks at files told to wait again, a moment on: a file goes up once it's quiet without waiting for the next pass. The
	 * wait is what an agent's program asks files to be quiet for.
	 */
	private lookAtHeldSoon(): void {
		if (this.heldTimer || !this.started) return;
		this.heldTimer = this.clock().after(LIMITS.agentQuietMs, () => {
			this.heldTimer = null;
			if (this.started) this.queueLookAtHeld();
		});
	}

	/** Queues a look at the files told to wait, unless one is queued already that hasn't begun: it asks what waits when it does. */
	private queueLookAtHeld(): void {
		if (this.heldQueued) return;
		this.heldQueued = true;
		this.enqueue(() => {
			this.heldQueued = false;
			return this.lookAtHeld();
		}, true);
	}

	private async lookAtHeld(): Promise<void> {
		if (!(await this.loaded()) || this.signedOut) return;
		await this.lookBurst(this.leaving.waiting(), true);
	}

	/**
	 * Waits until nothing is queued, pulled or waiting to be sent.
	 * → KEY: where others write all the time, one read of the log follows the other without end. Once there is nothing else, only a few more are waited for.
	 * @param how - `reads` false: none of them is. What was to be sent is sent then, and the server's news up to a moment ago is here.
	 *   `until`: no longer than that for what is queued, as files that change all the time have more queued without end
	 */
	async idle({ reads = true, until }: { reads?: boolean; until?: number } = {}): Promise<void> {
		let enough: number | null = null;
		for (let i = 0; i < 50; i++) {
			this.flushBurst();
			await this.hereQuiet();
			await this.queueUntil(until);
			await this.notes.idle();
			await this.queueUntil(until);
			if (this.onlyReadsLeft()) {
				enough ??= this.readsEnded + (reads ? READS_AWAITED : 0);
				if ((!this.queued && !this.pulling) || this.readsEnded >= enough) return;
			}
			if (until !== undefined && this.clock().now() >= until) return;
			this.drainAgain();
		}
	}

	/** Waits for what is queued now, but not past `until`. */
	private async queueUntil(until?: number): Promise<void> {
		if (until === undefined) return this.queue;
		let cancel = () => {};
		await Promise.race([this.queue, new Promise<void>((resolve) => void (cancel = this.clock().after(Math.max(0, until - this.clock().now()), resolve)))]);
		cancel();
	}

	/** Whether nothing is to be done here but to read the log, and to say what flushes answer. */
	private onlyReadsLeft(): boolean {
		// (Notes that can't be sent just now aren't tried again and again: see `NoteDocs.stalled`.)
		return this.queued <= this.readsQueued + this.reportsQueued && !this.burst.size && !this.goneTimer && !this.byHere.waits && (!this.notes.pending() || this.notes.stalled) && !this.again.size;
	}

	// ── From the plugin ──

	fileChanged(path: string): void {
		path = this.spelledHere(path);
		this.trace('local', { op: 'changed', path });
		const rec = this.knownAt(path);
		const waits = !!rec && this.toldGone.has(rec.fileId);
		if (rec) {
			this.judged.delete(rec.fileId);
			this.goneLately.delete(rec.fileId);
			this.locked.delete(rec.fileId);
			this.byAnother.cameBack(rec.fileId);
			this.ctx.mayBe.writes(rec);
			// (What is typed in a note that is open live goes its own way, and `mayTakeIn` asks about anything else.)
			if (this.started && !this.ctx.held.has(rec.fileId)) this.madeHere.wrote(path, this.ports.madeBy?.(path) === 'here');
			// (Missing at the next look, it went since.)
			this.absentThen?.delete(rec.fileId);
		}
		// (Also one that is there again, made anew just after it was deleted.)
		if (!this.ctx.counted && (!rec || waits)) this.madeLately.set(path, this.clock().now());
		this.tellGone(path);
		// → KEY: how long a file is gone counts from here on, should it be gone again when it's looked at. A program that saves it again and again may
		//   have taken it away once more by then, with nothing told of that.
		if (rec && this.askWaits && this.heldDeletes.has(rec.fileId)) this.byAnother.wasThere(rec.fileId);
		// → KEY: deleted a moment ago and made anew, it's looked at with the count of what is missing. Looked at now it would be an edit of
		//   what was there, and say that the vault wasn't emptied.
		if (waits && this.goneTimer) {
			const file = this.toldGone.get(rec.fileId)!;
			this.toldGone.set(rec.fileId, { ...file, since: this.clock().now() });
			this.waveOf(file).wasThere(rec.fileId);
			return;
		}
		if (waits) {
			this.namesUnseen.add(path);
			this.waitsNoMore(rec.fileId);
		}
		this.vaultEvent(path);
	}

	/**
	 * A file Obsidian just made (its create event), `size` bytes long then. A new note made empty is marked so: its
	 * first upload says so, and the server keeps it from others while it's typed, whatever it holds by the time this
	 * device reads it (see `MadeEmpty`). Otherwise as `fileChanged`.
	 * → NOTE: only while started: Obsidian reports every file as created while it opens the vault, before sync starts.
	 */
	fileCreated(path: string, size: number): void {
		path = this.spelledHere(path);
		const gone = this.told.get(path) ?? this.placeholdersGone.get(path);
		// (As long as he is asked about it, it's an edit: nothing that the question names goes before the answer.)
		if (gone && this.longGone(gone) && !this.heldDeletes.has(gone.fileId ?? '')) this.nameTaken(path, gone);
		if (this.started) this.wasMade(path);
		if (this.started) this.madeHere.made(path, this.ports.madeBy?.(path) === 'here');
		if (this.started) this.ctx.mayBe.isNew(path);
		// (Not one that another program made: nobody is about to type in it, and it may be about to put back a file that others couldn't see.)
		if (this.started && size === 0 && this.ports.madeBy?.(path) !== 'another' && (!this.tree.get(path) || this.movedAway(path)) && classify(this.ctx, path) === 'note') {
			this.ctx.madeEmpty.add(path);
			this.ctx.asPut.forget(path);
		}
		this.fileChanged(path);
	}

	/** @param was - its size and time as the vault last had it, with what was written into it since: out of the trash again, it's known by them */
	fileDeleted(path: string, was?: Pick<Stat, 'size' | 'mtime'>): void {
		path = this.spelledHere(path);
		this.trace('local', { op: 'deleted', path });
		const rec = this.knownAt(path);
		const by = this.ports.deletedBy?.(path) ?? null;
		// (What he is asked about needs no more, and there may be thousands of these.)
		if (!rec || !this.heldDeletes.has(rec.fileId)) this.told.set(path, { fileId: rec?.fileId, at: this.clock().now(), by, was: was && { size: was.size, mtime: was.mtime } });
		this.justMade.delete(path);
		if (rec) this.leavesName(path);
		if (rec) this.ctx.mayBe.leaves(rec);
		// → NOTE: only while started, here and for renames: once stopped, the store may be closed.
		if (this.started) this.ctx.madeEmpty.forget(path);
		this.madeHere.made(path, false);
		this.tellGone(path);
		// (Never synced: there is nothing to delete.)
		if (this.ctx.counted || !this.started || !rec) return this.vaultEvent(path);
		this.ctx.mayBe.changed();
		this.pollSooner();
		if (this.askWaits && this.heldDeletes.has(rec.fileId) && by === 'another') this.byAnother.went(rec.fileId);
		if (!this.heldDeletes.has(rec.fileId) && !this.takingBack.has(rec.fileId)) this.gather(rec);
	}

	/**
	 * Files that Obsidian told were deleted, whose own look is still to come: a pass that is under way finds them missing first. What is
	 * told of is no folder that was emptied unseen (`foundNow`). Each with the file that was there by then, when it's a known one.
	 */
	private readonly told = new Map<string, ToldGone>();

	/**
	 * Whether a delete was told of so long ago that what is made at that name now is no save of the same file (`SAVED_ANEW_MS`). (What another
	 * program deletes and makes anew is the same file however long that takes: one that writes a whole folder anew takes its time.)
	 */
	private longGone({ at, by }: ToldGone): boolean {
		return by !== 'another' && this.clock().now() - at >= SAVED_ANEW_MS;
	}

	/** The new files that were made in this app, and the known ones that were written here: not by another program, where `Ports.madeBy` knows that. */
	private readonly madeHere: MadeHere;

	/** Names that known files went missing from lately, and when: what is there next may be another file that this device knows (`tookNames`). */
	private readonly namesLeft = new Map<string, number>();

	private leavesName(path: string): void {
		for (const [other, at] of this.namesLeft) {
			if (this.isRecent(at)) break;
			this.namesLeft.delete(other);
		}
		this.namesLeft.delete(path);
		this.namesLeft.set(path, this.clock().now());
	}

	/** Names of missing files that another known one (id) has now, which may still come back to its own: until its wave is over. */
	private readonly nameWaits = new Map<string, string>();
	/** Names of missing files at which something is again, whose look is still to come. */
	private readonly namesUnseen = new Set<string>();

	/** Whether a known file went missing from a name, and may be missing still. */
	private isLeft(path: string): boolean {
		if (this.isRecent(this.namesLeft.get(path)) || this.nameWaits.has(path) || this.tree.leftAt(path).length > 0) return true;
		const rec = this.knownAt(path);
		return !!rec && (this.isTold(rec) || this.heldDeletes.has(rec.fileId));
	}

	/**
	 * @description Another program gave a file that this device knows the name of one that went missing: it's itself there too, with its history and its
	 *   setting. Its move is told, by its id, and the missing one goes first, as where Obsidian tells of the move (`freeNames`).
	 * → KEY: only once the wave is over that its delete is in. A program that saves by replacing the file may keep the one before under another name,
	 *   each time the same: until it has written the new one, that looks just like this.
	 * → KEY: before what is there is read in as an edit of the missing one, or sent as a new file. What can't be told now is written down.
	 * → KEY: only a file that is gone from its own place, and is there as it was last synced. Anything else at the name of a missing one is that one,
	 *   saved by a program that replaces the file.
	 * @returns the names that such files have now: there is nothing else to look at, or not yet
	 */
	private async tookNames(paths: readonly string[]): Promise<ReadonlySet<string>> {
		const moved = new Map<string, string>();
		if (this.api.forAgent) return new Set();
		for (const path of paths) this.namesUnseen.delete(path);
		// (With where each was before, and where the known one is that was there: another one may have its name in turn.)
		const nowAt = new Map([...this.nameWaits].map(([path, fileId]) => [fileId, path]));
		const all = new Set(paths);
		const seen = new Map<string, TreeRecord | undefined>();
		const came: [path: string, rec: TreeRecord][] = [];
		const left = new Set<string>();
		for (const path of all) {
			const elsewhere = left.has(path) || this.isLeft(path) ? undefined : await this.hasLeft(path, seen);
			if (elsewhere !== undefined) all.add(elsewhere);
			const rec = left.has(path) || this.isLeft(path) || elsewhere !== undefined ? await this.cameTo(path, seen) : undefined;
			const next = nowAt.get(this.knownAt(path)?.fileId ?? '');
			if (next !== undefined) all.add(next);
			if (!rec) {
				this.waitsNotAt(path);
				continue;
			}
			came.push([path, rec]);
			all.add(this.placeOf(rec));
			left.add(this.placeOf(rec));
		}
		if (!came.length) return new Set();
		for (const [path, rec] of came) {
			// (Obsidian told of the new name first.)
			if (!this.isTold(rec) && !this.heldDeletes.has(rec.fileId) && (await this.isGone(this.placeOf(rec)))) this.gather(rec);
			moved.set(this.placeOf(rec), path);
		}
		// (Those that belong together are told together.)
		if (came.some(([, rec]) => this.mayComeBack(rec))) {
			for (const [path, rec] of came) this.nameWaits.set(path, rec.fileId);
			await this.keepTold();
			return new Set(moved.values());
		}
		for (const path of moved.values()) {
			this.waitsNotAt(path);
			// (Not one whose file was only put over: that isn't missing.)
			if (this.namesLeft.has(path)) this.leavesName(path);
		}
		try {
			await this.sendUnseenMoves(await this.listDisk(), null, [], moved);
		} catch (e) {
			// RECOVER: written down by then, it goes with the next pass that has a connection.
			if (!transient(e)) throw e;
			this.stoppedBy(e instanceof SyncError ? e.code : 'network');
		}
		// (Not told of after all: each of the two names is looked at like any, and who is missing then is counted.)
		const itself = came.filter(([path, rec]) => this.knownAt(path)?.fileId === rec.fileId);
		if (itself.length < came.length) this.enqueue(() => this.judgeGone());
		return new Set(itself.map(([path]) => path));
	}

	/**
	 * The missing one's name that the known file of `path` has by now, while another known one has this one: where a program gives one file after the other the
	 * name before its own, Obsidian finds this one only changed.
	 */
	private async hasLeft(path: string, seen: Map<string, TreeRecord | undefined>): Promise<string | undefined> {
		const own = this.knownAt(path);
		if (!own || !(this.toldGone.size || this.nameWaits.size) || !(await this.cameTo(path, seen))) return undefined;
		for (const at of new Set([...this.namesLeft.keys(), ...[...this.toldGone.values()].map((file) => file.at)])) {
			const stat = at === path ? null : await this.ports.fs.stat(at).catch(() => null);
			if (stat?.size === own.size && (await this.cameTo(at, seen))?.fileId === own.fileId) return at;
		}
		return undefined;
	}

	/** The file that waited under this name does no more. What came for it from elsewhere meanwhile is written now, where it is by then. */
	private waitsNotAt(path: string): void {
		const fileId = this.nameWaits.get(path);
		this.nameWaits.delete(path);
		if (fileId !== undefined && this.retryRemote.has(fileId)) this.queuePass();
	}

	/**
	 * Whether another program took a file away only just now: it may be back in a moment, or was moved. Nothing from elsewhere is written to its place
	 * until that is sure.
	 * → KEY: also where it isn't found under another name. A program that saves by replacing the file would write over what came in between, and that had
	 *   been sent already as what was here.
	 */
	private isAway(fileId: string): boolean {
		return this.isUnderOther(fileId) || (this.toldGone.get(fileId)?.by === 'another' && this.mayComeBack({ fileId }));
	}

	/** Whether a missing file is under another name, and waits there: it may be back at its own in a moment, or was moved. */
	private isUnderOther(fileId: string): boolean {
		return this.nameWaits.size > 0 && [...this.nameWaits.values()].includes(fileId);
	}

	/** Whether none of those that have a missing one's name may come back any more: what they are is told now, or seen by a look. */
	private get namesAreSure(): boolean {
		return ![...this.nameWaits.values()].some((fileId) => ((rec) => rec && this.mayComeBack(rec))(this.recordOf(fileId)));
	}

	/**
	 * Before others take them for moved, or for edits: finds more of those that have a missing one's name and wait (`nameWaits`).
	 * @param entries - where they may be: all that is on the disk, or some of it
	 */
	private async findNameWaits(entries: readonly Pick<Entry, 'path' | 'size'>[]): Promise<void> {
		const missing = [...this.toldGone.keys(), ...(this.askWaits ? this.heldDeletes : [])].flatMap((fileId) => this.recordOf(fileId) ?? []);
		if (!missing.some((rec) => this.mayComeBack(rec))) return;
		// (Also those whose own place a third one has by now.)
		const left = [...this.namesLeft.keys()].flatMap((path) => this.knownAt(path) ?? []);
		const sizes = new Set([...missing, ...left].map((rec) => rec.size));
		const seen = new Map<string, TreeRecord | undefined>();
		const came: [path: string, fileId: string][] = [];
		for (const { path, size } of entries) {
			const rec = sizes.has(size) && !this.nameWaits.has(path) && this.isLeft(path) ? await this.cameTo(path, seen) : undefined;
			if (rec) came.push([path, rec.fileId]);
		}
		if (!came.some(([, fileId]) => this.mayComeBack(this.recordOf(fileId)!)) && !this.nameWaits.size) return;
		for (const [path, fileId] of came) this.nameWaits.set(path, fileId);
		await this.keepTold();
	}

	/**
	 * Of files that a pass found under other names, those wait whose own names may still be written anew (`nameWaits`), and with them whichever has the
	 * name of one of these, or gave it its own.
	 * @returns whether there are any
	 */
	private async waitWithNames(moved: ReadonlyMap<TreeRecord, string>): Promise<boolean> {
		const all = [...moved].flatMap(([rec, to]) => (rec.placeholder || !this.mayBeMoved(rec) || !this.movesAsIs(rec, to) ? [] : [{ rec, from: this.placeOf(rec), to }]));
		const [byFrom, byTo] = [new Map(all.map((move) => [move.from, move])), new Map(all.map((move) => [move.to, move]))];
		// (Those too that got the name of one that waits already.)
		const left = new Set([...this.nameWaits.values()].flatMap((fileId) => ((rec) => (rec ? [this.placeOf(rec)] : []))(this.recordOf(fileId))));
		const waits = new Set(all.filter(({ rec, to }) => this.mayComeBack(rec) || left.has(to)));
		for (const { from, to } of waits) for (const other of [byFrom.get(to), byTo.get(from)]) if (other) waits.add(other);
		for (const { rec, to } of waits) this.nameWaits.set(to, rec.fileId);
		if (waits.size) await this.keepTold();
		return waits.size > 0;
	}

	/** Whether a missing file may be there again any moment: it's still waited for, and it went only just now. */
	private mayComeBack({ fileId }: Pick<TreeRecord, 'fileId'>): boolean {
		const file = this.toldGone.get(fileId);
		if (!file) return this.askWaits && this.heldDeletes.has(fileId);
		return this.waveOf(file).waitsFor(fileId) && this.clock().now() - file.since < ANOTHER_QUIET_MS;
	}

	/**
	 * The one known file that is gone from where it was and is at `path` now, as it was last synced.
	 * @param seen - the answers so far, by place: each file is read once, however long the row of those that went to each other's names
	 */
	private async cameTo(path: string, seen = new Map<string, TreeRecord | undefined>()): Promise<TreeRecord | undefined> {
		if (!seen.has(path)) {
			// (Names given in a circle say nothing: each is an edit then.)
			seen.set(path, undefined);
			seen.set(path, await this.whoCameTo(path, seen));
		}
		return seen.get(path);
	}

	/** One answer of `cameTo`: by what is there, and by whether the only file that held that has left its own place. */
	private async whoCameTo(path: string, seen: Map<string, TreeRecord | undefined>): Promise<TreeRecord | undefined> {
		// (RECOVER: what can't be read isn't known to be any. Its own look tells why.)
		const stat = await this.ports.fs.stat(path).catch(() => null);
		const own = this.knownAt(path);
		if (!stat?.size || (own && sameStat(stat, own))) return undefined;
		const isNote = classify(this.ctx, path) === 'note' && stat.size <= LIMITS.noteLiveMax;
		const hash = await (isNote ? this.ports.fs.readText(path).then(textHash) : this.ctx.transfers.hashFile(path).then((file) => file.hash)).catch(() => null);
		if (hash === null || hash === own?.hash) return undefined;
		const held = this.tree.holding(hash).flatMap(({ fileId }) => {
			const rec = this.tree.byFile(fileId);
			return rec && !rec.placeholder && this.mayBeMoved(rec) ? [rec] : [];
		});
		const isSame = (rec: TreeRecord) => sameStat(stat, rec);
		// (Of very many alike, only by the time too.)
		const like = held.length > ALIKE_MOST ? held.filter(isSame) : held;
		if (like.length > ALIKE_MOST) return undefined;
		const gone: TreeRecord[] = [];
		for (const rec of like) {
			const at = this.placeOf(rec);
			// (Or a third one has its name by now, and so on.)
			if ((await this.isGone(at)) || (await this.cameTo(at, seen))) gone.push(rec);
		}
		const sameTime = gone.filter(isSame);
		return gone.length === 1 ? gone[0] : sameTime.length === 1 ? sameTime[0] : undefined;
	}

	/**
	 * Whether a file that is somewhere else now was moved there as what it is. Not one that was made here just now: a program that replaces a file writes
	 * the new one beside it first, and that may have been synced by the time it gets the name.
	 */
	private mayBeMoved({ madeHere }: TreeRecord): boolean {
		return !this.isRecent(madeHere);
	}

	/** Files that were made here a moment ago, by where they are now, with when that was. Older ones go as others are made. */
	private readonly justMade = new Map<string, number>();

	private wasMade(path: string): void {
		const now = this.clock().now();
		for (const [other, at] of this.justMade) {
			if (now - at < SAVED_ANEW_MS) break;
			this.justMade.delete(other);
		}
		this.justMade.delete(path);
		this.justMade.set(path, now);
	}

	/** Whether what is at `path` may be a save of the file whose name it's given: new to sync, and made only just now. */
	private maybeSaved(path: string): boolean {
		const at = this.justMade.get(path);
		return at !== undefined && this.clock().now() - at < SAVED_ANEW_MS && !this.knownAt(path);
	}

	/** Whether a file may be known as deleted here (`TreeRecord.deletedHere`): not one that sync itself is at, nor what isn't the person's own. */
	private mayLeave(rec: TreeRecord): boolean {
		return !this.api.forAgent && !this.isWanted(rec) && !this.unsettled(rec) && !staysBehind(rec.path) && syncs(classify(this.ctx, rec.path));
	}

	/** The names that moves made here gave a file, of which the server knows the one in its record. */
	private namesGiven(rec: TreeRecord): string[] {
		let at = rec.path;
		return [...this.owedNow, ...this.moving].flatMap((m) => {
			const next = movedOnce(at, m);
			if (next === at) return [];
			at = next;
			return [next];
		});
	}

	/** The one place where a file is said to be deleted here, for whatever asks next. Written down for the next start by `TreeStore.keepLeft`. */
	private leave(rec: TreeRecord, was?: ToldGone['was']): void {
		const names = this.namesGiven(rec);
		// (A stand-in's record goes along with its moves at once. The server has it where it was before those that it hasn't heard of.)
		const path = this.standInsFrom.get(rec.fileId) ?? rec.path;
		this.tree.leave({ ...rec, path }, { place: this.placeNow(rec) ?? rec.path, names: path === rec.path ? names : [rec.path, ...names], was });
	}

	/** Where a known file is by the moves told of until now. (A stand-in's record goes along with one when that has its turn.) */
	private placeNow(rec: TreeRecord): string | null {
		return rec.placeholder && !this.tree.leftFile(rec.fileId) ? movedBy(this.moving, rec.path) : this.nowAt(rec);
	}

	/**
	 * @description Another file has the name `path` now, so the one that was deleted there is known as deleted at once: what is at that name is read by
	 *   its name. Written down too, for the next start.
	 * → KEY: only one that is still at that name, by the moves told of. What was told of as deleted may only have been saved (taken away, and put
	 *   back), and have moved on since, with that save still on its way to the server.
	 * → NOTE: nor one that sync is writing itself in that moment (`mayLeave`): what is there then is read as an edit of it.
	 */
	private nameTaken(path: string, told: ToldGone): void {
		// (One that was new to sync, and still on its way to the server: its record comes after this, see `seenGone`.)
		if (told.fileId === undefined) told.taken = true;
		const rec = told.fileId === undefined ? undefined : this.tree.byFile(told.fileId);
		if (rec && this.placeNow(rec) === path && this.mayLeave(rec)) this.leave(rec, told.was);
		// (Also of one that its look saw to be gone, as long as the server gives no answer to that.)
		const left = told.fileId === undefined ? undefined : this.tree.leftFile(told.fileId);
		if (left) this.keepLeft(left.fileId, path);
	}

	/**
	 * @description A file or folder was renamed: whatever is still at the names it has now, by what was told, was deleted, or Obsidian would have refused.
	 * → KEY: worked out as it's told, not when its turn comes: by then what is on the disk says nothing any more of who had the name.
	 * → NOTE: a file that was made just now may be a save of the very one it takes the name of (written beside it, then put in its place). So that
	 *   one is only taken for deleted where its delete was told of a while ago, or seen before (and see `renamedInTurn`).
	 */
	private namesTaken(move: (typeof this.moving)[number]): void {
		const { from, to, file } = move;
		if (file) {
			const [was, mover] = [this.knownAt(to), this.knownAt(from)];
			if (!mover) this.madeThere(from, to);
			if (was && !this.told.has(to)) {
				// (Asked about, it's an edit of that one: see `fileCreated`.)
				if (!mover) move.onto = this.heldDeletes.has(was.fileId) ? undefined : was.fileId;
				else if (was !== mover) this.nameTaken(to, { fileId: was.fileId, at: 0 });
			}
		}
		// (By any spelling: on Windows and macOS `plan.md` and `Plan.md` are one name.)
		const [place, inIt] = [to.toLowerCase(), `${to.toLowerCase()}/`];
		for (const [path, told] of this.told) {
			const at = path.toLowerCase();
			const by = file ? (at === place ? from : null) : at.startsWith(inIt) ? from + path.slice(to.length) : null;
			if (by !== null && (this.longGone(told) || !this.maybeSaved(by))) this.nameTaken(path, told);
		}
		const made = file ? this.justMade.get(from) : undefined;
		if (made === undefined) return;
		this.justMade.delete(from);
		this.justMade.set(to, made);
	}

	/** A file that the server doesn't know yet was renamed. Made where another had been deleted, it's one of those still (`DeletedHere.next`). */
	private madeThere(from: string, to: string): void {
		for (const rec of this.tree.allLeft()) {
			const { place, next = [] } = rec.deletedHere!;
			if (place !== from && !next.includes(from)) continue;
			const deletedHere = { ...rec.deletedHere!, next: [...next.filter((path) => path !== from), to] };
			this.tree.leave({ ...rec, deletedHere }, deletedHere);
			this.keepLeft(rec.fileId, place);
		}
	}

	private keepLeft(fileId: string, path: string): void {
		this.tree.keepLeft(fileId).catch((e: unknown) => {
			// REPORT: it's of use only should Obsidian end before the server knows.
			this.events.emit('error', { message: `Couldn't write down a delete: ${e instanceof Error ? e.message : String(e)}`, path });
		});
	}

	/** The file this device knows that is at `path` on the disk, by the moves told of until now. */
	private knownAt(path: string): TreeRecord | undefined {
		const names = [path];
		for (const moves of [this.moving, this.owedNow])
			for (let i = moves.length - 1; i >= 0; i--) {
				const was = cameFrom(moves[i], names[names.length - 1]);
				if (was !== undefined) names.push(was);
			}
		return names.map((name) => this.tree.get(name)).find((rec) => rec && this.placeNow(rec) === path);
	}

	/** The files `lookingAtGone` is looking at. */
	private lookedAtNow: readonly string[] = [];

	/**
	 * @description Looks at files that were told of, those deleted among them known as deleted from here on (`TreeRecord.deletedHere`). Whatever is made
	 *   at their names while the server is asked, or can't be, is another file.
	 */
	private async lookingAtGone(paths: readonly string[], look: () => Promise<void>): Promise<void> {
		const before = this.lookedAtNow;
		const told = new Map(paths.map((path) => [path, this.told.get(path)]));
		const gone = (await Promise.all(paths.map((path) => this.seenGone(path)))).flatMap((rec) => rec ?? []);
		try {
			this.lookedAtNow = [...before, ...paths];
			await look();
		} finally {
			this.lookedAtNow = before;
			// (Those the server has been told of are known no more.)
			for (const { fileId } of gone) await this.tree.keepLeft(fileId);
			// (There again, saved by another program say: it's counted anew the next time that it's missing.)
			for (const path of paths) {
				const rec = this.judged.size ? this.knownAt(path) : undefined;
				if (rec && this.judged.has(rec.fileId) && !(await this.isGone(path))) this.judged.delete(rec.fileId);
			}
			// (Not one that was told of meanwhile, or that still waits to be counted: its own look is still to come.)
			for (const [path, now] of told) if (this.told.get(path) === now && !this.toldGone.has(now?.fileId ?? '')) this.told.delete(path);
		}
	}

	/**
	 * The known file whose delete was told of at `path`, when nothing is where it was: it's known as deleted then. Not one that is there again by
	 * now (saved anew), or that a write of sync's own took away, nor a stand-in, which may have been moved (`checkPlaceholders`).
	 * → KEY: only one that was counted (`judged`), or whose name another file has. This is asked before any look at a name, also at that of a file that is
	 *   saved again and again, and gone again just as it has the look for the time before. Known as deleted then, what is written there a moment later is
	 *   another file, and the reason to delete this one while it's there.
	 */
	private async seenGone(path: string): Promise<TreeRecord | null> {
		const told = this.told.get(path);
		if (!told) return null;
		// (Sync heard of it only after its delete was told of: it was still on its way to the server.)
		const rec = told.fileId === undefined ? this.tree.get(path) : this.tree.byFile(told.fileId);
		if (!rec || rec.placeholder || !this.mayLeave(rec) || !(told.taken || this.judged.has(rec.fileId))) return null;
		const at = this.nowAt(rec);
		const gone = at !== null && (told.taken || (await this.isGone(at)));
		if (!gone || (rec.kind === 'blob' && (await waitsBeside(this.ctx, rec.path).catch(() => true)))) return null;
		// (Moved on while the disk was asked. Or it was made again since, saved that way, and what isn't there any more is told of in a moment.)
		if (!told.taken && (this.nowAt(rec) !== at || this.justMade.has(path))) return null;
		this.leave(rec, told.was);
		return rec;
	}

	/**
	 * Files (ids) missing on a person's device whose delete may not go yet: where each was, and who deleted it (null: not known). Obsidian told
	 * of them, or a look met them.
	 * → KEY: one rule. A missing file is deleted for everyone once she said yes to that very file (`confirmDeletes`), when it's certainly
	 *   somewhere else in the vault (`elsewhereFor`), or when it went in a wave that is over and took only a few (`Wave`). As many as would be
	 *   asked about after a restart are held as soon as they're missing, and asked about here too. Sent as they were told of, a whole vault was
	 *   deleted for everyone; judged by what was gone so far, half of one that went slowly.
	 * → KEY: whatever finds a file missing, Obsidian, a look or the scan, it comes here first (`isCounted`). A program that writes into its
	 *   files before it deletes them is told of as changes first, and the looks for those find nothing there.
	 * → KEY: nothing that comes meanwhile is a reason to let a file go. One new note in an emptied folder made it look like one with a few
	 *   deletes, and the others were deleted for everyone.
	 * → KEY: as long as it waits here it's still that file: made anew at its name, that is an edit of it. Once it may go it's known as deleted
	 *   (`lookingAtGone`), or as soon as another file has its name (`nameTaken`).
	 */
	private readonly toldGone = new Map<string, WaitingGone>();
	/** The wave of those that were deleted in Obsidian, or of which nobody knows who did it. */
	private readonly byHere = new Wave(() => this.clock(), () => this.quietHere(), () => this.waveOver(this.byHere));
	/**
	 * That of another program's, with those of it that are held or there again. A folder that it emptied is asked about, as it is after a
	 * restart (`emptiedByAnother`): what she deletes in Obsidian she means, and that is counted among the many alone.
	 */
	private readonly byAnother = new Wave(() => this.clock(), () => ANOTHER_QUIET_MS, () => this.waveOver(this.byAnother));
	/** The files (ids) of that wave which sync wrote here again. It says nothing of what the program does. */
	private readonly broughtBack = new Set<string>();
	/** Whether the question about what is held waits until that wave is over: the program may be writing it all anew. */
	private askWaits = false;
	/** Files (ids) that were counted and may go, as they were few, and who deleted each: until their delete is in the vault, or they're back. */
	private readonly judged = new Map<string, DeletedBy | null>();
	/** What `TOLD_GONE` holds: where Obsidian ends before a delete went, the next start knows of it, and of a few who did it. */
	private goneKept = '[]';
	/** What `NAMES_LEFT` holds. */
	private namesKept = '[]';
	/** How many of them that are. */
	private keptGone = 0;
	/** What `CAME_SINCE` held at the start: files that say nothing of the missing ones either, until those are counted. */
	private cameBefore: ReadonlySet<string> = new Set();
	/** Until no more missing files are met for a moment: then they're counted. */
	private goneTimer: (() => void) | null = null;
	/** Until one of them has waited for as long as any may (`LONGEST_WAIT_MS`). */
	private longestTimer: (() => void) | null = null;
	/** When the first of those was met that are gathered now, and how many times such a gathering has ended. */
	private goneSince = 0;
	private goneTimes = 0;
	/** Whether any was met since they were last counted. */
	private goneNew = false;
	/** The files (ids) that were found missing lately, where and when: gone without a question, or asked about since (`GONE_TOGETHER_MS`). */
	private readonly goneLately = new Map<string, { at: string; when: number }>();
	/** Where new files are that Obsidian told of lately, and when: one moved outside it goes up as a new one before the old one is missed. */
	private readonly madeLately = new Map<string, number>();

	/** When the disk was last listed by a scan: what one is the first to find missing went after that. */
	private lookedAt = -Infinity;
	/** Which files (ids) weren't at their places then. Null: there was no scan since the start. */
	private absentThen: Set<string> | null = null;
	/** `MOVED_OUT`. */
	private readonly movedOut = new Set<string>();
	/** How many renames the log told of, however often it was read (`countRenames`). */
	private renamesRead = 0;
	/** How far the server's log was read by `movedThere`, ahead of this device's own place in it, and where it has the files met there. */
	private readAhead: { to: number; places: Map<string, string> } = { to: -1, places: new Map() };

	/** Both, for `sendUnseenMoves`. */
	private get lastLook(): LastLook | null {
		return this.absentThen && { since: this.lookedAt, absent: this.absentThen };
	}

	/**
	 * A file is missing on a person's device: it's counted with the others, and goes with its wave.
	 * @param since - when it went, as far as is known (`Wave.went`)
	 * @param who - who deleted it, where that is known from before this start
	 */
	private gather(rec: TreeRecord, since?: number, who?: DeletedBy | null): void {
		const left = this.tree.leftFile(rec.fileId)?.deletedHere;
		const at = left?.place ?? this.placeOf(rec);
		// (Known as deleted since before this start: nobody knows any more who did it.)
		const by = who !== undefined ? who : left && !this.told.has(at) ? null : (this.ports.deletedBy?.(at) ?? null);
		const now = this.clock().now();
		this.leavesName(at);
		// (Met again by a scan, it waits for no longer. Told of again, it was there meanwhile.)
		const met = this.toldGone.get(rec.fileId);
		const isMet = !!met && since !== undefined;
		// (Nobody hears of one that was to leave this device, whoever deleted it: it's counted with no others, and it can wait. Those that went one after
		// another are seen to at once, though: the whole disk is listed for that.)
		const isLeaving = this.isToLeave(rec);
		const ownWave = () => new Wave(() => this.clock(), () => ANOTHER_QUIET_MS, () => (isLeaving ? this.countSoon() : this.enqueue(() => this.judgeGone())));
		const isAlone = isLeaving || (by === 'another' && (!!met?.passing || this.isPassing(rec)));
		const passing = isAlone ? (met?.passing ?? ownWave()) : undefined;
		const [wave, other] = by === 'another' ? [this.byAnother, this.byHere] : [this.byHere, this.byAnother];
		if (!passing) met?.passing?.halt();
		this.toldGone.set(rec.fileId, { at, by, since: isMet ? met.since : now, passing });
		this.goneNew = true;
		other.without(rec.fileId);
		if (!isMet || !(passing ?? wave).files.has(rec.fileId)) (passing ?? wave).went(rec.fileId, since);
		if (this.keptGone < KEPT_GONE) void this.keepTold();
		this.waitsNoLonger();
		this.countSoon();
	}

	/** Has the missing files counted once a moment has passed in which nothing more is found missing. */
	private countSoon(): void {
		const now = this.clock().now();
		if (!this.goneTimer) this.goneSince = now;
		this.goneTimer?.();
		this.goneTimer = this.clock().after(Math.max(0, Math.min(GONE_QUIET_MS, this.goneSince + GONE_LONGEST_MS - now)), () => {
			this.goneTimer = null;
			this.goneTimes++;
			this.enqueue(() => this.judgeGone());
		});
	}

	/**
	 * As `gather`, for files that a look at the whole disk was the first to find missing.
	 * → KEY: one may be there again since the disk was listed, and Obsidian have told of that before this. It doesn't tell again: known as missing from then
	 *   on, the file had had its time when it really went the next time.
	 */
	private async gatherUnseen(recs: readonly TreeRecord[], since: number): Promise<void> {
		for (const rec of recs) this.gather(rec, since);
		for (const at of recs.map(this.places())) if (!(await this.isGone(at))) this.fileChanged(at);
	}

	/**
	 * Whether another program made a file here after its wave had begun, and takes it away again already: one that renders pages, say, or builds
	 * something, each time under new names. That says nothing of the other files that are missing, and doesn't make them wait: it goes by itself,
	 * after a wave of its own. (Not one that came from elsewhere: that is somebody's work, and it's counted.)
	 */
	private isPassing({ madeHere: made }: TreeRecord): boolean {
		const { since } = this.byAnother;
		return since !== null && made !== undefined && made > since && this.isRecent(made);
	}

	/** Has the missing files counted once one of them has waited for as long as any may. */
	private waitsNoLonger(): void {
		if (this.longestTimer || !this.toldGone.size) return;
		const first = [...this.toldGone.values()].reduce((least, { since }) => Math.min(least, since), Infinity);
		this.longestTimer = this.clock().after(Math.max(1_000, first + LONGEST_WAIT_MS - this.clock().now()), () => {
			this.longestTimer = null;
			this.enqueue(async () => {
				await this.judgeGone();
				this.waitsNoLonger();
			});
		});
	}

	private waveOf({ by, passing }: WaitingGone): Wave {
		return passing ?? (by === 'another' ? this.byAnother : this.byHere);
	}

	private hasWaitedLongest({ since }: WaitingGone): boolean {
		return this.clock().now() - since >= LONGEST_WAIT_MS;
	}

	/** Whether the server knows a lane's copy again whatever it hears of first (`Api.knowsCopies`); null: not asked since it was last connected. */
	private knowsCopies: boolean | null = null;

	/**
	 * With an older server, files in lanes wait for no wave: what another program moved there and wrote to is known again only once the delete of the
	 * old one has come.
	 * @returns those of the missing ones (ids)
	 */
	private async inOldLanes(): Promise<ReadonlySet<string>> {
		const inLanes = [...this.toldGone].filter(([, { at, passing }]) => !passing && laneFolders(at).length > 0);
		if (!inLanes.length || (await this.hasNewLanes())) return new Set();
		for (const [fileId, file] of inLanes) {
			file.passing = new Wave(() => this.clock(), () => 0, () => {});
			for (const wave of [this.byHere, this.byAnother]) wave.without(fileId);
		}
		return new Set(inLanes.map(([fileId]) => fileId));
	}

	/**
	 * Which files missing in lanes seem to be somewhere else by their name alone, as every missing one once did. Only with an older server: asked about, their
	 * deletes come after the new files, and those are open to whom the copies weren't (`inOldLanes`).
	 * @param entries - the whole disk, just listed
	 * @returns where they were (`places`)
	 */
	private async movedInOldLanes(missing: readonly TreeRecord[], entries: readonly Entry[], placeOf: (rec: TreeRecord) => string): Promise<string[]> {
		const inLanes = missing.filter((rec) => laneFolders(placeOf(rec)).length > 0);
		if (!inLanes.length || (await this.hasNewLanes())) return [];
		// (Not one in a hidden folder, or that doesn't sync here: as in `elsewhereFor`.)
		const isNew = ({ path }: Entry) => !this.tree.get(path) && !staysBehind(path) && syncs(classify(this.ctx, path));
		const names = new Set(entries.filter(isNew).map((e) => nameOf(e.path)));
		return inLanes.map(placeOf).filter((at) => names.has(nameOf(at)));
	}

	/** (RECOVER: out of reach, the server hears of nothing yet.) */
	private async hasNewLanes(): Promise<boolean> {
		return (this.knowsCopies ??= await this.api.knowsCopies().catch(() => null)) ?? true;
	}

	/** How long nothing more may be deleted here until a wave of it is over. */
	private quietHere(): number {
		let went = this.byHere.files.size;
		for (const [fileId, { when }] of this.goneLately) {
			if (went >= MANY_GO) break;
			if (this.isRecent(when)) went++;
			else this.goneLately.delete(fileId);
		}
		return went >= MANY_GO ? MANY_QUIET_MS : GONE_QUIET_MS;
	}

	private waveOver(wave: Wave): void {
		if (!this.started) return;
		// (Obsidian deletes a large folder file by file, and tells of the last one before it's done.)
		if (wave === this.byHere && [...this.toldGone.values()].some(({ at }) => this.goesNow(at))) return wave.goOn();
		this.enqueue(() => this.judgeGone());
	}

	/** Whether Obsidian is deleting the file at a path right now, by itself or with its folder: it tells of it, and until then that says nothing. */
	private goesNow(path: string): boolean {
		return this.ports.deletedBy?.(path) === 'under way';
	}

	/** Whether the delete of a missing file was told of, or met, and still has to go. */
	private isTold({ fileId }: TreeRecord): boolean {
		return this.toldGone.has(fileId) || this.judged.has(fileId);
	}

	/**
	 * Whether a missing file was counted with the others: its delete may go, as they were few, or it's asked about. If not, that is done in a while.
	 * → KEY: one that is asked about, or to come again, isn't counted once more. Each count ends in a look at the file, and that asked here again:
	 *   it never stopped.
	 */
	private isCounted(rec: TreeRecord | undefined): boolean {
		// (An agent's machine counts them its own way: `Ctx.counted`.)
		if (this.ctx.counted || !rec || this.judged.has(rec.fileId) || this.heldDeletes.has(rec.fileId)) return true;
		if (this.started && !this.toldGone.has(rec.fileId) && !this.isWanted(rec)) this.gather(rec, this.lookedAt);
		return false;
	}

	/** Waits until the missing files being gathered are together, so that none of them is judged before the rest. */
	private async goneQuiet(): Promise<void> {
		const times = this.goneTimes;
		while (this.goneTimer && this.goneTimes === times) await this.pause(GONE_QUIET_MS / 6);
	}

	/** Waits until what was deleted here may go, or is asked about. (Not for what another program deletes: that takes as long as it likes.) */
	private async hereQuiet(): Promise<void> {
		await this.goneQuiet();
		for (let waited = 0; this.byHere.waits && waited < GONE_LONGEST_MS; waited += GONE_QUIET_MS / 6) await this.pause(GONE_QUIET_MS / 6);
	}

	private pause(ms: number): Promise<void> {
		return new Promise((done) => void this.clock().after(ms, done));
	}

	/**
	 * Whether missing files can be counted now that weren't yet, or a wave of them is over.
	 * → KEY: also when some wait and no wave goes on that would end that. Whatever else happens, none is left waiting for good.
	 */
	private toCount(): boolean {
		const waiting = [...this.toldGone.values()];
		const waves = [this.byHere, this.byAnother, ...waiting.flatMap(({ passing }) => passing ?? [])];
		return waves.some((wave) => wave.over) || waiting.some((file) => this.hasWaitedLongest(file)) || (waiting.length > 0 && (this.goneNew || !waves.some((wave) => wave.waits)));
	}

	/** Whether something missing waits for the end of its wave: nothing is wrong, and not everything is in sync either. */
	private waitsForWave(): boolean {
		return (this.toldGone.size > 0 && (this.byHere.waits || this.byAnother.waits || [...this.toldGone.values()].some(({ passing }) => passing?.waits))) || this.asksLater();
	}

	/** Whether the question about what is held waits for the program that deleted it (`askWaits`). */
	private asksLater(): boolean {
		return this.askWaits && this.heldDeletes.size > 0;
	}

	/**
	 * The missing files that were gathered are counted. The few whose wave is over are deleted in the vault too; many are asked about, by the
	 * pass that follows.
	 * @param how - see `countGone`
	 */
	private async judgeGone(how: { last?: boolean; displaced?: ReadonlySet<string> } = {}): Promise<void> {
		// RECOVER: a failed load is `start`'s to report, and nothing is sent then.
		const ready = await (this.ready ?? Promise.resolve()).then(() => true, () => false);
		if (!ready || !(this.started || how.last) || this.signedOut) return;
		if (!this.toCount() && !((how.last || how.displaced) && this.toldGone.size)) return;
		const { asked, go } = await this.countGone(how);
		const each = async () => {
			const took = await this.tookNames(go);
			for (const path of go) if (!took.has(path)) await this.look(path);
		};
		if (how.last) await this.lookingAtGone(go, each);
		else if (asked) this.queuePass();
		else await this.lookingAtGone(go, () => this.lookBurst(go));
		await this.keepTold(how.last);
	}

	/**
	 * As `judgeGone`, before something else that may write files here, or compares them.
	 * @param scanFollows - the caller's own scan asks, and sends the few
	 */
	private async countFirst(scanFollows = false): Promise<void> {
		await this.goneQuiet();
		// (Stopping, no wave is waited for any more, and `stop` has them counted.)
		if (!this.started || !this.toCount()) return;
		const { asked, go } = await this.countGone();
		if (scanFollows) return;
		if (asked) this.queuePass();
		else this.lookSoon(go);
	}

	/** Files that were counted and may go have their looks, in their turn. */
	private lookSoon(go: string[]): void {
		if (go.length) this.queueTask(() => this.lookingAtGone(go, () => this.lookBurst(go)).then(() => this.keepTold()));
	}

	/** Counts the missing files now, as these (ids) go before something else is told, if they're few. */
	private async goFirst(displaced: ReadonlySet<string>): Promise<{ asked: boolean; go: string[] }> {
		return displaced.size ? this.countGone({ displaced }) : { asked: false, go: [] };
	}

	/**
	 * Counts the missing files. Those to ask about are written down as that at once (`hold`), before anything else.
	 * @param last - sync is stopping: what she deleted still goes, so that the others hear of it before Obsidian is opened here again. All
	 *   else is left to the next start, which counts what it finds missing
	 * @param displaced - these files (ids) go now, if they're few, as something else was moved to where they were
	 * @returns `asked`: there are some to ask about; `go`: where those are whose own looks are due, one known as deleted already by the name that
	 *   the server has it at. The rest wait for the end of their wave
	 */
	private async countGone({ last = false, displaced }: { last?: boolean; displaced?: ReadonlySet<string> } = {}): Promise<{ asked: boolean; go: string[] }> {
		this.goneNew = false;
		// → KEY: only these. What is told of while the disk is looked at isn't counted with them, and is no part of the answer.
		const told = new Set(this.toldGone.keys());
		await this.inOldLanes();
		const { many, moved, askNow } = await this.manyGone();
		if (many.length) await this.hold(many, askNow);
		// (Not while one of those went again only just now: it may be there in a moment, and no part of the question. But not for ever.)
		const isLong = this.clock().now() - (this.byAnother.since ?? Infinity) >= LONGEST_WAIT_MS;
		const waited = this.askWaits && this.byAnother.over && (isLong || ![...this.heldDeletes].some((fileId) => this.byAnother.waitsFor(fileId)));
		if (waited) for (const fileId of await this.heldNoMore()) told.add(fileId);

		const movedAnew = await this.movedAnew(told);
		const mayGo = (fileId: string, file: WaitingGone) => {
			const { by, passing } = file;
			if (displaced?.has(fileId) || (!this.goneTimer && movedAnew.has(fileId))) return true;
			if (last) return !passing && (by === null ? this.byHere.files.size < MANY_GO : by !== 'another');
			// → KEY: what counts is how long this one is gone, not how old its wave is, nor that others were met just now: with a program that never rests,
			//   those would be there each time.
			return !this.waveOf(file).waitsFor(fileId) || this.hasWaitedLongest(file);
		};
		const go: string[] = [];
		const few: TreeRecord[] = [];
		const toLeave: TreeRecord[] = [];
		const back: Pick<Entry, 'path' | 'size'>[] = [];
		const nameOfOther = new Map([...this.nameWaits].map(([path, fileId]) => [fileId, path]));
		for (const [fileId, waiting] of [...this.toldGone].filter(([id]) => told.has(id))) {
			const { at: was, by, passing } = waiting;
			const rec = this.recordOf(fileId);
			const left = this.tree.leftFile(fileId);
			const at = (rec && this.nowAt(rec)) ?? was;
			const seen = !this.outOfSight(at);
			const missing = !!rec && seen && !this.isWanted(rec) && !this.heldDeletes.has(fileId);
			// (One that Obsidian told of as made since is there again, most likely: its own look is due.)
			if (missing && !mayGo(fileId, waiting) && (left || !this.madeLately.has(at))) continue;
			if (missing && (left || (await this.isGone(at)))) {
				if (this.toldGone.get(fileId) !== waiting || !mayGo(fileId, waiting)) continue;
				// (Under a missing one's name: it goes on as itself, see `tookNames`.)
				const name = nameOfOther.get(fileId);
				if (name !== undefined) {
					go.push(name);
					continue;
				}
				// (Changed elsewhere meanwhile, it comes back with that.)
				if (by === 'another' && !last && this.retryRemote.has(fileId) && !this.isToLeave(rec)) {
					this.waveOf(waiting).isSettled(fileId);
					this.waitsNoMore(fileId);
					continue;
				}
				this.judged.set(fileId, by);
				if (!passing) few.push(rec);
				if (this.isToLeave(rec)) toLeave.push(rec);
			}
			// (There again, and gone once more while the disk was asked: that is counted by itself.)
			if (this.toldGone.get(fileId) !== waiting) continue;
			this.waveOf(waiting).isSettled(fileId);
			this.waitsNoMore(fileId);
			if (seen) go.push(left?.path ?? at);
			const there = !missing || last ? null : await this.ports.fs.stat(at).catch(() => null);
			if (!there) continue;
			back.push({ path: at, size: there.size });
			this.namesUnseen.add(at);
		}
		// (Before anything looks at what is there again: that may be another one.)
		await this.findNameWaits(back);
		if (this.nameWaits.size && this.namesAreSure) {
			const had = new Set(go);
			for (const path of this.nameWaits.keys()) if (!had.has(path)) go.push(path);
		}
		// (Together: for each by itself, the whole disk would be listed.)
		await this.notChosen(toLeave);
		this.countLately(few.filter((rec) => !moved.has(rec.fileId)));
		for (const wave of [this.byHere, this.byAnother]) {
			// (Not one that ended just now, whose files were still waiting above. Those that went again since wait on: the next one begins with them.)
			const isSettled = !wave.goesOn && wave.files.size > 0 && ![...wave.files].some((fileId) => this.toldGone.has(fileId) && !wave.waitsFor(fileId));
			if (!isSettled || (wave === this.byAnother && this.askWaits)) continue;
			wave.clear();
			if (wave === this.byAnother) this.broughtBack.clear();
			if (wave === this.byAnother || !this.byAnother.files.size) this.cameBefore = new Set();
		}
		// (Those that were met meanwhile are still to be counted.)
		if (this.goneTimer) this.goneNew = true;
		await this.keepTold();
		return { asked: many.length > 0 || (waited && this.heldDeletes.size > 0), go };
	}

	/**
	 * Of some missing files (ids), those that a new file is most likely, moved and written to: it has the name, may hold the text, and somebody is kept from
	 * the missing one. The delete of these doesn't wait for the end of a wave: how soon the server hears of both is what it goes by (left-closed.ts
	 * there). Every other one waits: a file of that name says nothing of it, an older copy say, or one that sync itself wrote.
	 */
	private async movedAnew(among: ReadonlySet<string>): Promise<ReadonlySet<string>> {
		const now = this.clock().now();
		const made = new Map<string, string>();
		for (const [path, at] of this.justMade) {
			// (Not one that was known a while before that: it was only saved, by such a program too, or sync wrote it.)
			const own = this.knownAt(path);
			if (now - at < SAVED_ANEW_MS && !(own && (own.madeHere ?? -Infinity) < at - SAVED_ANEW_MS)) made.set(nameOf(path), path);
		}
		const maybe: TreeRecord[] = [];
		for (const fileId of made.size ? among : []) {
			const [rec, waiting] = [this.recordOf(fileId), this.toldGone.get(fileId)];
			const path = waiting && made.get(nameOf(waiting.at));
			// (Where it has a missing one's name, it's known to be itself: see `tookNames`.)
			if (rec && path && (await this.mayHoldTextOf(rec, path)) && !(this.isLeft(path) && (await this.cameTo(path)) === rec)) maybe.push(rec);
		}
		// (RECOVER: with the server out of reach it hears of neither.)
		return new Set(maybe.length ? await this.ctx.mayBe.closedOf(maybe.map((rec) => rec.fileId)).catch(() => []) : []);
	}

	/** A missing file was counted, or is there again. */
	private waitsNoMore(fileId: string): void {
		this.toldGone.get(fileId)?.passing?.halt();
		this.toldGone.delete(fileId);
		if (this.retryRemote.has(fileId)) this.queuePass();
		// (What is at another one's name, and seemed to be this one, is looked at again. Until then no pass takes it for an edit.)
		for (const [path, other] of this.nameWaits) if (other === fileId) this.vaultEvent(path);
	}

	/**
	 * These missing files are asked about. That is written down at once, before anything else is done.
	 * → KEY: one that was known as deleted already (`TreeRecord.deletedHere`) isn't any more: until the answer it's the file it was, and what is made at
	 *   its name is an edit of it. Taken for another file, that one would be the reason to delete this one, unasked.
	 * @param askNow - or only once the program that deleted them had the time to write them anew. A question that there is already stays
	 */
	private async hold(recs: readonly TreeRecord[], askNow: boolean): Promise<void> {
		if (askNow) this.askWaits = false;
		else if (!this.heldDeletes.size) this.askWaits = true;
		await this.setHeld(new Set([...this.heldDeletes, ...recs.map((r) => r.fileId)]), true);
		this.countLately(recs);
		for (const { fileId } of recs) {
			const left = this.tree.leftFile(fileId);
			if (left) await this.goesOn(left);
		}
		for (const [path, { fileId }] of this.told) if (fileId !== undefined && this.heldDeletes.has(fileId)) this.told.delete(path);
		for (const { fileId } of recs) {
			// (Obsidian hasn't told of all of them yet.)
			if (this.askWaits && ![this.byHere, this.byAnother].some((wave) => wave.files.has(fileId))) this.byAnother.went(fileId);
			this.waitsNoMore(fileId);
			this.judged.delete(fileId);
		}
	}

	/**
	 * Another program's wave is over, and the question about it waited for that. What it moved somewhere else by now is held no more, and in a folder
	 * whose files it wrote anew for the most part, what it left out goes like any few files. Else he is asked now.
	 * @returns the files (ids) that aren't asked about
	 */
	private async heldNoMore(): Promise<string[]> {
		const entries = await this.seeDisk(this.filesHad(), new Set());
		const onDisk = new Set(entries.map((e) => e.path));
		this.askWaits = false;
		const placeOf = this.places();
		const left: TreeRecord[] = [];
		const written: string[] = [];
		const back = new Set<string>();
		for (const fileId of this.byAnother.files) {
			const rec = this.recordOf(fileId);
			if (!rec || this.outOfSight(placeOf(rec))) continue;
			if (!onDisk.has(placeOf(rec))) left.push(rec);
			else back.add(fileId);
			if (back.has(fileId) && !this.broughtBack.has(fileId)) written.push(placeOf(rec));
		}
		const held = left.filter(({ fileId }) => this.heldDeletes.has(fileId));
		const { sure: moved } = await this.elsewhereFor(held, entries, placeOf);
		const rest = held.filter((rec) => !moved.has(placeOf(rec)));
		const few = new Set(leftOut([...written, ...moved], rest.map(placeOf)));
		const tooMany = this.manyAtOnce(rest.filter((rec) => few.has(placeOf(rec))));
		const go = held.filter((rec) => moved.has(placeOf(rec)) || (!tooMany && few.has(placeOf(rec))));
		for (const rec of go) this.toldGone.set(rec.fileId, { at: rec.deletedHere?.place ?? placeOf(rec), by: 'another', since: this.clock().now() });
		const ids = go.map((rec) => rec.fileId);
		await this.setHeld(new Set([...this.heldDeletes].filter((fileId) => !ids.includes(fileId))));
		// (All that are left are there, and have their own looks in a moment: there is nothing to ask, and what goes next isn't asked about at once.)
		this.askWaits = this.heldDeletes.size > 0 && [...this.heldDeletes].every((fileId) => back.has(fileId));
		return ids;
	}

	/**
	 * Whether the missing files here are so many that they're asked about, going by the whole disk: Obsidian may not have told of all of
	 * them yet. It's only listed when their number says so, or a look at some of the files.
	 * @returns `many`: those to ask about, none when they're few; `askNow`: they weren't all deleted by another program, which may be writing
	 *   them anew; `moved`: the files (ids) that are somewhere else in the vault now
	 */
	private async manyGone(): Promise<{ many: TreeRecord[]; askNow: boolean; moved: ReadonlySet<string> }> {
		const none = { many: [], askNow: false, moved: new Set<string>() };
		const told = this.waitingFiles();
		if (!told.length) return none;
		// (What a program makes and takes away again is no part of any of this.)
		const files = this.filesHad().filter((rec) => !this.toldGone.get(rec.fileId)?.passing);
		// (A folder is no question when what is missing in it was deleted here.)
		const into = new Set(['', ...[...this.toldGone.values()].flatMap(({ at, by }) => (by === 'another' ? foldersOf(at) : []))]);
		const saysMany = told.length + this.goneLately.size >= this.brake.min && this.manyAtOnce(told);
		// (The last files of a folder whose others are held: too few by themselves to say anything.)
		const goesOnWith = into.size > 1 && this.heldDeletes.size > 0;
		// (Neither do those that came since, nor what the other program wrote anew, say that a folder wasn't emptied.)
		const had = files.filter((rec) => this.toldGone.has(rec.fileId) || !(this.justCame(rec) || this.byAnother.files.has(rec.fileId)));
		if (!saysMany && !goesOnWith && !(await this.seemsEmptied(had, into, 'gone'))) return none;

		const unsaid = new Set<string>();
		const entries = await this.seeDisk(files, unsaid);
		const onDisk = new Map(entries.map((e) => [e.path, e]));
		const placeOf = this.places();
		this.areBack(onDisk, placeOf);
		const known = this.byPlace(this.filesHad().filter((rec) => !this.toldGone.get(rec.fileId)?.passing), placeOf);
		const missing = new Map<string, TreeRecord>();
		const other: TreeRecord[] = [];
		const found = new Map<string, Found>();
		let there = 0;
		for (const [at, rec] of known) {
			const seen = !this.outOfSight(at) && !unsaid.has(at);
			const now = !seen ? null : this.isReplaced(rec, onDisk) ? 'other' : this.foundNow(rec, onDisk.get(at) ?? null, at, 'gone');
			if (now !== 'gone' && this.cameSince(rec)) continue;
			const ofWave = this.byAnother.files.has(rec.fileId);
			const justCame = this.justCame(rec);
			if (now === 'gone') missing.set(at, rec);
			// (Made just now, it doesn't say that what was here before still is.)
			else if (now === 'other' || (now && (ofWave || justCame || this.isRecent(this.madeLately.get(at))))) other.push(rec);
			else if (now) there++;
			// (What is asked about already is gone from its folder too. So was one that the other program has written anew by now: the rest of
			// the folder may follow, and is seen to be there or not once that had its time.)
			if (now) found.set(at, ofWave && (this.byAnother.goesOn || this.broughtBack.has(rec.fileId)) ? 'gone' : now === 'there' && justCame ? 'other' : now);
			else if (seen && this.heldDeletes.has(rec.fileId) && !onDisk.has(at)) found.set(at, 'gone');
		}
		// (Asked for only where the disk has any such file.)
		const cutShort = unsaid.has('') || entries.some((e) => ofAWrite(e.path));
		for (const [at, rec] of [...missing]) if ((cutShort || at !== rec.path) && (await this.notTakenAway(rec, at))) for (const all of [missing, found]) all.delete(at);

		const asksAbout = (moved: ReadonlySet<string>) => {
			const left = [...missing].flatMap(([at, rec]) => (moved.has(at) ? [] : [rec]));
			// All of the vault, however few files it has. (Not a single one: that is a delete like any. Nor where most of it was moved.)
			const emptied = !there && left.length > 1 && left.length > Math.max(moved.size, other.length);
			const now = () => new Map([...found].map(([at, what]) => [at, moved.has(at) ? 'there' : what]));
			const ask = emptied || this.manyAtOnce(left) ? () => true : this.emptiedByAnother(now(), known);
			return { emptied, some: [...missing].filter(([at]) => ask(at)) };
		};
		// (Few by themselves, they needn't be looked for elsewhere, which may take reading some.)
		const { some: moved, sure } = await this.elsewhereFor(asksAbout(new Set()).some.length ? [...missing.values()] : [], entries, placeOf);
		const { emptied, some } = asksAbout(moved);
		// (What has something else in its place by now is no edit then, as in `noticeEmptied`.)
		if (emptied) await this.keepApart(other);
		const many = some.flatMap(([at, rec]) => (sure.has(at) ? [] : [rec]));
		const askNow = !this.byAnother.files.size || many.some(({ fileId }) => this.byHere.files.has(fileId));
		return { many, askNow, moved: new Set([...moved].map((at) => missing.get(at)!.fileId)) };
	}

	/** Whether this device only had a file after the first of the missing ones went: that it's here says nothing of them. */
	private cameSince(rec: TreeRecord): boolean {
		return this.cameBefore.has(rec.fileId) || (this.tree.addedAt(rec.fileId) ?? -Infinity) > this.firstWent();
	}

	/**
	 * As `cameSince`, and for one that came down shortly before Obsidian told of the first that another program deleted: it may have come after that
	 * went, as Obsidian finds those by looking at the disk now and then. (What is deleted in Obsidian it tells of at once.)
	 */
	private justCame(rec: TreeRecord): boolean {
		return this.cameSince(rec) || (this.cameDown.get(rec.fileId) ?? -Infinity) > (this.byAnother.since ?? Infinity) - GONE_LONGEST_MS;
	}

	private firstWent(): number {
		return Math.min(this.byHere.since ?? Infinity, this.byAnother.since ?? Infinity);
	}

	/** When files (ids) came down lately that this device didn't have. */
	private readonly cameDown = new Map<string, number>();

	/**
	 * Whether another program emptied the folder of a missing file, by the same rule as after a restart (`takenAway`).
	 * → KEY: what was deleted in Obsidian says nothing here, and is asked about by none of this. Nor does a file that is missing with
	 *   nothing told of it, unless one beside it was told of as another program's: a folder she deletes is gone before Obsidian tells.
	 * @param found - what became of each file, by where it was; is changed
	 * @param known - which file each is
	 */
	private emptiedByAnother(found: Map<string, Found>, known: ReadonlyMap<string, TreeRecord>): (path: string) => boolean {
		if (!this.byAnother.files.size) return () => false;
		const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
		const beside = new Set([...known].flatMap(([at, { fileId }]) => (this.byAnother.files.has(fileId) ? [folderOf(at)] : [])));
		const says = (at: string) => {
			const rec = known.get(at)!;
			if (this.byAnother.files.has(rec.fileId) || this.heldDeletes.has(rec.fileId)) return true;
			return !this.isTold(rec) && beside.has(folderOf(at));
		};
		for (const [at, now] of found) if (now === 'gone' && !says(at)) found.delete(at);
		const { folders } = takenAway(found);
		return (at) => says(at) && foldersOf(at).some((folder) => folders.has(folder));
	}

	private isRecent(when: number | undefined): boolean {
		return when !== undefined && this.clock().now() - when < GONE_TOGETHER_MS;
	}

	/** The missing files that are still to be counted, or wait for the end of their wave. (Not those that only pass: `isPassing`.) */
	private waitingFiles(): TreeRecord[] {
		return [...this.toldGone].flatMap(([fileId, { passing }]) => (passing ? [] : (this.recordOf(fileId) ?? [])));
	}

	/** What is on the disk again went missing for nothing: it's counted with no others. */
	private areBack(onDisk: { has(path: string): boolean }, placeOf: (rec: TreeRecord) => string): void {
		for (const [fileId, { at }] of this.goneLately) if (onDisk.has(at) && !this.tree.leftFile(fileId)) this.goneLately.delete(fileId);
		for (const fileId of this.judged.keys()) {
			const rec = this.tree.byFile(fileId);
			if (rec && onDisk.has(placeOf(rec))) this.judged.delete(fileId);
		}
	}

	/** These files were found missing just now: those that follow within a while are counted with them. */
	private countLately(recs: readonly TreeRecord[]): void {
		for (const [fileId, { when }] of this.goneLately) if (!this.isRecent(when)) this.goneLately.delete(fileId);
		for (const lately of [this.madeLately, this.cameDown]) for (const [key, when] of lately) if (!this.isRecent(when)) lately.delete(key);
		const placeOf = this.places();
		for (const rec of recs) this.goneLately.set(rec.fileId, { at: placeOf(rec), when: this.clock().now() });
	}

	/**
	 * Writes down the files whose delete is still to be counted or to go, or that there are none (`TOLD_GONE`), and the names that others have by now
	 * (`NAMES_LEFT`). Never throws.
	 * @param last - sync is stopping: with some still to be counted, also which files came since (`CAME_SINCE`)
	 */
	private async keepTold(last = false): Promise<void> {
		for (const fileId of this.judged.keys()) if (!this.recordOf(fileId)) this.judged.delete(fileId);
		const gone: KeptGone[] = [];
		for (const [fileId, by] of [...this.judged, ...[...this.toldGone].map(([fileId, { by }]): KeptGone => [fileId, by])]) {
			if (this.recordOf(fileId)) gone.push([fileId, by]);
			if (gone.length === KEPT_GONE) break;
		}
		const came = last && this.toldGone.size ? this.tree.all().filter((rec) => this.cameSince(rec)) : [];
		const kept = JSON.stringify(gone);
		const names = [...new Set([...this.nameWaits.keys(), ...this.namesUnseen])];
		const namesKept = JSON.stringify(names);
		if (kept === this.goneKept && namesKept === this.namesKept && !came.length) return;
		const hasNames = namesKept !== this.namesKept;
		[this.goneKept, this.keptGone, this.namesKept] = [kept, gone.length, namesKept];
		try {
			if (hasNames) await (names.length ? this.ports.store.set(NAMES_LEFT, names) : this.ports.store.delete(NAMES_LEFT));
			await (gone.length ? this.ports.store.set(TOLD_GONE, gone) : this.ports.store.delete(TOLD_GONE));
			if (came.length) await this.ports.store.set(CAME_SINCE, came.map((rec) => rec.fileId));
		} catch (e) {
			// REPORT: without it, a vault emptied just before Obsidian ended comes down again instead of being asked about.
			this.events.emit('error', { message: `Couldn't note which files were deleted here: ${e instanceof Error ? e.message : String(e)}` });
		}
	}

	/** What a synced file held may be in a new one, once it's gone or holds something else (`LatelyGone`). */
	private tellGone(path: string): void {
		const rec = this.gone && this.tree.get(path);
		if (rec) this.gone!.tell(rec);
	}

	/** Paths of vault events gathered behind a burst's first (see `BURST_MS`), in the order they came. */
	private readonly burst = new Set<string>();
	/** Ends the burst's gathering (null: no burst under way, so the next event goes at once). */
	private burstEnd: (() => void) | null = null;
	/** When the gathering under way began (for `BURST_MAX_MS`). */
	private burstSince = 0;

	/**
	 * A file changed or was deleted in the vault. Alone, it's looked at at once; in a burst, the first is, and the
	 * rest gather (see `BURST_MS`). Anything else queued meanwhile (a rename, a pass, a read of the log) sends what
	 * gathered first, so nothing overtakes an event the vault reported before it.
	 */
	private vaultEvent(path: string): void {
		const now = this.clock().now();
		this.ctx.mayBe.changed();
		this.pollSooner();
		if (!this.burstEnd) {
			this.enqueue(() => this.lookingAtGone([path], () => this.lookOne(path)));
			this.burstSince = now;
		} else {
			this.burst.add(path);
			this.burstEnd();
			if (now - this.burstSince >= BURST_MAX_MS || this.burst.size >= LIMITS.commitBatch) {
				this.flushBurst();
				this.burstSince = now;
			}
		}
		this.burstEnd = this.clock().after(BURST_MS, () => {
			this.burstEnd = null;
			this.flushBurst();
		});
	}

	/**
	 * On a machine that counts its deletes (`Ctx.counted`), a synced file that's gone isn't deleted by the event that tells of it:
	 * `rm -rf` tells of its files one by one, and sent one by one the brake would never see how many they are. A pass
	 * counts them together once no more have come for a moment. So is one this machine left alone: a pass knows it's no delete
	 * (`forgetLeftAlone`). And so is a new file that may be the missing one, moved and written to (`mayBeMovedHere`).
	 * @param again - nothing happened to it: a file told to wait is only looked at once more. That never puts off a pass that is
	 *   coming: `flush` looks more often than the pass waits, and it would never come.
	 */
	private async leftToScan(path: string, again = false): Promise<boolean> {
		if (!this.ctx.counted) return false;
		let stat: Stat | null;
		try {
			stat = await this.ports.fs.stat(path);
		} catch {
			// RECOVER: its own look fails the same way, and says so.
			return false;
		}
		if (this.tree.get(path) ? stat : !stat || !(await this.mayBeMovedHere({ path, ...stat }))) return false;
		if (again && this.deletesTimer) return true;
		this.deletesTimer?.();
		this.deletesTimer = this.clock().after(LIMITS.agentQuietMs, () => {
			this.deletesTimer = null;
			if (this.started) this.queuePass();
		});
		return true;
	}

	/**
	 * Queues what a burst gathered (nothing when it gathered nothing): with one that is queued already and hasn't begun, when nothing was queued behind it
	 * that must be done before (`queueTask`). Files that are written to all the time have one look then, not one for each time that they were told of.
	 */
	private flushBurst(): void {
		if (!this.burst.size) return;
		const paths = [...this.burst];
		this.burst.clear();
		const same = this.burstQueued;
		if (same && same.size + paths.length <= LIMITS.commitBatch) {
			for (const path of paths) same.add(path);
			return;
		}
		const gathered = new Set(paths);
		// (Also when the disk won't say what is there: then a pass finds out, and by itself.)
		this.queueTask(() => {
			if (this.burstQueued === gathered) this.burstQueued = null;
			const all = [...gathered];
			return this.lookingAtGone(all, () => this.lookBurst(all));
		}, this.api.forAgent);
		this.burstQueued = gathered;
	}

	/** The first file that Obsidian tells of after a while: it doesn't wait for a burst. */
	private async lookOne(path: string): Promise<void> {
		if ((await this.tookNames([path])).size) return;
		await this.lanesFirst([path]);
		if (!(await this.leftToScan(path))) await this.look(path);
	}

	/** Before new files are looked at: what is missing in lanes goes first, with an older server (`inOldLanes`). */
	private async lanesFirst(paths: readonly string[]): Promise<void> {
		if (paths.every((path) => this.tree.concerns(path))) return;
		const { go } = await this.goFirst(await this.inOldLanes());
		if (go.length) await this.lookingAtGone(go, () => this.lookBurst(go));
	}

	/**
	 * The files of a burst: new ones go up in batches (`sendNewFiles`), the rest are looked at several at once
	 * (`lookAll`). Stopped by the server's request limit, the rest wait for the next pass, which finds them.
	 * `again`: see `leftToScan`.
	 */
	private async lookBurst(paths: string[], again = false): Promise<void> {
		const files: { path: string; size: number; mtime: number }[] = [];
		// (Files missing in lanes, and those left with a repository, go up without a read of their own before each: `lookAll` and `sendNewFiles` have one.)
		if (this.newsPutOff && (this.toldGone.size || this.leftWithGit.size)) await this.pullBetween();
		const took = await this.tookNames(paths);
		await this.lanesFirst(paths);
		for (const path of paths) {
			if (took.has(path) || (await this.leftToScan(path, again))) continue;
			if (this.leftWithGit.size) await this.settleLeft(path);
			// On an agent's machine one that can't be looked at doesn't hold up the others: its own look, below, says why.
			const stat = await this.ports.fs.stat(path).catch((e: unknown) => {
				if (!this.api.forAgent) throw e;
				return null;
			});
			files.push({ path, size: stat?.size ?? 0, mtime: stat?.mtime ?? 0 });
		}
		const going = this.newFilesMayGo(files);
		// What went goes first: whether a new file is one of those is for the server to say too.
		const left = this.api.forAgent ? [] : going.filter((f) => !f.mtime && this.tree.concerns(f.path));
		if (left.length && !(await this.lookAll(left, (result) => result.code === 'rate-limited'))) return;
		const { sent, limited } = await this.sendNewFiles(
			going.filter((f) => f.mtime > 0),
			() => {}
		);
		if (limited) {
			this.stoppedBy('rate-limited');
			this.events.emit('error', { message: limited.error.message, path: limited.path });
			this.progressOf.failed.set(limited.path, limited.error.message);
			return;
		}
		await this.lookAll(
			going.filter((f) => !sent.has(f.path) && !left.includes(f)),
			(result) => result.code === 'rate-limited'
		);
	}

	/** The server's release, from its welcome (null until then, and from servers before 0.1.17). */
	serverVersion: string | null = null;

	/** This person's sync colour, as the setting holds it now (null: none to send). */
	private color: string | null = null;

	/**
	 * The person's sync colour setting changed: the server gets it now when connected, otherwise at the next
	 * connect, and the cursors in their open notes change colour at once.
	 */
	setColor(color: string): void {
		if (color === this.color) return;
		this.color = color;
		this.sendColor();
		if (/^#[0-9a-fA-F]{6}$/.test(color)) this.notes.setPresence({ ...this.notes.presenceNow, color });
	}

	/**
	 * Sends the sync colour to a server that keeps it (each welcome, and each change): the server writes only a
	 * colour that differs, so sending on every connect costs a request, not a write. A setting that isn't
	 * `#rrggbb` (a hand-edited settings file) isn't sent: the server would refuse it.
	 */
	private sendColor(): void {
		const color = this.color;
		const serverKeepsColors = !!this.serverVersion && !olderVersion(this.serverVersion, PERSON_COLOR_SERVER);
		// An agent's colour is its workspace's, never its person's.
		if (this.api.forAgent) return;
		if (!color || !/^#[0-9a-fA-F]{6}$/.test(color) || !this.conn.connected || !serverKeepsColors) return;
		this.api.setColor(color).catch((e: unknown) => {
			// REPORT: others keep seeing the colour worked out from the id; the next connect sends it again.
			if (!transient(e)) this.events.emit('error', { message: `sending the sync colour: ${e instanceof Error ? e.message : String(e)}` });
		});
	}

	/**
	 * A folder renamed in the vault: one commit moves the person's Private marks on it (the `folder` op, first) and
	 * renames the synced files inside, so they never sit outside their mark. Commits past the batch limit follow
	 * at once; a file not in them yet only loosens after the 30-second wait. Files whose own rename event comes
	 * later find themselves already moved (see `fileRenamed`).
	 *
	 * The move is written down first (`folder-moves` in the store) and crossed off once the server has it. Made
	 * offline, or when the commit fails, it's sent again at the start of the next pass, before the scan uploads
	 * anything at the new place, so the files there arrive already covered by their mark.
	 */
	folderRenamed(from: string, to: string): void {
		this.trace('local', { op: 'folder-renamed', path: from, to });
		if (this.started) this.ctx.madeEmpty.moved(`${from}/`, `${to}/`);
		this.ctx.asPut.moved(`${from}/`, `${to}/`);
		if (this.started) this.madeHere.moved(`${from}/`, `${to}/`);
		if (this.api.forAgent) return this.enqueueMove(`${from}/`, `${to}/`, () => this.moveFolderHere(from, to));
		this.enqueueMove(`${from}/`, `${to}/`, async ({ key, read }) => {
			// Earlier ones first, now that there may be a connection: what they moved is still known by its old name.
			await this.resendFolderMoves().catch((e: unknown) => {
				// RECOVER: still none. This one is written down after them, and they all go at the next pass.
				if (!transient(e)) throw e;
			});
			const earlier = await this.folderMoves();
			await this.oweMoves([...earlier, { from, to, key, read }]);
			const prefix = from + '/';
			for (const [path, { repo }] of [...this.leftWithGit]) {
				if (path.startsWith(prefix)) await this.leftMoved(path, to + path.slice(from.length), within(repo, from) ? to + repo.slice(from.length) : undefined);
			}
			// `rec` null: a file this device doesn't keep, renamed on the server only. So is one that came down late (`wentAlong`).
			const moves: { fileId: string; version: number; rec: TreeRecord | null; to: string }[] = [];
			const later = this.moving.filter((m) => !m.begun);
			let late = false;
			for (const rec of this.tree.all()) {
				if (!rec.path.startsWith(prefix) || this.tree.leftFile(rec.fileId)) continue;
				const dest = to + rec.path.slice(from.length);
				if (!this.movesAsIs(rec, dest)) continue;
				const went = await this.wentAlong(rec, dest, later);
				if (went === 'apart') continue;
				late ||= went === 'late';
				if (went === 'along') await this.leaveOther(rec, dest);
				moves.push({ fileId: rec.fileId, version: rec.placeholder?.version ?? rec.version, rec: went === 'late' ? null : rec, to: dest });
			}
			// Placeholders move here first, written down (see movePlaceholderHere): offline, the scan mustn't take
			// them for deleted files and new ones.
			await this.movePlaceholdersHere(moves.flatMap((m) => (m.rec?.placeholder ? [{ rec: m.rec, to: m.to }] : [])), { read });
			// This device's choices move with the folder, and so do the files it doesn't keep: they aren't on this
			// disk, but leaving them on the server at the old place would split the folder for everyone else.
			// An exact folder moves with its files, as on the server.
			await this.exactFolderMoved(from, to);
			const skipsHere = this.modes.some((m) => m.mode === 'skip' && (within(m.path, from) || within(from, m.path)));
			await this.modesMoved(from, to);
			/** The files not kept here couldn't be listed: the move stays written down, and the next pass moves them. */
			let unkeptLeft = false;
			if (skipsHere) {
				const listed = await this.api.snapshot([from]).catch(() => null);
				unkeptLeft = !listed;
				for (const file of listed?.files ?? []) {
					if (file.deleted || !file.path.startsWith(prefix) || this.tree.byFile(file.fileId) || this.tree.leftFile(file.fileId)) continue;
					const dest = to + file.path.slice(from.length);
					moves.push({ fileId: file.fileId, version: file.version, rec: null, to: dest });
				}
			}
			// Servers before 0.1.23 don't know the op and would refuse the whole commit.
			const marks = !this.serverVersion || !olderVersion(this.serverVersion, '0.1.23');
			const first: CommitOp[] = marks ? [{ op: 'folder', from, to, ...asMade({ read }) }] : [];
			// Nothing to send then, now or later.
			if (!marks) await this.forgetFolderMove(from, to);
			// Files deleted here have names in it on the server still: they go first (`freeNames`). Or they are in this folder there: they go along.
			if (marks && this.tree.allLeft().some((rec) => within(rec.path, to) || within(rec.path, from))) {
				await this.resendFolderMoves();
				await this.resendPlaceholderMoves();
				for (const m of moves) if (m.rec && !(await this.isGone(m.to))) await this.syncPath(m.to);
				return late;
			}
			for (let i = 0; i === 0 || i < moves.length; ) {
				const lead = i === 0 ? first : [];
				const batch = moves.slice(i, i + LIMITS.commitBatch - lead.length);
				i += Math.max(batch.length, 1);
				const ops: CommitOp[] = [...lead, ...batch.map((m) => ({ op: 'rename' as const, fileId: m.fileId, to: m.to, base: m.version, ...asMade({ read }) }))];
				if (!ops.length) break;
				const results = await this.api.commit(ops);
				// Only once all of it went: cut off in between, the next pass sends the rest (`resendFolderMoves`).
				if (i >= moves.length && !unkeptLeft && !earlier.length) await this.forgetFolderMove(from, to);
				const renamed = results.slice(lead.length);
				const sent = new Set<string>();
				for (const [j, result] of renamed.entries()) {
					const { rec, to: dest } = batch[j];
					if (!rec) continue;
					if (!result.ok) {
						if (result.code === 'conflict') await this.sendRename(rec, dest, { read });
						continue;
					}
					// The record as moved here already (a placeholder's, by movePlaceholdersHere), now on the server too.
					await this.tree.set(movedRecord({ ...(this.tree.byFile(rec.fileId) ?? rec), path: rec.path }, dest, result.version));
					if (rec.placeholder) sent.add(rec.fileId);
				}
				if (sent.size) await this.keepPlaceholderMoves((await this.placeholderMoves()).filter((x) => !sent.has(x.fileId)));
			}
			// (One that isn't there was deleted there. What told of that sees to it, or the next scan, which counts first.)
			for (const m of moves) if (m.rec && (m.rec.placeholder || !(await this.isGone(m.to)))) await this.syncPath(m.to);
			return late;
		});
	}

	/**
	 * @description Whether a file known in a folder that was renamed here went along with it, by what is on the disk now.
	 * → KEY: that nothing is at the new name is no delete. Files still come down into a folder at its old name when it's renamed; taken for
	 *   deleted, each went for everybody and then up again as a new file, without its history: in a first sync, all that was still to come.
	 * → KEY: a late one is never moved here by hand. The server is told where it goes, and the log then moves it here as if somebody else had:
	 *   refused, or cut off in between, it is where the vault has it.
	 * @param dest - where the folder's move puts it
	 * @param later - the moves after that one
	 * @returns `along`: it did, or was deleted since. `late`: it's still at the old name. `apart`: the folder's move isn't its own, as it went on
	 *   from the old name by one of `later`, or as another file has its new name.
	 */
	private async wentAlong(rec: TreeRecord, dest: string, later: readonly OwedRename[]): Promise<'along' | 'late' | 'apart'> {
		// (RECOVER: one that can't be looked at isn't known to be there.)
		const here = await this.ports.fs.stat(rec.path).catch(() => null);
		const last = movedBy(later, dest);
		if (!here) {
			// (By its size and time: a new file may have been made at the old name and moved on from there, and this one deleted.)
			const own = movedBy(later, rec.path);
			const there = own === rec.path || own === last ? null : await this.ports.fs.stat(own).catch(() => null);
			return there && sameStat(there, rec) && (await this.isGone(last)) ? 'apart' : 'along';
		}
		if (!(await this.isGone(last))) {
			const there = await this.ports.fs.stat(last).catch(() => null);
			return there && sameStat(here, rec) && !sameStat(there, rec) ? 'apart' : 'along';
		}
		// Known to be missing, and what is at its old name is something else: a new file with the name it had.
		const missing = this.toldGone.has(rec.fileId) || this.judged.has(rec.fileId) || this.isWanted(rec) || this.heldDeletes.has(rec.fileId);
		return missing && !(await this.stillAsSynced(rec)) ? 'along' : 'late';
	}

	/**
	 * @description A file was moved to where this device knows another one, and that isn't there: it was deleted here, as Obsidian moves nothing onto a
	 *   file. Not so when it's there as it was last synced.
	 * @param rec - the one that was moved, when it's known
	 */
	private async leaveOther(rec: TreeRecord | undefined, at: string): Promise<void> {
		const there = this.tree.get(at);
		if (!there || there.fileId === rec?.fileId || this.nowAt(there) !== at || !this.mayLeave(there) || (await this.isItself(there))) return;
		this.leave(there);
		await this.tree.keepLeft(there.fileId);
	}

	/**
	 * @description What the moves that wait say of files deleted here, where nothing else was written down: Obsidian ended in that moment, or they were
	 *   made with an Oxidian that kept no `TreeRecord.deletedHere`. A file is deleted when another was moved onto it after it had moved itself, when it
	 *   isn't where it was moved to and its old name has something else, or when what is at its name was moved there.
	 * → KEY: never where what lies there may be the file itself, written into since: a move may have been written down twice, and one that came down
	 *   into a folder as that was renamed lies at its old name (`wentAlong`). What can't be told is read as an edit, as ever: nothing goes then.
	 * → NOTE: so is a new file at the name of a deleted one, with no move that says otherwise.
	 */
	private async noticeLeft(): Promise<void> {
		const owed = this.owedNow;
		if (!owed.length || this.api.forAgent || owed.some((m) => (m.tries ?? 0) >= MOVE_TRIES)) return;
		const leave = async (rec: TreeRecord) => {
			this.leave(rec);
			await this.tree.keepLeft(rec.fileId);
		};
		const mayBe = async (rec: TreeRecord, at: string) => (await this.isItself(rec, at)) || (await this.mayHoldTextOf(rec, at));
		const files = new Set(owed.flatMap((m) => (m.file ? [m.from] : [])));
		const folders = owed.flatMap((m) => (m.file ? [] : [`${m.from}/`]));
		for (const rec of this.tree.all()) {
			// (Only one that a move starts from: the rest are most of the vault.)
			if (rec.placeholder || this.tree.leftFile(rec.fileId) || !(files.has(rec.path) || folders.some((folder) => rec.path.startsWith(folder))) || !this.mayLeave(rec)) continue;
			const at = movedBy(owed, rec.path);
			const gone = await this.isGone(at);
			if (overtaken(owed, rec.path) && (gone || !(await mayBe(rec, at)))) await leave(rec);
			else if (!gone) await this.leaveOther(rec, at);
			else if (!(await this.mayBeGone(rec.path)) && !(await mayBe(rec, rec.path))) await leave(rec);
		}
	}

	/**
	 * Whether a known file lies at `at` as it was last recorded: with its size, its time and what it held. Or, of one that was deleted here, with
	 * the size and time it had then: written into since it was last synced, that is all that says so.
	 * → KEY: never an empty one by what it holds alone: a new note is as empty as the one that was deleted, and would be that one from then on,
	 *   whatever is written into it. Nor by size and time alone where what it held is known: files that a program makes in one go may have those in
	 *   common. But one that was deleted here, or that the person is asked about, is itself with the same text: from a backup, or File recovery.
	 */
	private async isItself(rec: TreeRecord, at = rec.path): Promise<boolean> {
		const { fs } = this.ports;
		try {
			const stat = await fs.stat(at);
			const was = rec.deletedHere?.was;
			if (stat && was && !sameStat(was, rec) && sameStat(stat, was)) return true;
			const byText = !rec.placeholder && rec.size > 0 && stat?.size === rec.size && (!!rec.deletedHere || this.heldDeletes.has(rec.fileId));
			if (!byText && !sameStat(stat, rec)) return false;
			if (rec.kind === 'note') return (await textHash(await fs.readText(at))) === rec.hash;
			return !!rec.placeholder || (await this.diskHashIs(at, rec.hash));
		} catch {
			// RECOVER: one that can't be looked at isn't known to be it.
			return false;
		}
	}

	/** Moves whose turn hadn't come when Obsidian ended (`MOVE_COMING`): written down after those the server hasn't had yet, they go with them. */
	private async movesUnheard(): Promise<void> {
		const since = new Set(this.moving.map((m) => m.key));
		for (const key of (await this.ports.store.keys(MOVE_COMING)).filter((k) => !since.has(k)).sort()) {
			const { from, to, file, read } = (await this.ports.store.get<OwedRename>(key))!;
			const owed = await this.folderMoves();
			const last = owed.at(-1);
			// Its turn had just come. (Older versions kept no key with it: then it's the last one.)
			const there = owed.some((m) => m.key === key) || (!!last && !last.key && last.file === file && last.from === from && last.to === to);
			const rec = this.tree.get(from);
			// (A stand-in's record goes along at once, as in its turn. Left to the scan it's known by its size and time alone, and so is one just like it
			// that was deleted: then the wrong one of the two went.)
			if (file && rec?.placeholder && this.movesAsIs(rec, to)) await this.movePlaceholderHere(rec, to, { read });
			else if (file && !there) await this.oweRename(from, to, key, { read });
			else if (!there) {
				await this.oweMoves([...owed, { from, to, key, read }]);
				await this.exactFolderMoved(from, to);
				await this.modesMoved(from, to);
			}
			await this.ports.store.delete(key);
		}
	}

	/** This device's choices of what it keeps move with a folder. */
	private async modesMoved(from: string, to: string): Promise<void> {
		const moved = this.modes.map((m) => (within(m.path, from) ? { ...m, path: to + m.path.slice(from.length) } : m));
		if (moved.every((m, i) => m === this.modes[i])) return;
		this.modes = moved;
		await this.ports.store.set(DEVICE_MODES, this.modes);
	}

	// ── An agent's moves (see owed-moves.ts) ──

	/**
	 * A folder moved on an agent's machine. The vault may hold more of it than this machine does, down to one file of thousands:
	 * the folder moves there once nothing else would go along, or that is allowed (`FlushOptions.allowMoves`).
	 */
	private async moveFolderHere(from: string, to: string): Promise<boolean> {
		const inside = this.tree.all().flatMap((rec) => (rec.path.startsWith(`${from}/`) ? [{ rec, to: to + rec.path.slice(from.length) }] : []));
		const later = this.moving.filter((m) => !m.begun);
		const list: typeof inside = [];
		const late: typeof inside = [];
		for (const m of inside) {
			if (!this.movesAsIs(m.rec, m.to) || this.tree.get(m.to)) continue;
			const went = await this.wentAlong(m.rec, m.to, later);
			if (went !== 'apart') (went === 'late' ? late : list).push(m);
		}
		// (Held with nothing of the vault's in it, it would ask about a folder that only has the same name there.)
		if (list.length) await this.owed.folderMoved(from, to);
		await this.moveHere(list);
		await this.gone!.moved(from, to);
		await this.modesMoved(from, to);
		await this.sendOwed();
		// (Those that came down late, as on a person's device. Where the folder's move is held, they stay in it.)
		const goes = late.length > 0 && !this.owed.heldFolders().some((f) => f.to === to);
		if (goes)
			for (let i = 0; i < late.length; i += LIMITS.commitBatch)
				await this.renamed(late.slice(i, i + LIMITS.commitBatch).map(({ rec, to: dest }) => ({ op: 'rename' as const, fileId: rec.fileId, to: dest, base: rec.version })));
		for (const m of inside) if (!(await this.isGone(m.to))) await this.syncPath(m.to);
		return goes;
	}

	/** Files moved on an agent's machine: written down as owed, then their records move. */
	private async moveHere(list: readonly { rec: TreeRecord; to: string }[]): Promise<void> {
		if (!list.length) return;
		await this.owed.add(list.map(({ rec }) => rec));
		// Its own time and size (see movedRecord): a write since the move is then read as one.
		for (const { rec, to } of list) {
			await this.tree.set({ ...rec, path: to });
			// → KEY: what went up from there a moment ago as a new file isn't what is there now. Taken for that, this one would be deleted in the vault
			//   once another file like it goes missing, and that one would take its place.
			await this.gone!.others(to);
		}
	}

	/** The files whose move the vault doesn't have, with their records. */
	private movesOwed(): { move: OwedMove; rec: TreeRecord }[] {
		return this.owed.all().flatMap((move) => {
			const rec = this.tree.byFile(move.fileId);
			return rec && rec.path !== move.from ? [{ move, rec }] : [];
		});
	}

	private claimInTheWay(move: OwedMove, rec: TreeRecord): Claim | null {
		return this.leaving.claimOn(rec.path) ?? this.leaving.claimOn(move.from);
	}

	/**
	 * @description Sends the moves the vault doesn't have, those refused before too: what was in the way may be gone. Before every
	 *   scan, so a file is never looked at as new where it was moved to.
	 * @throws a transient failure: they stay written down
	 */
	private async sendOwed(): Promise<void> {
		if (this.owed.empty) return;
		const givenUp = await this.movesGivenUp();
		await this.sendFolderMoves(givenUp);
		const going = this.movesOwed();
		// Gone here, or back where the vault has it: nothing to send.
		const ids = new Set(going.map(({ move }) => move.fileId));
		await this.owed.settle(this.owed.all().flatMap((m) => (ids.has(m.fileId) ? [] : [m.fileId])));
		const ready = going.filter(({ move, rec }) => !givenUp.has(move.fileId) && !this.owed.withFolder(move, rec.path) && !(move.code === 'claimed' && this.claimInTheWay(move, rec)));
		for (let i = 0; i < ready.length; i += LIMITS.commitBatch) {
			const batch = ready.slice(i, i + LIMITS.commitBatch);
			const answers = await this.renamed(batch.map(({ rec }) => ({ op: 'rename' as const, fileId: rec.fileId, to: rec.path, base: rec.placeholder?.version ?? rec.version })));
			await this.movesAnswered(batch, answers);
		}
		for (const path of this.leaving.cleared()) this.ctx.again(path);
	}

	/**
	 * The files whose move was refused or held, and whose copy here is gone since. Their move isn't tried again: taken after all, it
	 * would make the missing copy a delete. (So too where that can't be told: a folder that is a link now is taken away with it.)
	 */
	private async movesGivenUp(): Promise<ReadonlySet<string>> {
		const gone = new Set<string>();
		for (const { move, rec } of this.movesOwed()) if ((move.code !== null || this.owed.withFolder(move, rec.path)) && (await this.mayBeGone(rec.path))) gone.add(move.fileId);
		return gone;
	}

	/**
	 * @description Of files missing here, those whose move the vault doesn't have are no delete: the vault has each where it was, and
	 *   whoever removed the copy here was told so. The move is over, and the file comes down again where the vault has it.
	 * @returns the others
	 */
	private async endMoves(missing: TreeRecord[]): Promise<TreeRecord[]> {
		const over = missing.filter((rec) => this.owed.has(rec.fileId));
		if (!over.length) return missing;
		const ids = new Set(over.map((rec) => rec.fileId));
		const moves = this.owed.all().filter((move) => ids.has(move.fileId));
		// → KEY: listed before the records go, as in `takeBack`: killed in between, they're fetched all the same.
		await this.listToFetch(moves.map(({ fileId, from }) => ({ fileId, path: from })));
		// A folder none of whose files are here any more is where it was, and what this machine keeps of it too. (Its move is dropped
		// by `sendFolderMoves`.)
		const folders = this.owed.heldFolders().filter((folder) => this.movesOwed().every(({ move, rec }) => ids.has(move.fileId) || !within(rec.path, folder.to)));
		for (const { from, to } of folders) if (!this.modes.some((m) => m.path === from)) await this.modesMoved(to, from);
		const done: string[] = [];
		for (const rec of over) {
			try {
				// (An edit that never went was in that copy, and is in the document alone now.)
				if (rec.kind === 'note' && this.ctx.notTaken(rec.fileId)) await this.saveUnsaved(rec.path, await this.notes.text(rec.fileId));
			} catch (e) {
				// REPORT: everything about it stays as it is, and the next pass tries again.
				this.fileFailed(rec.path, e);
				continue;
			}
			this.leaving.release(rec.path);
			await this.forget(rec);
			done.push(rec.fileId);
		}
		await this.owed.settle(done);
		return missing.filter((rec) => !ids.has(rec.fileId));
	}

	/** Renames in one request; when one of them is so wrong that the server refuses them all, one at a time. */
	private async renamed(ops: CommitOp[]): Promise<CommitResult[]> {
		try {
			return await this.api.commit(ops);
		} catch (e) {
			if (!(e instanceof SyncError) || transient(e)) throw e;
			if (ops.length === 1) return [{ ok: false, code: e.code }];
		}
		const answers: CommitResult[] = [];
		for (const op of ops) answers.push(...(await this.renamed([op])));
		return answers;
	}

	/** What the server said to moves: taken, they're over; refused, they stay owed, and each refusal is told once. */
	private async movesAnswered(moves: readonly { move: OwedMove; rec: TreeRecord }[], answers: readonly CommitResult[]): Promise<void> {
		const done: string[] = [];
		const refused: (Partial<OwedMove> & { fileId: string })[] = [];
		const told: (() => void)[] = [];
		for (const [i, { move, rec }] of moves.entries()) {
			const answer = answers[i];
			if (answer.ok) {
				await this.tree.set(movedRecord(rec, rec.path, answer.version));
				done.push(move.fileId);
				continue;
			}
			// Changed there meanwhile: moved as it is now, and then the change comes to where it went.
			const code = answer.code === 'conflict' ? await this.sendRename({ ...rec, path: move.from }, rec.path, {}) : answer.code;
			if (code === null) {
				this.ctx.again(rec.path);
				done.push(move.fileId);
				continue;
			}
			// → GOTCHA: with `claimed`, what the answer carries is the claim in the way, never a file.
			const claim = answer.code === 'claimed' ? (answer.current as unknown as Claim | undefined) : undefined;
			refused.push({ fileId: move.fileId, code, ...whyNotMoved(code, { from: move.from, to: rec.path, readOnly: this.readOnly.has(move.fileId) }, claim, this.ports.hidden?.()) });
			if (claim) told.push(() => this.leaving.refusedByClaim(rec.path, claim));
			else if (code !== move.code && code !== 'claimed') told.push(() => this.events.emit('refused', { path: rec.path, code }));
		}
		await this.owed.settle(done);
		await this.owed.update(refused);
		// (Once it's written down as a move: told of a file, it would be taken for one this workspace may only read.)
		for (const tell of told) tell();
	}

	/**
	 * Settles the folders moved here: one with nothing in the vault that isn't on this machine goes as its files do, one by one;
	 * any other waits, or takes the rest along when that is allowed.
	 * @param givenUp - `movesGivenUp`: a folder with nothing else in it goes nowhere (`endMoves`)
	 */
	private async sendFolderMoves(givenUp: ReadonlySet<string>): Promise<void> {
		for (const folder of this.owed.heldFolders()) {
			const inside = this.movesOwed().filter(({ move, rec }) => within(rec.path, folder.to) && within(move.from, folder.from));
			// Moved back while nothing looked, file by file.
			if (!inside.length) {
				await this.owed.folderGoes(folder);
				continue;
			}
			if (inside.every(({ move }) => givenUp.has(move.fileId))) continue;
			let others = await this.otherFilesIn(folder.from);
			if (others.length && this.movesAllowed) {
				const answers: CommitResult[] = [];
				for (let i = 0; i < others.length; i += LIMITS.commitBatch)
					answers.push(...(await this.renamed(others.slice(i, i + LIMITS.commitBatch).map((f) => ({ op: 'rename' as const, fileId: f.fileId, to: folder.to + f.path.slice(folder.from.length), base: f.version })))));
				// Changed there meanwhile, or in a folder someone works in: the folder waits for those. What this workspace may not
				// move at all stays where it is.
				const refused = answers.flatMap((answer, i) => (answer.ok ? [] : [{ file: others[i], code: answer.code }]));
				const waits = refused.filter(({ code }) => code === 'conflict' || code === 'claimed');
				const stays = refused.filter((r) => !waits.includes(r));
				if (stays.length) this.events.emit('error', { message: `${stays.length} files that aren't on this machine stay in "${folder.from}" in the vault: ${ERROR_MESSAGES[stays[0].code]}` });
				others = waits.map(({ file }) => file);
			}
			if (!others.length) await this.owed.folderGoes(folder);
			else if (await this.owed.countOthers(folder, others.length)) this.events.emit('move-held', { from: folder.from, to: folder.to, others: others.length });
		}
	}

	/** The files the vault has in a folder that this machine doesn't. */
	private async otherFilesIn(folder: string): Promise<FileMeta[]> {
		const { files } = await this.api.snapshot([folder]);
		return files.filter((f) => !f.deleted && f.path.startsWith(`${folder}/`) && !this.tree.byFile(f.fileId));
	}

	/**
	 * Whether a file went where it is now with the whole repository it is in, whose folder was renamed: then it moves in the vault too,
	 * as with any folder. (Told of file by file, the first one that is asked about makes its new folder known as a repository.)
	 */
	private async movedWithRepo(rec: TreeRecord, to: string): Promise<boolean> {
		const repo = this.ctx.gitRepos.find((folder) => folder !== '' && within(rec.path, folder));
		return repo !== undefined && !(await this.ports.fs.isRepo(repo)) && (await this.inRepository(to)) && this.movesAsIs(rec, to, { ...this.ctx, gitRepos: [] });
	}

	/** Whether a file moved to `to` can keep its id there: a place that syncs, and as the same kind of file. */
	private movesAsIs(rec: TreeRecord, to: string, by: PathScope = this.ctx): boolean {
		const target = classify(by, to);
		if (!syncs(target)) return false;
		if ((target === 'note') === (rec.kind === 'note')) return true;
		// A `.md` an exact folder keeps whole stays the file it is, with its history, within it and out of it.
		return target === 'note' && classify(by, rec.path) === 'note' && (this.ctx.isExact(rec.path) || this.ctx.isExact(to));
	}

	/**
	 * `movesAsIs`, and the server takes it. A note that is edited live can't go into a folder that keeps exact files: found there while nothing
	 * looked, it's a new file, and the note is deleted. Sent as a move, it would be refused each time, and the note stay in the vault for good.
	 */
	private maySendMove(rec: TreeRecord, to: string): boolean {
		return this.movesAsIs(rec, to) && !(rec.kind === 'note' && this.ctx.isExact(to) && !this.ctx.isExact(rec.path));
	}

	private async exactFolderMoved(from: string, to: string): Promise<void> {
		const exact = this.foldersNow.exact.map((f) => (within(f, from) ? to + f.slice(from.length) : f));
		if (exact.every((f, i) => f === this.foldersNow.exact[i])) return;
		this.foldersNow = { ...this.foldersNow, exact };
		await this.ports.store.set(EXACT_FOLDERS, exact);
	}

	private async folderMoves(): Promise<OwedRename[]> {
		return (await this.ports.store.get<OwedRename[]>(FOLDER_MOVES)) ?? [];
	}

	private async forgetFolderMove(from: string, to: string): Promise<void> {
		const left = (await this.folderMoves()).filter((m) => m.from !== from || m.to !== to);
		await this.oweMoves(left);
	}

	private async oweMoves(moves: OwedRename[]): Promise<void> {
		this.owedNow = moves;
		await this.ports.store.set(FOLDER_MOVES, moves);
	}

	/**
	 * @description Whether the file known by `path` went elsewhere by moves made here that the server hasn't had yet: its record stays
	 *   behind until then, and what is at `path` meanwhile is another file. Read in for the one that left, a new note emptied it for everybody.
	 */
	private movedAway(path: string, moves?: readonly OwedRename[]): boolean {
		const rec = this.tree.get(path);
		// (Of a name that differs in letter case alone it's the same file, on Windows and macOS.)
		return !!rec && this.nowAt(rec, moves)?.toLowerCase() !== path.toLowerCase();
	}

	/**
	 * Where a file this device knows is on the disk: where such moves brought it. Null: nowhere, it was deleted here (`TreeRecord.deletedHere`),
	 * whatever is at the path of its record by now.
	 * → KEY: for whatever asks the disk whether a known file is there. At the path of its record there is nothing any more, or another file.
	 */
	private nowAt(rec: TreeRecord, moves?: readonly OwedRename[]): string | null {
		if (this.tree.leftFile(rec.fileId)) return null;
		if (this.api.forAgent || rec.placeholder) return rec.path;
		return moves ? movedBy(moves, rec.path) : movedBy(this.moving, movedBy(this.owedNow, rec.path));
	}

	/** How the moves came about that wait and take along what is at a path. */
	private madeBy(path: string): Made[] {
		const by: Made[] = [];
		for (const m of [...this.owedNow, ...this.moving]) {
			const to = movedOnce(path, m);
			if (to !== path) by.push(m);
			path = to;
		}
		return by;
	}

	/** `nowAt`, and for one that was deleted here a path in its folder that no file has. */
	private placeOf(rec: TreeRecord): string {
		return this.nowAt(rec) ?? `${rec.path}\0`;
	}

	/** `placeOf` for a round over many files: the moves are gathered once. Never kept over an `await`, as moves come and go meanwhile. */
	private places(): (rec: TreeRecord) => string {
		const at = movedByAll([...this.owedNow, ...this.moving]);
		return (rec) => (this.tree.leftFile(rec.fileId) ? `${rec.path}\0` : this.api.forAgent || rec.placeholder ? rec.path : at(rec.path));
	}

	/** What is known of a file, be it here or deleted here (`TreeRecord.deletedHere`). */
	private recordOf(fileId: string): TreeRecord | undefined {
		return this.tree.byFile(fileId) ?? this.tree.leftFile(fileId);
	}

	/** Known files by where they are now (`places`). Where one was moved to the place of another, it's the moved one that is there. */
	private byPlace(files: readonly TreeRecord[], placeOf = this.places()): Map<string, TreeRecord> {
		const out = new Map<string, TreeRecord>();
		for (const rec of files) {
			const at = placeOf(rec);
			if (at !== rec.path || !out.has(at)) out.set(at, rec);
		}
		return out;
	}

	/**
	 * Whether a known file isn't on the disk, as just listed. On a person's device not one whose move is still queued, which may be newer
	 * than the list: that decides. (But one that was missing before it is asked about still.)
	 * @param at - where it is now (`places`)
	 */
	private missingOn(onDisk: ReadonlySet<string>, rec: TreeRecord, at: string): boolean {
		if (this.tree.leftFile(rec.fileId)) return !this.isReplaced(rec, onDisk);
		return !onDisk.has(at) && (this.api.forAgent || !this.ctx.movingFrom(rec.path) || this.heldDeletes.has(rec.fileId));
	}

	/**
	 * Whether a file that was deleted here has a new one in its place by now, on the disk as just listed: nothing is missing there, so nobody is asked
	 * about it, and it's no sign that its folder was emptied. (Not so where a known file was given its name: that one was elsewhere before.)
	 */
	private isReplaced(rec: TreeRecord, onDisk: { has(path: string): boolean }): boolean {
		const place = this.tree.leftFile(rec.fileId)?.deletedHere?.place;
		return place !== undefined && onDisk.has(place) && !this.knownAt(place);
	}

	/** Whether something about `path` has to wait for such a move, or for one that brings a file there or takes what was there away: `then` is done after it. */
	private waitsForMove(path: string, key: string, then: () => Promise<unknown>): boolean {
		// (Not for one going up now: it is the one that asks. A new file where one was that moved on and was deleted would go along with that one's move.)
		const isBehind = (moving: readonly OwedRename[]) =>
			this.tree.get(path) ? this.movedAway(path, [...this.owedNow, ...moving]) : this.owedNow.some((m) => putAt(m, path) || movedOnce(path, m) !== path);
		const waits = isBehind(this.moving.filter((m) => !m.begun));
		if (!waits) return false;
		this.afterMoves.set(key, then);
		// REPORT: behind one that the server fails over it may be for long. (Said anew at each pass, as long as that is so.)
		const { unmoved } = this.progressOf;
		if (unmoved.size && !unmoved.has(path) && isBehind([])) unmoved.set(path, 'Waits until the server has the move of another file.');
		return true;
	}

	/** Moves went up, or were given up on: what waited for them is tried again (and waits on, where others are left). */
	private movesWent(): void {
		const waited = [...this.afterMoves.values()];
		this.afterMoves.clear();
		for (const then of waited) this.enqueue(async () => void (this.started && (await then())));
	}

	/**
	 * Folder moves the server hasn't had yet (made offline, or their commit failed), in order. Stops at the first
	 * that can't be sent (still offline): the scan can't upload anything then either.
	 * → KEY: with the files in it, as renames, and before the log is read. Left to the scan, a moved file is a new one and a deleted
	 *   one, and everybody had it twice whenever that delete didn't go: refused, as the file was edited elsewhere meanwhile; held by
	 *   the brake, for a large folder; or undone, where the folder was all that this device keeps (`emptied` in `scan`).
	 * @throws a transient failure: nothing is read, or looked at, until they are sent. (A server that fails over a move, and does
	 *   the rest, is waited for `MOVE_TRIES` times. Where that is a folder's, its files go as the scan finds them then, which is as new ones. A
	 *   file that was moved by itself waits with its move, which goes later, and so does whatever has to do with one of its names, a folder's
	 *   move too: nothing else does.)
	 */
	private async resendFolderMoves(): Promise<void> {
		const owed = await this.folderMoves();
		this.progressOf.unmoved.clear();
		if (!owed.length) return;
		this.owedNow = owed;
		try {
			// (Whatever else is left was given up on for now.)
			this.owedNow = movesHeld(await this.sendFolderMovesOwed(owed));
		} finally {
			this.movesWent();
		}
	}

	/** @returns those that stay, as the server fails over them, or over one that has to go before them */
	private async sendFolderMovesOwed(owed: readonly OwedRename[]): Promise<OwedRename[]> {
		if (this.serverVersion && olderVersion(this.serverVersion, '0.1.23')) return [];
		await this.freeNames(owed);
		await this.leaveFirst();
		/** They stay written down, in their order. */
		const stay: OwedRename[] = [];
		const hasToWait = (m: OwedRename) => stay.some((other) => areTied(other, m));
		const failed: { last?: SyncError; holds: boolean; times: number } = { holds: false, times: 0 };
		// (Those of files that go on since then are among them: `goesOn`.)
		for (let left: readonly OwedRename[] = await this.folderMoves(); left.length; ) {
			const m = left[0];
			let later: readonly OwedRename[] = left.slice(1);
			// (Those behind so many that failed aren't asked about, and so aren't given up on either.)
			if (failed.times >= MOVES_FAILED_MOST || hasToWait(m)) {
				stay.push(m);
				left = later;
				continue;
			}
			try {
				if (m.still !== undefined) await this.takeOtherName(m.still, movedBy(later, m.to));
				if (!m.file) await this.api.commit([{ op: 'folder', from: m.from, to: m.to, ...asMade(m) }]);
				const taken = await this.moveKept(m, later);
				if (m.unseen) await this.moveStandIns(m, later);
				if (!m.file) await this.moveUnkept(m, later);
				for (const { rec, to, passed } of taken) later = passed ? straightOn(rec, to, later, m) : await this.underOtherName(rec, to, later, m);
			} catch (e) {
				if (!transient(e)) {
					for (const other of left) if ((other.tries ?? 0) >= MOVE_TRIES || hasToWait(other)) stay.push(other);
					return stay;
				}
				if (!(e instanceof SyncError) || e.code !== 'server-error') throw e;
				const tries = Math.min((m.tries ?? 0) + 1, MOVE_TRIES + 1);
				Object.assign(failed, { last: e, holds: failed.holds || tries < MOVE_TRIES, times: failed.times + 1 });
				stay.push({ ...m, tries });
				if (tries <= MOVE_TRIES) await this.oweMoves([...stay, ...later]);
				// REPORT: once, as sync goes on without it.
				const message = `The server couldn't take that ${m.from} was moved to ${m.to}: ${e.message}`;
				if (tries === MOVE_TRIES) this.events.emit('error', { message, path: m.to });
				if (tries >= MOVE_TRIES && m.file) this.progressOf.unmoved.set(m.to, message);
				left = later;
				continue;
			}
			// Sent, refused or not: a refused one (a path the server won't mark) would be refused again.
			await this.oweMoves([...stay, ...later]);
			left = later;
		}
		if (failed.holds) throw failed.last!;
		return stay;
	}

	/**
	 * @description Files deleted here go first where one of the moves `owed` is to put another file at the name the server has them at by then, or any
	 *   file into a folder that they were deleted out of.
	 * → KEY: told by their ids. What is at the name is the other file: looked at for the deleted one, its text would be that one's next version.
	 * → KEY: what becomes of one of them holds up nothing else. That it can't be deleted, or that the server fails over it, is said of that one, and
	 *   it's tried again in its own look; the other file goes by another name (`underOtherName`). So does that of one that is asked about.
	 * → NOTE: this is before the log is read, and before a scan. They're counted first with what else is missing (`countGone`), and wait no longer for
	 *   the end of their wave.
	 */
	private async freeNames(owed: readonly OwedRename[]): Promise<void> {
		const left = this.tree.allLeft();
		if (!left.length) return;
		const moves = owed.map((m) => ({ ...m, from: m.from.toLowerCase(), to: m.to.toLowerCase() }));
		const inTheWay = left.filter(({ path, deletedHere }) => {
			const names = deletedHere!.names.map((name) => name.toLowerCase());
			let at = path.toLowerCase();
			return moves.some((m) => {
				// (Taken along as `moveKept` does it: another file may have had that name when it was moved by itself.)
				const [was, next] = [at, m.file && !names.includes(m.to) ? at : movedOnce(at, m)];
				at = next;
				return next === was && putAt(m, was);
			});
		});
		if (inTheWay.length && !this.api.forAgent) {
			const { told } = await this.unseenMoves(await this.listDisk());
			for (const [rec, to] of told) if (inTheWay.includes(rec)) await this.goesOnElsewhere(rec, to);
		}
		await this.countDisplaced(inTheWay.filter((rec) => this.tree.leftFile(rec.fileId)));
		let log: Promise<ReadonlySet<string>> | undefined;
		const written = () => (log ??= this.writtenSince());
		const go = async (rec: TreeRecord) => {
			if (!this.tree.leftFile(rec.fileId)) return;
			try {
				const { place } = rec.deletedHere!;
				const lives = await this.livesOn(place);
				if (lives === 'waits' || !this.tree.leftFile(rec.fileId)) return void this.afterMoves.set(place, () => this.look(place));
				const kept = await this.deleteLeft(rec, true, written);
				if (typeof kept !== 'object') return;
				// The vault keeps it: it comes down again, once the other has another name.
				await this.listToFetch([kept.file]);
				await this.forget(rec);
				if (!this.passing) this.queuePass();
			} catch (e) {
				this.failsAlone(rec, e);
			}
		};
		for (let i = 0; i < inTheWay.length; i += this.pool.size) await Promise.all(inTheWay.slice(i, i + this.pool.size).map(go));
	}

	/** Counts these files deleted here with all else that is missing, now: they go before others get their names, or are asked about. */
	private async countDisplaced(recs: readonly TreeRecord[]): Promise<void> {
		if (!recs.length || this.ctx.counted) return;
		for (const rec of recs) if (!this.isTold(rec) && !this.heldDeletes.has(rec.fileId)) this.gather(rec);
		const { asked, go } = await this.goFirst(new Set(recs.map((rec) => rec.fileId)));
		if (asked) this.queuePass();
		else this.lookSoon(go.filter((path) => !recs.some((rec) => rec.path === path)));
	}

	/** Whether a file waits with a move that the server fails over (`resendFolderMoves`), or with one behind that. */
	private isStuck(rec: TreeRecord): boolean {
		return this.progressOf.unmoved.size > 0 && movedBy(this.owedNow, rec.path) !== rec.path;
	}

	/** Files kept whole that a waiting move takes along by a name the server doesn't know them by yet (`goesOn`) get that name there first. */
	private async leaveFirst(): Promise<void> {
		for (const { fileId, from, ...made } of await this.placeholderMoves()) {
			const rec = this.tree.byFile(fileId);
			if (!rec || rec.placeholder || movedBy(this.owedNow, rec.path) === rec.path) continue;
			try {
				// (Refused, it's as with a stand-in that is in the way: `standInsLeave`.)
				if (await this.sendRename({ ...rec, path: from }, rec.path, made)) continue;
			} catch (e) {
				this.failsAlone(rec, e);
				continue;
			}
			await this.keepPlaceholderMoves((await this.placeholderMoves()).filter((m) => m.fileId !== fileId));
		}
	}

	/** How often the server failed over the delete of such a file, or its move (ids), as `OwedRename.tries` of a move. */
	private readonly leftTries = new Map<string, number>();

	/**
	 * Something failed over one file: said for it alone, and the rest goes on.
	 * @throws no connection, or no more requests for now: that holds for everything. So does a failure of the server's own, a few times
	 */
	private failsAlone(rec: TreeRecord, e: unknown): void {
		const failed = e instanceof SyncError && e.code === 'server-error';
		const tries = (this.leftTries.get(rec.fileId) ?? 0) + (failed ? 1 : 0);
		this.leftTries.set(rec.fileId, tries);
		if (transient(e) && !(failed && tries >= MOVE_TRIES)) throw e;
		this.fileFailed(rec.path, e);
	}

	/**
	 * @description Tells the server that a file was deleted here (`TreeRecord.deletedHere`), by its id.
	 * @param written - where what others did to it isn't known yet, the notes they wrote into: a server refuses the delete of a file that was moved
	 *   or saved elsewhere since, but one from before `CommitOp`'s `has` not that of a note that was written into
	 * @param isTaken - whether something else is known to have its place. Nothing was there a moment ago: what is there now is that file, saved
	 * @returns 'gone': the server hasn't got it any more, nor has this device its record. 'waits': it's still to be counted, or the person is asked
	 *   about it, or it's there again. Else the file as the vault keeps it, as it changed elsewhere or (`refused`) isn't theirs to delete.
	 */
	private async deleteLeft(rec: TreeRecord, isTaken: boolean, written?: () => Promise<ReadonlySet<string>>): Promise<'gone' | 'waits' | { file: FileMeta; refused: boolean }> {
		if (!this.deletesGoing.has(rec.path) && !(await this.notChosen([rec])).length) return this.recordOf(rec.fileId) ? 'waits' : 'gone';
		if (!(this.deletesGoing.has(rec.path) || this.isCounted(rec)) || !mayDelete(this.ctx, rec.path)) return 'waits';
		let base = rec.placeholder?.version ?? rec.version;
		const { place } = rec.deletedHere!;
		const isBack = async () => (isTaken ? await this.isItself(rec, place) : !(await this.isGone(place))) && !!(await this.goesOn(this.tree.leftFile(rec.fileId) ?? rec));
		for (let tries = 0; ; tries++) {
			if (this.wordsCame.has(rec.fileId) || (written && rec.kind === 'note' && (await this.wordsSince(rec, written)))) {
				const file = await this.fileById(rec.fileId);
				if (file && !file.deleted) {
					// (It comes back as others have it: what it was here may be in a new file.)
					await this.ctx.mayBe.more([rec]);
					return { file, refused: false };
				}
			}
			// (What was typed in it last may be in its document alone.)
			const typed = rec.kind === 'note' && !rec.placeholder && (await this.notes.hasState(rec.fileId));
			await this.ctx.mayBe.more([typed ? { ...rec, hash: await textHash(await this.notes.text(rec.fileId)) } : rec]);
			const result = await sendDelete(this.ctx, { fileId: rec.fileId, base, has: await seenHere(this.ctx, rec) }, place, isBack);
			if (!result) {
				this.ctx.again(place);
				return 'waits';
			}
			const now = result.ok ? undefined : result.current;
			if (result.ok || result.code === 'not-found' || (result.code === 'conflict' && (!now || now.deleted))) {
				if (now?.deleted) await this.madeWhereItWas(rec);
				await this.forget(rec, 'deleted');
				return 'gone';
			}
			// (Moved by this device, and the answer to that was lost.)
			if (result.code === 'conflict' && now && !tries && this.onlyMovedHere(rec, now)) {
				base = now.version;
				continue;
			}
			if (result.code === 'conflict' && now && tries < 2 && (await isAsSeen(this.ctx, rec, now))) {
				this.wordsCame.delete(rec.fileId);
				continue;
			}
			const refused = result.code !== 'conflict';
			// (Of a file kept whole nothing is said: as ever, it's tried again at each pass.)
			if (refused && rec.kind === 'note') deleteRefused(this.ctx, rec.path, result);
			else if (result.code === 'forbidden') this.ctx.notTheirs(rec.path);
			const file = now ?? (await this.fileById(rec.fileId));
			if (file) return { file, refused };
			await this.forget(rec);
			return 'gone';
		}
	}

	/**
	 * @description A file that was deleted here was deleted elsewhere first. So the server hasn't heard that it went from this device, by which it
	 *   knows whom a new one of that name is for (left-closed.ts there): what was made where it was says so itself, before its record goes.
	 */
	private async madeWhereItWas(rec: TreeRecord): Promise<void> {
		const { place, next = [] } = rec.deletedHere!;
		for (const path of [place, ...next]) if (isContent(this.ctx, path) && !this.knownAt(path) && !(await this.mayBeGone(path))) await this.ctx.madeEmpty.stays(path, rec.fileId);
	}

	/** Notes deleted here (ids) that others wrote into since: once fetched, nothing says any more that those words are new. */
	private readonly wordsCame = new Set<string>();

	/**
	 * @description Whether others wrote into a note deleted here since this device had it: words that nobody here has seen. (Fetches them.)
	 * @param written - what the log says of that, for a note whose text here can't tell: a stand-in has none, and what was written here last may be
	 *   refused, with which the server says nothing else of it
	 */
	private async wordsSince(rec: TreeRecord, written: () => Promise<ReadonlySet<string>>): Promise<boolean> {
		if (this.wordsCame.has(rec.fileId)) return true;
		let came: boolean;
		try {
			came = rec.placeholder ? (await written()).has(rec.fileId) : (await this.notes.sync(rec.fileId)).changed && (await textHash(await this.notes.text(rec.fileId))) !== rec.hash;
		} catch (e) {
			if (!(e instanceof SyncError) || transient(e)) throw e;
			// RECOVER: gone from the vault, or not for this person any more. Its delete says so as well.
			if (e.code === 'not-found') return false;
			came = (await written()).has(rec.fileId);
		}
		if (came) this.wordsCame.add(rec.fileId);
		return came;
	}

	/** The notes (ids) that the log tells of as written into since this device read it last. (It's read for them alone: nothing is done with the rest.) */
	private async writtenSince(): Promise<ReadonlySet<string>> {
		const notes = new Set<string>();
		for (let from = this.position; ; ) {
			const page = await this.api.changes(from);
			for (const entry of page.entries) if (entry.action === 'note') notes.add(entry.file.fileId);
			if (!page.more) return notes;
			from = page.next;
		}
	}

	/** Whether all that became of a file deleted here is a move this device made before that. */
	private onlyMovedHere(rec: TreeRecord, now: FileMeta): boolean {
		const was = rec.placeholder ?? rec;
		const names = rec.deletedHere?.names ?? [];
		return names.includes(now.path) && now.version > was.version && now.version <= was.version + names.length && (rec.kind === 'note' || now.hash === was.hash);
	}

	/**
	 * @description The vault has another file at the name that `rec` was given here: it gets a free one beside it, here and there, and stays the file it is.
	 *   Left to the scan it would be deleted, and go up as a new file, without its id and its history.
	 * @param dest - the name it can't have
	 * @param later - the moves after that one
	 * @param made - how that one came about
	 * @returns those moves with this one's in front, which take it along under its other name
	 */
	private async underOtherName(rec: TreeRecord, dest: string, later: readonly OwedRename[], made: Made): Promise<readonly OwedRename[]> {
		const last = movedBy(later, dest);
		// (Not here any more: what told of that sees to it, or the scan.)
		if (this.tree.byFile(rec.fileId)?.path !== rec.path || (await this.mayBeGone(last))) return later;
		const free = await freePath(this.ctx, last);
		const named = (path: string) => path.slice(0, path.lastIndexOf('/') + 1) + free.slice(free.lastIndexOf('/') + 1);
		let at: string | null = dest;
		const next = later.map((m) => {
			if (at === null || movedOnce(at, m) === at) return m;
			const from = named(at);
			at = m.file ? null : movedOnce(at, m);
			return m.file ? { ...m, from } : m;
		});
		// Moved on since, it only has that name there until the move that takes it on.
		return [{ from: rec.path, to: named(dest), file: true, ...asMade(allMade([made])), ...(at === null ? {} : { still: last }) }, ...next];
	}

	/** On the disk too, when it's still there under the name it can't have. */
	private async takeOtherName(still: string, free: string): Promise<void> {
		if (!(await this.isGone(free)) || (await this.mayBeGone(still))) return;
		await this.ports.fs.rename(still, free);
		this.events.emit('conflict', { path: still, copy: free });
	}

	/** A file's own move that the server couldn't be told of: it goes with the folders', in their order. (One in a folder that is listed goes with that.) */
	private async oweRename(from: string, to: string, key: string | undefined, made: Made): Promise<void> {
		const owed = await this.folderMoves();
		const withFolder = owed.some((m) => !m.file && from.startsWith(`${m.from}/`) && to === m.to + from.slice(m.from.length));
		if (!withFolder) await this.oweMoves([...owed, { from, to, file: true, key, ...asMade(made) }]);
	}

	/**
	 * Moves the files this device keeps of what was moved here, on the server and in the records (see `resendFolderMoves`). One that was deleted here
	 * goes along too, as long as the server has it: left behind, it would keep the old folder there for everybody, and come back into that.
	 * @returns those whose new names the vault has other files at. `passed`: it isn't there any more, a later move took it on
	 */
	private async moveKept(move: OwedRename, later: readonly OwedRename[]): Promise<{ rec: TreeRecord; to: string; passed?: true }[]> {
		const { from, to, file } = move;
		const moves: { rec: TreeRecord; to: string; last: string; late: boolean }[] = [];
		const taken: { rec: TreeRecord; to: string; passed?: true }[] = [];
		const own = file && (this.tree.get(from) ?? this.tree.left(from));
		for (const rec of own ? [own] : file ? [] : this.tree.all()) {
			const left = this.tree.leftFile(rec.fileId);
			if ((rec.placeholder && !left) || !(file || rec.path.startsWith(`${from}/`))) continue;
			const dest = to + rec.path.slice(from.length);
			if (!this.movesAsIs(rec, dest)) continue;
			const there = this.tree.get(dest);
			if (left) {
				// (What had that name when a file was moved by itself may have been another one, after this was deleted.)
				const its = !file || !!left.deletedHere?.names.includes(dest);
				if (its && !there) moves.push({ rec, to: dest, last: dest, late: false });
				continue;
			}
			if (there) {
				// (Put over it by something else, that is for the server to say: `putOver`.)
				if (move.unseen) continue;
				// Another file that this device knows: this one is what lies there, unless the other does.
				if (movedBy(later, dest) !== dest) taken.push({ rec, to: dest, passed: true });
				else if (!(await this.mayBeGone(dest)) && !(await this.isItself(there))) taken.push({ rec, to: dest });
				continue;
			}
			const went = await this.wentAlong(rec, dest, later);
			// (Unless a later move put another one there: then it left, and is gone from its new name too.)
			const late = went === 'late' && !(file && later.some((m) => putAt(m, from)));
			// (A file moved by itself never comes late: put back since, it never left. Nor is one late that isn't what came down any more.)
			if (file ? late : went === 'apart' || (late && !(await this.stillAsSynced(rec)))) continue;
			moves.push({ rec, to: dest, last: movedBy(later, dest), late });
		}
		for (let i = 0; i < moves.length; i += LIMITS.commitBatch) {
			const batch = moves.slice(i, i + LIMITS.commitBatch);
			await this.standInsLeave(batch);
			const results = await this.api.commit(batch.map((m) => ({ op: 'rename' as const, fileId: m.rec.fileId, to: m.to, base: m.rec.placeholder?.version ?? m.rec.version, ...asMade(move) })));
			for (const [j, result] of results.entries()) {
				const { rec, to: dest, last, late } = batch[j];
				if (late) continue;
				if (result.ok) {
					await this.tree.set(movedRecord(rec, dest, result.version));
					// (What failed there was another file.)
					this.clearFailure(last);
					continue;
				}
				// Edited elsewhere meanwhile. (Refused otherwise, it stays as it was, for the scan.)
				const refused = result.code === 'conflict' ? await this.sendRename(rec, dest, move) : result.code;
				if (!refused || this.tree.leftFile(rec.fileId)) continue;
				if (refused === 'path-taken') {
					taken.push({ rec: this.tree.byFile(rec.fileId) ?? rec, to: dest });
					continue;
				}
				// Deleted there, or closed to this person: what is under the new name here is that file still.
				if (!this.api.forAgent && (result.current?.deleted || refused === 'not-found')) await renamedAndGone(this.ctx, rec, last, refused === 'not-found');
				await this.notTheOther(rec, last);
			}
		}
		// (An agent's machine keeps no list of those deleted there, so nothing frees a name: what lies there is read as an edit of the other, as ever.)
		return this.api.forAgent ? [] : taken;
	}

	/** The placeholders of a move that nothing told of: their records move here, those that are there, and the moves are written down. */
	private async moveStandIns(move: OwedRename, later: readonly OwedRename[]): Promise<void> {
		const { from, to, file } = move;
		const there: { rec: TreeRecord; to: string }[] = [];
		for (const rec of this.tree.all()) {
			if (!rec.placeholder || !(file ? rec.path === from : rec.path.startsWith(`${from}/`))) continue;
			const dest = to + rec.path.slice(from.length);
			if (this.movesAsIs(rec, dest) && sameStat(await this.ports.fs.stat(movedBy(later, dest)), rec)) there.push({ rec, to: dest });
		}
		await this.movePlaceholdersHere(there, { unseen: true });
	}

	// ── Moves that nothing told of (see moved-unseen.ts) ──

	/**
	 * @description On a person's device: finds the folders and files that have another name or place since they were last synced, and tells
	 *   the server so, each by its id: they keep their history, their marks and who may see them.
	 * → KEY: before anything here is told as deleted or new, and before anything from elsewhere is written to where a file was.
	 * @param entries - the whole disk, just listed
	 * @param last - the look at the whole vault before this one. Null where there was none since the start, or nothing is left to wait for
	 * → KEY: every caller has to say it. Left out by the reading of the log, a file that a program was just saving again was told as moved to the name
	 *   that the program keeps the one before under.
	 * @param coming - what the log is about to bring: files made meanwhile in a folder that moved go along with it
	 * @param sure - files that are known to have got the names of missing ones (`tookNames`), by where each was, and where it is
	 * @returns whether there were any
	 * @throws a transient failure: nothing is told of the files then, and the next pass finds the moves again. With some that are `sure`, all of them are
	 *   written down before that
	 */
	private async sendUnseenMoves(entries: readonly Entry[], last: LastLook | null, coming: readonly FileMeta[] = [], sure?: ReadonlyMap<string, string>): Promise<boolean> {
		if (this.api.forAgent) return false;
		// (Those that wait for nothing any more are found here with the others.)
		if (!sure && this.namesAreSure) {
			for (const path of [...this.nameWaits.keys()]) {
				if (this.namesLeft.has(path)) this.leavesName(path);
				this.waitsNotAt(path);
			}
		}
		let moves = await this.unseenMoves(entries, sure);
		if (last && (await this.gatherUntold(moves, entries, last))) moves = await this.unseenMoves(entries);
		if (!sure && (await this.waitWithNames(moves.moved))) moves = await this.unseenMoves(entries);
		const { free, inTurn: found, told, moved, replaced } = moves;
		for (const { fileId } of moved.keys()) {
			this.waitsNoMore(fileId);
			this.judged.delete(fileId);
			for (const wave of [this.byHere, this.byAnother]) wave.without(fileId);
		}
		for (const rec of replaced) await this.makesRoom(rec);
		const known = (fileId: string) => this.tree.byFile(fileId) ?? this.tree.leftFile(fileId);
		// A folder whose files have all gone elsewhere meanwhile isn't the one that moved here: what is made there now stays there.
		const left = new Set(coming.flatMap((file) => (file.deleted || known(file.fileId)?.path !== file.path ? [file.fileId] : [])));
		const isLeft = ({ from, file }: UnseenMove) => {
			const inIt = file || !left.size ? [] : this.tree.all().filter((rec) => rec.path.startsWith(`${from}/`));
			return inIt.length > 0 && inIt.every((rec) => left.has(rec.fileId));
		};
		const inTurn = found.filter((move) => !isLeft(move));
		await this.renameUnseen(free).catch((e: unknown) => {
			if (!sure || !transient(e)) throw e;
			// RECOVER: written down with the others, each is told by itself later.
			inTurn.unshift(...free.filter(({ from, to }) => ((rec) => rec && !rec.placeholder && this.movesAsIs(rec, to))(this.tree.get(from))));
		});
		if (inTurn.length) {
			const asTold = ({ joined, ...move }: UnseenMove): OwedRename => {
				const files = joined?.flatMap(({ from, to }) => ({ fileId: ([...told.keys()].find((rec) => rec.deletedHere!.place === from) ?? this.tree.get(from))?.fileId ?? '', to })).filter((file) => file.fileId);
				return { ...move, unseen: true, ...(files?.length ? { joined: files.length > LIMITS.mayBeMost ? 'many' : files } : {}) };
			};
			const owed = await this.folderMoves();
			// (One the server fails over is written down already.)
			const isOwed = (move: UnseenMove) => owed.some((m) => m.from === move.from && m.to === move.to && m.file === move.file);
			await this.oweMoves([...owed, ...inTurn.filter((move) => !isOwed(move)).map(asTold)]);
			for (const { from, to, file } of inTurn) {
				if (file) continue;
				await this.exactFolderMoved(from, to);
				await this.modesMoved(from, to);
			}
		}
		for (const [rec, to] of told) await this.goesOnElsewhere(rec, to);
		if (inTurn.length || told.size) {
			await this.resendFolderMoves();
			await this.resendPlaceholderMoves();
			const late = coming.flatMap((file): CommitOp[] => {
				const to = movedBy(inTurn.filter((move) => !move.file), file.path);
				if (file.deleted || to === file.path || known(file.fileId)) return [];
				return [{ op: 'rename', fileId: file.fileId, to, base: file.version, unseen: true }];
			});
			// (One the server refuses stays where it was made, and comes down there.)
			for (let i = 0; i < late.length; i += LIMITS.commitBatch) await this.api.commit(late.slice(i, i + LIMITS.commitBatch));
		}
		return free.length + inTurn.length + told.size > 0;
	}

	/**
	 * @param sure - see `sendUnseenMoves`
	 * @returns `told`: files that were told of as deleted, and that something else had only moved, each with where it is. They aren't among the
	 *   others, but for the folders they moved with: those go by names, and another file may have the name of one by now. `moved`: all others that did, and
	 *   to where.
	 *   `replaced`: files that went missing, and whose name one of these has now
	 */
	private async unseenMoves(entries: readonly Entry[], sure?: ReadonlyMap<string, string>): Promise<UnseenMoves & { told: Map<TreeRecord, string>; moved: Map<TreeRecord, string>; replaced: TreeRecord[] }> {
		const none = { free: [], inTurn: [], told: new Map<TreeRecord, string>(), moved: new Map<TreeRecord, string>(), replaced: [] };
		// (Which of the two it is, a file and the one before it that a program keeps, or a file that was moved, is seen later.)
		const [later, placeOf] = [new Set(this.nameWaits.values()), this.places()];
		const isLater = (r: TreeRecord) => later.has(r.fileId) || this.nameWaits.has(placeOf(r));
		const had = this.keptRecords().filter((r) => !this.unsettled(r) && !this.isWanted(r) && !this.ctx.movingFrom(r.path) && !isLater(r));
		const onDisk = new Map(entries.map((e) => [e.path, e]));
		const recs = this.byPlace(had.filter((r) => !r.deletedHere));
		const left = new Map<string, TreeRecord>();
		for (const r of had) {
			if (!r.deletedHere || r.placeholder) continue;
			const { place } = r.deletedHere;
			// (Two that were there one after the other: each is looked for by itself.)
			left.set(left.has(place) ? `${place}\0${r.fileId}` : place, r);
		}
		// (Where one lay that was deleted, another may be by now, as it was. Then what is lost there is the first.)
		const known = [
			...[...left].map(([path, r]) => ({ path, size: r.deletedHere!.was?.size ?? r.size, mtime: r.deletedHere!.was?.mtime ?? r.mtime })),
			...[...recs].map(([path, { size, mtime }]) => ({ path, size, mtime }))
		];
		// Most often all is as it was, or one file was written in: nothing moved then. (Two may have swapped their names.)
		const lost = known.filter((file) => !sameStat(onDisk.get(file.path) ?? null, file));
		if (!lost.length || (lost.length === 1 && onDisk.has(lost[0].path) && !left.size)) return none;
		const wasAt = (path: string) => (recs.has(path) && !sameStat(onDisk.get(path) ?? null, recs.get(path)!) ? recs.get(path)! : (left.get(path) ?? recs.get(path)!));
		const seen = entries.filter((e) => !this.nameWaits.has(e.path) && !this.outOfSight(e.path) && !this.leftWithGit.has(e.path) && !amongMoves(this.movesAhead, e.path) && syncs(classify(this.ctx, e.path)));
		const { same, not } = await foundAgain(known, seen, async (from, to) => {
			const rec = wasAt(from);
			// (RECOVER: one that can't be read isn't known to be the same, nor another.)
			return rec.deletedHere ? this.isItself(rec, to) : this.holdsSame(to, rec).catch(() => null);
		});
		for (const [from, to] of sure ?? []) same.set(from, to);
		const found = movedUnseen(known, seen, same, not);
		const goes = movedByAll([...found.free, ...found.inTurn]);
		const taken = new Set([...recs.keys(), ...left.keys()].flatMap((path) => (goes(path) === path ? [] : [goes(path)])));
		const isSaved = ({ from, to, file }: UnseenMove) => {
			const rec = file ? wasAt(from) : undefined;
			if (!rec || rec.deletedHere) return false;
			// (Made here just now, and put over a known one: that one was saved, by a program that writes the new one beside it first.)
			if (recs.has(to) && !taken.has(from) && !this.mayBeMoved(rec)) return true;
			// (There again with something else: saved by a program that keeps the one before under another name. Unless another known one is there. Or the one
			// before is no note any more, and the new one may still come.)
			if (onDisk.has(from)) return !taken.has(from);
			return !this.movesAsIs(rec, to) && this.mayComeBack(rec);
		};
		const [free, inTurn] = this.withoutPutOver(...([found.free, found.inTurn].map((moves) => moves.filter((move) => !isSaved(move))) as [UnseenMove[], UnseenMove[]]), recs);
		const to = movedByAll([...free, ...inTurn]);
		// (Not one that has the name of a deleted one by now, which moved.)
		const moved = new Map([...recs].flatMap(([path, rec]): [TreeRecord, string][] => (to(path) === path || wasAt(path) !== rec ? [] : [[rec, to(path)]])));
		// (One that is there still was put over: that is for the server to say, see `putOver`.)
		const takes = new Set([...moved].flatMap(([rec, at]) => (this.mayBeMoved(rec) && this.movesAsIs(rec, at) ? [at] : [])));
		const replaced = [...recs].flatMap(([path, rec]) => (takes.has(path) && to(path) === path && this.isLeft(path) && this.mayLeave(rec) ? [rec] : []));

		const [told, theirs] = [new Map<TreeRecord, string>(), new Set<UnseenMove>()];
		for (const [place, rec] of left) {
			if (wasAt(place) !== rec) continue;
			let at = place;
			for (const move of [...free, ...inTurn]) {
				if (move.file && move.from === at) theirs.add(move);
				at = movedOnce(at, move);
			}
			if (at !== place && onDisk.has(at) && !this.knownAt(at)) told.set(rec, at);
		}
		const others = (moves: readonly UnseenMove[]) => moves.filter((move) => !theirs.has(move));
		return { free: others(free), inTurn: others(inTurn), told, moved, replaced };
	}

	/**
	 * Without the moves of files that were put over a known one that never went missing: that one stays, with the other's text now, and what becomes of it is
	 * for the server to say (`MayBe.over`). The other one is missing then, or has a third one's text in turn, which hasn't moved either.
	 * → KEY: said here, before anything waits for them. Such a move can't be told (`moveKept`), so there is nothing that would end the wait.
	 * @param recs - the known files, by where they were
	 */
	private withoutPutOver(free: UnseenMove[], inTurn: UnseenMove[], recs: ReadonlyMap<string, TreeRecord>): [free: UnseenMove[], inTurn: UnseenMove[]] {
		const to = movedByAll([...free, ...inTurn]);
		const itself = inTurn.flatMap(({ from, file }) => (file && recs.has(from) && !recs.get(from)!.placeholder ? [from] : []));
		const cameFrom = new Map(itself.map((from) => [to(from), from]));
		const stay = new Set<string>();
		const isThere = (place: string) => {
			const rec = recs.get(place);
			return !!rec && (to(place) === place || stay.has(place)) && !(this.isLeft(place) && this.mayLeave(rec));
		};
		for (let place of cameFrom.keys())
			for (let from = cameFrom.get(place); from !== undefined && isThere(place); from = cameFrom.get(place)) {
				stay.add(from);
				place = from;
			}
		return [free, stay.size ? inTurn.filter(({ from, file }) => !(file && stay.has(from))) : inTurn];
	}

	/**
	 * A look at the whole vault met files at other names before Obsidian told that they went from their own: they are missing for a moment at least, as if it
	 * had. A program that keeps the one before under another name writes the new one next.
	 * → KEY: only those with nothing at their own place, as in `absentThen`. One that has another file there by now waits with that one, if at all
	 *   (`waitWithNames`). Taken for missing at each look, it waited anew each time, and was never told.
	 * @param last - only of those that were at their places then
	 * @returns whether there were any
	 */
	private async gatherUntold({ free, inTurn }: UnseenMoves, entries: readonly Entry[], last: LastLook): Promise<boolean> {
		const onDisk = new Set(entries.map((e) => e.path));
		const went = [...free, ...inTurn].flatMap(({ from, file }) => {
			const rec = file && !onDisk.has(from) ? this.knownAt(from) : undefined;
			return rec && !rec.placeholder && !last.absent.has(rec.fileId) && !this.isTold(rec) && !this.heldDeletes.has(rec.fileId) && this.mayBeMoved(rec) ? [rec] : [];
		});
		await this.gatherUnseen(went, last.since);
		return went.length > 0;
	}

	/** Another known file has the name of a missing one: that one is known as deleted now, and counted before the other is told of. */
	private async makesRoom(rec: TreeRecord): Promise<void> {
		// (Where the question about it isn't put yet, it's no part of it: nothing is missing at its name.)
		if (this.askWaits && this.heldDeletes.has(rec.fileId)) await this.setHeld(new Set([...this.heldDeletes].filter((fileId) => fileId !== rec.fileId)));
		this.leave(rec, this.told.get(this.placeOf(rec))?.was);
		await this.tree.keepLeft(rec.fileId);
	}

	/** A file that was told of as deleted is elsewhere: something else moved it there. */
	private async goesOnElsewhere(rec: TreeRecord, place: string): Promise<void> {
		const deletedHere = { ...rec.deletedHere!, place };
		this.tree.leave({ ...rec, deletedHere }, deletedHere);
		await this.goesOn(this.tree.leftFile(rec.fileId)!, true);
	}

	/** Files that went by themselves to where nothing was. (Placeholders are sorted out by the scan, which reads them.) */
	private async renameUnseen(moves: readonly UnseenMove[]): Promise<void> {
		const list = moves.flatMap(({ from, to }) => {
			const rec = this.tree.get(from);
			return rec && !rec.placeholder && !this.tree.get(to) && this.movesAsIs(rec, to) ? [{ rec, to }] : [];
		});
		for (let i = 0; i < list.length; i += LIMITS.commitBatch) {
			const batch = list.slice(i, i + LIMITS.commitBatch);
			let answers: CommitResult[];
			try {
				answers = await this.renamed(batch.map(({ rec, to }) => ({ op: 'rename' as const, fileId: rec.fileId, to, base: rec.version, unseen: true })));
			} catch (e) {
				if (!(e instanceof SyncError) || e.code !== 'server-error') throw e;
				// RECOVER: over one of them, maybe. Written down, each is tried by itself, and holds back the rest for a few times only.
				await this.oweMoves([...(await this.folderMoves()), ...batch.map(({ rec, to }): OwedRename => ({ from: rec.path, to, file: true, unseen: true }))]);
				await this.resendFolderMoves();
				continue;
			}
			for (const [j, { rec, to }] of batch.entries()) {
				const answer = answers[j];
				if (answer.ok) await this.tree.set(movedRecord(rec, to, answer.version));
				// (Refused for another reason, it stays as it was, for the scan. Deleted there or closed, as in `moveKept`.)
				else {
					const code = answer.code === 'conflict' ? await this.sendRename(rec, to, { unseen: true }) : answer.code;
					if (code && (answer.current?.deleted || code === 'not-found')) await renamedAndGone(this.ctx, rec, to, code === 'not-found');
				}
			}
		}
	}

	/** The missing files that were looked for elsewhere already (`isForMissing`), since the last look at the whole vault. */
	private readonly lookedFor = new Set<string>();

	/**
	 * Whether something from elsewhere is for a file that isn't at its place, or for a folder with none of its files there: then it's looked
	 * first whether they are somewhere else.
	 * → KEY: at every read of the log, not only a start's first. With Obsidian open, another program moves things while there is no network,
	 *   and what is written to the old place then makes the file at the new one another file.
	 * → KEY: every folder above a coming file, not only its own, which may be a new one in a folder that moved.
	 */
	private async isForMissing(files: readonly Pick<FileMeta, 'fileId' | 'path' | 'deleted'>[]): Promise<boolean> {
		if (this.api.forAgent || !this.tree.size) return false;
		const at = (rec: TreeRecord) => this.nowAt(rec) ?? rec.deletedHere!.place;
		const asked = new Set(files.flatMap((f) => this.tree.byFile(f.fileId) ?? this.tree.leftFile(f.fileId) ?? []));
		// (One of its files says enough of a folder: with another one there, it has that name still.)
		const above = new Set(files.filter((f) => !f.deleted && !this.tree.byFile(f.fileId)).flatMap((f) => foldersOf(f.path)).filter(Boolean));
		if (above.size) for (const rec of this.tree.all()) for (const folder of foldersOf(at(rec))) if (above.delete(folder)) asked.add(rec);

		let isNew = false;
		for (const rec of asked) {
			if (this.unsettled(rec) || this.ctx.movingFrom(rec.path)) continue;
			if (!(await this.isGone(at(rec)))) {
				// (Missing again later, it's looked for again.)
				this.lookedFor.delete(rec.path);
				continue;
			}
			// What has its place soon doesn't say any more that it was missing.
			await this.ctx.mayBe.more([rec]);
			isNew ||= !this.lookedFor.has(rec.path);
			this.lookedFor.add(rec.path);
		}
		return isNew;
	}

	/**
	 * Before anything from elsewhere is written here: tells the server of what moved, if some of it is for a file that isn't at its place.
	 * @param files - what is to be written
	 * @returns whether anything was told of: what these say is from before that
	 * @throws a transient failure
	 */
	private async movesFirst(files: readonly LogEntry[]): Promise<boolean> {
		if (!(await this.isForMissing(files.map((e) => (e.action === 'hidden' ? { ...e, deleted: true } : e.file))))) return false;
		const entries = await this.listDisk();
		this.ctx.gitRepos = this.ports.fs.gitRepos();
		return this.sendUnseenMoves(entries, this.lastLook, files.flatMap((e) => (e.action === 'hidden' ? [] : [e.file])));
	}

	/**
	 * A move the server refused (renamed elsewhere too, or the name is taken there), and another file has the old name here by now: that one
	 * isn't the file that left. Both go up as what they are, and the vault's own comes down again, as it is there.
	 */
	private async notTheOther(rec: TreeRecord, at: string): Promise<void> {
		// (One an editor has: closed under it, it would say she lost access.)
		if (this.api.forAgent || this.tree.byFile(rec.fileId)?.path !== rec.path || this.ctx.held.has(rec.fileId)) return;
		const two = rec.path.toLowerCase() !== at.toLowerCase();
		if (!two || (await this.mayBeGone(rec.path)) || (await this.mayBeGone(at))) return;
		await this.ctx.mayBe.more([rec]);
		await this.forget(rec);
	}

	/**
	 * Moves the files of a folder moved here that this device doesn't keep, on the server: left at the old place, the folder would be
	 * split for everyone else.
	 * @param later - the moves after this one: this device's choices are already where those put them
	 */
	private async moveUnkept(move: OwedRename, later: readonly OwedRename[]): Promise<void> {
		const { from, to } = move;
		if (!this.modes.some((m) => m.mode === 'skip')) return;
		const ops: CommitOp[] = [];
		for (const file of (await this.api.snapshot([from])).files) {
			if (file.deleted || !file.path.startsWith(`${from}/`) || this.tree.byFile(file.fileId) || this.tree.leftFile(file.fileId)) continue;
			const dest = to + file.path.slice(from.length);
			const last = later.reduce((path, m) => (!m.file && path.startsWith(`${m.from}/`) ? m.to + path.slice(m.from.length) : path), dest);
			if (modeFor(last, this.modes) === 'skip') ops.push({ op: 'rename', fileId: file.fileId, to: dest, base: file.version, ...asMade(move) });
		}
		for (let i = 0; i < ops.length; i += LIMITS.commitBatch) await this.api.commit(ops.slice(i, i + LIMITS.commitBatch));
	}

	/** A rename seen by the vault: sent as a rename, so the file keeps its id, history and sharing. */
	fileRenamed(from: string, to: string): void {
		from = this.spelledHere(from);
		// (Its folder got other letters, and it's known by those already.)
		if (from === to) return;
		this.renamedInTurn(from, to, true);
	}

	/** @param first - not put off yet: a move to where another file is still to leave goes after that one's */
	private renamedInTurn(from: string, to: string, first: boolean): void {
		this.trace('local', { op: 'renamed', path: from, to });
		// Typing a new note's name renames it: still the note made empty.
		if (this.started) this.ctx.madeEmpty.moved(from, to);
		if (first) this.ctx.asPut.moved(from, to);
		if (this.started) this.madeHere.moved(from, to);
		if (this.started) this.ctx.mayBe.isNew(to, from);
		this.enqueueMove(from, to, async ({ onto, key, read }) => {
			// (Its record may have got its letters since.)
			from = this.spelledHere(from);
			await this.gone?.moved(from, to);
			await this.leftMoved(from, to);
			const rec = this.tree.get(from);
			if (rec) this.ctx.mayBe.renamed(rec, from);
			if (onto !== undefined && this.tree.get(to)?.fileId === onto && !(await this.isGone(to))) await this.leaveOther(rec, to);
			// Already moved with its folder (see folderRenamed), or back where the server has it: that move is written down after the other.
			if (!rec && this.tree.get(to) && !(await this.ports.fs.stat(from))) {
				if (this.owedNow.some((m) => putAt(m, from))) await this.oweRename(from, to, key, { read });
				else if (this.askedStill(to)) await this.look(to);
				return;
			}
			// Moved to `from` before, and the server not told of that yet: it's still known by the name before that one.
			// Or another file had one of the names, and is still known by it: that one's move goes first.
			// (Or one that was deleted here had it, which goes first too: `freeNames`.)
			// (Not so for a stand-in: its record goes along at once, below. Listed with these, it would stay behind, and what is made at its old name
			// would be read as an edit of it.)
			const freed = !!rec && !!this.tree.left(to);
			const other =
				!rec?.placeholder && (freed || (this.movedAway(from, this.owedNow) && movedBy(this.owedNow, from) !== to) || (!!rec && this.movedAway(to, this.owedNow)));
			if (other || (!rec && !this.api.forAgent && (await this.folderMoves()).some((m) => putAt(m, from)))) {
				await this.oweRename(from, to, key, { read });
				await this.resendFolderMoves();
				await this.syncPath(to);
				return;
			}
			const sameKind = !!rec && (this.movesAsIs(rec, to) || (await this.movedWithRepo(rec, to)));
			// Before that one's record has left, this file's text would be sent as an edit of it.
			if (this.api.forAgent && first && this.tree.get(to) && this.ctx.movingFrom(to)) return this.renamedInTurn(from, to, false);
			// (Moved over another synced file, it's that file's new content, and this one is gone.)
			if (this.api.forAgent && rec && sameKind && !rec.placeholder && !this.tree.get(to)) {
				await this.moveHere([{ rec, to }]);
				await this.sendOwed();
				await this.syncPath(to);
				return;
			}
			// A placeholder that can't move as it is (a note renamed to .txt): its real content is fetched first, so
			// the new file carries it rather than the placeholder.
			if (rec?.placeholder && !sameKind) await this.bringDownInPlace(rec, to);
			if (!rec || !sameKind) {
				// On an agent's machine it's known as gone before the new one is asked about, and a pass counts its delete, as for one deleted.
				this.tellGone(from);
				// (Moved, it's no missing file to count.)
				if (rec && !this.ctx.counted && !(await this.isGone(to))) this.judged.set(rec.fileId, 'here');
				if (!(await this.leftToScan(from))) await this.syncPath(from);
				await this.keepTold();
				await this.syncPath(to);
				return;
			}
			if (rec.placeholder) {
				// Written down and moved here first, so a write to it before the server has the rename (offline) is
				// an edit of this placeholder, never a new file next to a deleted one.
				await this.movePlaceholderHere(rec, to, { read });
				await this.resendPlaceholderMoves();
			} else {
				try {
					if (await this.sendRename(rec, to, { read })) await this.notTheOther(rec, to);
				} catch (e) {
					// PROPAGATE: written down, it's sent as a rename once there is a connection (see `resendFolderMoves`).
					if (transient(e)) await this.oweRename(from, to, key, { read });
					throw e;
				}
			}
			await this.syncPath(to);
		});
	}

	/**
	 * @description Sends the moves an agent made while nothing looked (`missedMoves`) as what they are, so each file keeps its
	 *   history and who may see it. Offline this stops the pass, before anything is told as deleted.
	 * @param writtenTo - those written to since they were moved as well (`whereTheyWent`)
	 * @returns the records of the files that really are gone. Not one that waits for the vault to have what it may have become: it
	 *   goes at a later pass (`goesAfter`).
	 */
	private async sendMissedMoves(gone: TreeRecord[], entries: readonly Entry[], writtenTo = false): Promise<TreeRecord[]> {
		const fresh = this.unknownFiles(entries);
		const { moved: went, waits, sentInDoubt } = await this.whereTheyWent(gone, fresh, writtenTo);
		// (Out of the vault again. This pass then judges them as any new file.)
		for (const path of sentInDoubt) await this.takeBackNew(path);
		const moved: typeof went = [];
		// (One that can't be taken back yet waits for the next pass, and so does the delete of what it is.)
		for (const pair of went) if (!this.tree.get(pair.to) || (await this.takeBackNew(pair.to))) moved.push(pair);
		this.goesAfter = waits.flatMap(({ places }) => places);
		this.waitsWithIt = waits.map(({ rec }) => rec);
		const waitedFor = new Set(this.goesAfter);
		if (writtenTo) this.newBefore = new Set(fresh.flatMap((e) => (waitedFor.has(e.path) ? [] : [e.path])));
		if (moved.length) {
			await this.moveHere(moved);
			await this.sendOwed();
		}
		const found = new Set([...went, ...waits].map(({ rec }) => rec));
		return gone.filter((rec) => !found.has(rec));
	}

	/** Takes a new file out of the vault again that went up from here just before the one it is went missing: that one goes there instead. */
	private async takeBackNew(path: string): Promise<boolean> {
		const rec = this.tree.get(path)!;
		if (rec.kind === 'note') {
			if (this.notes.unsent(rec.fileId)) return false;
			// Not one that others wrote in since. (A note's version says nothing of that.)
			await this.notes.sync(rec.fileId);
			if ((await textHash(await this.notes.text(rec.fileId))) !== rec.hash) return false;
		}
		const [answer] = await this.renamed([{ op: 'delete', fileId: rec.fileId, base: rec.version, has: await seenHere(this.ctx, rec) }]);
		if (answer.ok) await this.forget(rec);
		return answer.ok;
	}

	/**
	 * Why a file that is about to go up as a new one may not yet, on an agent's machine (`LatelyGone.why`); null: it goes. What is
	 * gone from the vault itself is never let go by `FlushOptions.allowNew`.
	 */
	private async mayComeNew(path: string, stat: Stat): Promise<string | null> {
		if (this.tree.get(path)) return null;
		if (!this.missingKnown) return 'It may be a file that was moved while `oxidian` wasn’t running. It goes up once all files here have been looked at.';
		const why = await this.gone!.why({ path, ...stat });
		if (why && (!this.newAllowed.has(path) || this.gone!.mayBe(path).some((fileId) => this.copiesLeft.has(fileId)))) return why;
		// (Named, it's a new one for good, also where nothing says yet that it may be another.)
		await this.gone!.sent(path, !!why || this.newAllowed.has(path));
		return null;
	}

	/** What the server said lately of new files that may be missing ones, and when: a file that waits is looked at again and again. */
	private readonly showed = new Map<string, { at: number; shows: readonly string[] }>();

	/** Which of some missing files somebody would get to see by a new one at a path (`LatelyGone.why`). Kept is only what the server said, and never that it may go. */
	private async showsBy(path: string, files: readonly { fileId: string; hash: string }[]): Promise<readonly string[]> {
		const asked = [path, ...files.map(({ fileId, hash }) => `${fileId} ${hash}`)].join('\n');
		const known = this.showed.get(asked);
		if (known && this.clock().now() - known.at < SHOWED_MS) return known.shows;
		this.showed.delete(asked);
		const all = files.map(({ fileId }) => fileId);
		let shows: readonly string[];
		try {
			shows = [...(await this.api.newFile(path, files.slice(0, LIMITS.closedMost))), ...all.slice(LIMITS.closedMost)];
		} catch (e) {
			// RECOVER: it can't be asked now, or it's an older one (which says so): they hold it back, as long as that is so.
			if (!(e instanceof SyncError) || e.code !== 'not-found') return all;
			shows = all;
		}
		if (shows.length) this.showed.set(asked, { at: this.clock().now(), shows });
		return shows;
	}

	/** The text the server has of a file kept whole, for `LatelyGone`. */
	private async textThere(fileId: string): Promise<string | null> {
		try {
			const file = await this.api.file(fileId);
			return file.kind === 'blob' && !file.deleted ? await this.ctx.transfers.text(file) : null;
		} catch {
			// RECOVER: it can't be compared then, which leaves new files in doubt.
			return null;
		}
	}

	/** The files on the disk that sync and that no record knows. */
	private unknownFiles(entries: readonly Entry[]): Entry[] {
		return entries.filter((e) => !this.tree.get(e.path) && syncs(classify(this.ctx, e.path)));
	}

	/**
	 * @description Finds, for files missing here, the new files they are now: moved as they were (`missedMoves`) or, with `writtenTo`,
	 *   moved and written to within one look, which their text tells, whatever their names (`LatelyGone.explain`), or else their name
	 *   and text (`sameNames`, `mayHoldTextOf`).
	 * → KEY: never by name while so many are missing that the brake would stop their deletes. A folder deleted, and a new
	 *   `index.md` somewhere else, would otherwise turn one of its files into that one, with nobody asked.
	 * @returns `moved`: the same files, elsewhere; `waits`: those that can't stay the same file where they went (a note to `.txt`), or
	 *   only may be one of these new files (`places`). Their delete waits until the vault has those, which may be held in doubt.
	 *   `sentInDoubt`: those of these new files that went up before their doubt was known.
	 */
	private async whereTheyWent(gone: readonly TreeRecord[], fresh: readonly Entry[], writtenTo: boolean): Promise<{ moved: { rec: TreeRecord; to: string }[]; waits: { rec: TreeRecord; places: string[] }[]; sentInDoubt: string[] }> {
		const pairs = missedMoves(gone, fresh);
		const waits: { rec: TreeRecord; places: string[] }[] = [];
		const paired = () => new Set(pairs.map(({ rec }) => rec));
		const taken = new Set(pairs.map(({ to }) => to));
		const byText: Explained = writtenTo && this.gone ? await this.byText(this.stillToExplain(gone, paired()), fresh.filter((e) => !taken.has(e.path))) : { pairs: [], doubts: new Map(), untold: new Map(), braked: new Set(), sentInDoubt: [] };
		const { doubts } = byText;
		const movedByText = new Set(byText.pairs.map(({ rec }) => rec.fileId));
		for (const pair of byText.pairs) {
			pairs.push(pair);
			taken.add(pair.to);
		}
		const left = this.stillToExplain(gone, paired());
		const tripped = this.trips(left);
		const held = new Set(tripped ? this.heldBack(left) : []);
		const goes = left.filter((rec) => !held.has(rec));
		if (writtenTo && goes.length) {
			const named = sameNames(
				goes.filter((rec) => this.mayBeWrittenTo(rec)),
				fresh.filter((e) => !taken.has(e.path) && !this.newBefore.has(e.path))
			);
			for (const { rec, places, alone } of named) {
				// (Not one that holds a part of another missing one too: that would come along to where this one may be read.)
				const alsoOther = doubts.get(places[0])?.some((fileId) => fileId !== rec.fileId && !movedByText.has(fileId));
				if (alone && !tripped && !alsoOther && (await this.mayHoldTextOf(rec, places[0]))) pairs.push({ rec, to: places[0] });
				else waits.push({ rec, places });
			}
			const maybe = new Map<string, string[]>();
			for (const [path, ids] of [...doubts, ...byText.untold]) for (const fileId of ids) maybe.set(fileId, [...(maybe.get(fileId) ?? []), path]);
			const known = new Set([...paired(), ...waits.map(({ rec }) => rec)]);
			for (const rec of goes) if ((maybe.has(rec.fileId) || byText.braked.has(rec.fileId)) && !known.has(rec)) waits.push({ rec, places: maybe.get(rec.fileId) ?? [] });
		}
		const moved = pairs.filter(({ rec, to }) => this.maySendMove(rec, to));
		for (const { rec, to } of pairs) if (!this.maySendMove(rec, to)) waits.push({ rec, places: [to] });
		return { moved, waits, sentInDoubt: byText.sentInDoubt };
	}

	private byText(gone: readonly TreeRecord[], fresh: readonly Entry[]): Promise<Explained> {
		return this.gone!.explain(
			gone,
			fresh,
			(rec, to) => this.mayBeWrittenTo(rec) && this.maySendMove(rec, to) && (!this.newBefore.has(to) || !!this.tree.get(to)),
			(recs) => this.trips(recs) && this.heldBack(recs).length > 0
		);
	}

	/** Of the missing files, those whose delete a pass would send: not found again, no move owed, not asked for again. */
	private stillToExplain(gone: readonly TreeRecord[], found: ReadonlySet<TreeRecord>): TreeRecord[] {
		return gone.filter((rec) => !found.has(rec) && !this.owed.has(rec.fileId) && !this.isWanted(rec));
	}

	/**
	 * Whether the brake stops deletes of these files (`Ports.deleteBrake`). One held before holds them all until it's back, forgotten
	 * (`setDeviceMode`) or allowed, whatever share of the vault it is now. On a person's device what went missing in the last minute counts
	 * along (`goneLately`).
	 */
	private trips(gone: readonly TreeRecord[]): boolean {
		return gone.some((r) => this.heldDeletes.has(r.fileId)) || this.manyAtOnce(gone);
	}

	/** Whether these files are so large a part of the vault that the brake stops their deletes: see `trips`. */
	private manyAtOnce(gone: readonly TreeRecord[]): boolean {
		if (!gone.length) return false;
		const { share, min, max } = this.brake;
		const lately = [...this.goneLately].flatMap(([fileId, { at, when }]): [string, string][] => (this.isRecent(when) ? [[fileId, at]] : []));
		const placeOf = this.places();
		const withLately = (recs: readonly TreeRecord[]) => [...new Map([...lately, ...recs.map((r): [string, string] => [r.fileId, placeOf(r)])]).values()];
		const many = (some: readonly string[], of: readonly string[]) => brakeTripped(some.length, of.length, share, min, max);
		const own = (paths: readonly string[]) => paths.filter((path) => !staysBehind(path));
		const missing = withLately(gone);
		const had = withLately(this.keptRecords());
		// (On a person's device also by their own files alone: with a few plugins, the settings that stay are as many as the notes.)
		return many(missing, had) || (!this.ports.deleteBrake && many(own(missing), own(had)));
	}

	/** The parts of the disk that the last listing couldn't see (`VaultFs.unseen`). */
	private unseen: readonly Unseen[] = [];
	/** How many files this device had there: whether they're as last synced isn't known. */
	private unseenFiles = 0;

	/** Whether a path lies in one of them. Nothing there is known to be gone, whatever the disk says of it. */
	private outOfSight(path: string): boolean {
		return this.unseen.some((part) => within(path, part.path));
	}

	/**
	 * Every file on the disk. What this device had in a part that can't be seen now is listed as it was last synced, but for what was
	 * missing before that (asked about, or to come again).
	 * → KEY: for whatever is compared with what this device had: there, what isn't listed is taken for deleted, moved or emptied.
	 */
	private async listDisk(): Promise<Entry[]> {
		const entries = await this.ports.fs.list();
		this.unseen = this.ports.fs.unseen?.() ?? [];
		this.unseenFiles = 0;
		if (!this.unseen.length) return entries;
		const placeOf = this.places();
		const there = this.tree.all().filter((r) => !this.tree.leftFile(r.fileId) && this.outOfSight(placeOf(r)) && !this.heldDeletes.has(r.fileId) && !this.isWanted(r));
		this.unseenFiles = there.length;
		return [...entries, ...there.map((r) => ({ path: placeOf(r), size: r.size, mtime: r.mtime }))];
	}

	/*
		One file, two spellings. On Windows, macOS and Android `Plans/a.md` and `plans/a.md` are one file, as they are for the server.
		A folder there keeps the letters it was made with, whoever renames a file in it.

		→ KEY: a record has the letters of this disk, from the first scan after it came. What comes from elsewhere (the server's names, and Obsidian's, which has now
		  the one and now the other) is put into them where it comes in. By other letters a file was taken for a new one: it clashed on the
		  server with the one that it is, and the server's older text was put over what had just been written.
	*/

	/** This disk takes two names that differ in letter case alone for one file. */
	private ignoresCase = false;

	/** The file that is known by a name which differs from `path` in letter case alone. */
	private spelledLike(path: string): TreeRecord | undefined {
		const folded = foldPath(path);
		return this.tree.named(folded.slice(folded.lastIndexOf('/') + 1)).find((r) => !r.deletedHere && foldPath(r.path) === folded);
	}

	/** The name by which the file at `path` is known here: `path` itself, but for the letter case. */
	private spelledHere(path: string): string {
		return !this.ignoresCase || this.tree.get(path) ? path : (this.spelledLike(path)?.path ?? path);
	}

	/**
	 * What the server says of a file, with its folders in the letters they have here: it wasn't moved, and nothing of it is here either.
	 * (Its own name goes along: that is renamed on any disk.)
	 */
	private inLettersHere(file: FileMeta): FileMeta {
		const path = this.ignoresCase ? this.tree.byFile(file.fileId)?.path : undefined;
		if (path === undefined || path === file.path || foldPath(path) !== foldPath(file.path)) return file;
		return { ...file, path: path.slice(0, path.lastIndexOf('/') + 1) + nameOf(file.path) };
	}

	/**
	 * @description Gives records the letters that the disk lists their files by: of what came down by others, and of what an older version left.
	 * → KEY: only in a folder where something is known by those letters already. Where nothing is, somebody gave it new ones while nothing looked, and
	 *   that goes to the server as a move (moved-unseen.ts). So does a file's own name.
	 * → KEY: nor what is being moved: its move looks for it by the name that it was told of with. The next scan gives it its letters.
	 */
	private async respell(listed: readonly Entry[]): Promise<void> {
		if (!this.ignoresCase) return;
		const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);
		const others = listed.flatMap((e) => {
			const rec = this.tree.get(e.path) ? undefined : this.spelledLike(e.path);
			return rec && !rec.swap && !this.ctx.movingFrom(rec.path) && folderOf(rec.path) !== folderOf(e.path) ? [{ rec, folder: folderOf(e.path) }] : [];
		});
		if (!others.length) return;

		/** The folders of a file that are spelled anew, by their new letters. */
		const anew = ({ rec, folder }: (typeof others)[number]) => {
			const [was, now] = [rec.path.split('/'), folder.split('/').slice(0, -1)];
			return now.flatMap((part, i) => (part === was[i] ? [] : [`${now.slice(0, i + 1).join('/')}/`]));
		};
		const all = this.tree.all().filter((r) => !r.deletedHere);
		const known = new Set([...new Set(others.flatMap(anew))].filter((folder) => all.some((r) => r.path.startsWith(folder))));
		for (const other of others) if (anew(other).some((folder) => known.has(folder))) await this.tree.set({ ...other.rec, path: other.folder + nameOf(other.rec.path) });
	}

	/** What of the disk can't be seen now, for the status (`SyncProgress.unseen`). Not what wouldn't sync here anyway. */
	private unseenParts(): (Unseen & { files: number })[] {
		if (!this.unseen.length) return [];
		const kept = this.keptRecords().map(this.places());
		const parts = this.unseen.map((part) => ({ ...part, files: kept.filter((at) => within(at, part.path)).length }));
		return parts.filter((part) => part.files > 0 || syncs(classify(this.ctx, part.path)));
	}

	/** Whether what was taken away while nothing looked is known (`noticeEmptied`): before that no file is compared, and no note opened. */
	private noticed = false;

	/**
	 * @description On a person's device: finds what was taken away here all at once (`takenAway`, or so much that the brake asks), and
	 *   writes down what becomes of it before anything else happens to it. A whole vault comes down again; of a folder, they are asked at
	 *   the next scan.
	 * → KEY: judged by what this device had, before anything from elsewhere is written where nothing is, and before anything from here is
	 *   compared. With one file written into an emptied folder, nothing says any more that it was emptied: the others are a few missing
	 *   files like any, and deleted for everyone.
	 * → KEY: a part of the disk that can't be seen says nothing, neither of what is in it nor of the rest. With one, whatever is missing is
	 *   asked about and nothing comes down by itself: it may have been moved there.
	 * → KEY: each file is looked for where moves made here brought it, also those that the server hasn't had yet (`nowAt`). A new file with
	 *   the name that one had is another.
	 * @param entries - the whole disk, just listed (`listDisk`). Without it a few files of each folder say enough where all is well
	 *   (`seemsEmptied`), and the disk is only listed when they don't
	 * @param into - only these folders
	 * @returns whether anything was found
	 * @throws when the vault's own folder can't be listed and none of its files is seen either, or the store won't keep what was found:
	 *   then nothing may be written or compared yet
	 */
	private async noticeEmptied({ entries, into }: { entries?: readonly Entry[]; into?: ReadonlySet<string> } = {}): Promise<boolean> {
		if (this.ports.deleteBrake) return false;
		// (What is known as deleted in Obsidian just before it ended is counted among the many, as while it was open. No folder was emptied by that.)
		const says = ({ fileId }: TreeRecord) => !this.cameBefore.has(fileId) && (this.noticed || (this.judged.get(fileId) ?? this.toldGone.get(fileId)?.by) !== 'here');
		const files = this.filesHad().filter(says);
		// (A vault isn't emptied whose only file is a note that was closed here with its file gone: that one she deleted.)
		const hers = files.length === 1 && this.ctx.goneAtClose.has(files[0].fileId);
		// (At the start, a delete told of before says little: what is known of is one file of maybe a whole folder.)
		const toldOf = this.noticed ? null : 'gone';
		if (hers || (!entries && !(await this.seemsEmptied(files, into, toldOf)))) {
			this.noticed = true;
			return false;
		}
		const unsaid = new Set<string>();
		entries ??= await this.seeDisk(files, unsaid);

		const onDisk = new Map(entries.map((e) => [e.path, e]));
		const disk: readonly Entry[] = entries;
		const look = async () => {
			const placeOf = this.places();
			const had = this.byPlace(this.filesHad().filter(says), placeOf);
			const found = new Map<string, Found>();
			for (const [at, rec] of had) {
				if (this.outOfSight(at)) unsaid.add(at);
				const now = unsaid.has(at) ? null : this.isReplaced(rec, onDisk) ? 'other' : this.foundNow(rec, onDisk.get(at) ?? null, at, toldOf);
				if (now) found.set(at, now);
			}
			const recsOf = (among: ReadonlyMap<string, Found>, what: Found) => [...among].flatMap(([at, now]) => (now === what ? had.get(at)! : []));
			const without = (moved: ReadonlySet<string>) => {
				const now = moved.size ? new Map([...found].map(([at, what]) => [at, moved.has(at) ? 'there' : what])) : found;
				const { vault, gone } = takenAway(now);
				const lost = recsOf(now, 'gone');
				const some = this.trips(lost) ? lost : lost.filter((r) => gone.has(placeOf(r)));
				const recs = vault ? this.keptRecords().filter((r) => !onDisk.has(placeOf(r)) && !this.isReplaced(r, onDisk) && this.foundNow(r, null, placeOf(r), toldOf)) : some;
				// (All of them told of, that was counted.)
				return { vault, recs: recs.some((r) => !this.isTold(r)) ? recs : [], other: recsOf(now, 'other') };
			};
			const now = without(new Set());
			if (!now.recs.length) return now;
			const lost = recsOf(found, 'gone');
			return without(new Set([...(await this.elsewhereFor(lost, disk, placeOf)).some, ...(await this.movedInOldLanes(lost, disk, placeOf))]));
		};
		let { vault, recs, other } = await look();
		// (While Obsidian is open it tells a moment later of what went: that is counted by itself, and only what isn't told of counts here.)
		if (recs.length && this.noticed) {
			await this.pause(GONE_QUIET_MS);
			await this.countFirst(!into);
			({ vault, recs, other } = await look());
		}

		const missing: string[] = [];
		// (Asked of each file itself too: a listing may leave out what is there. And by `nowAt`: it may be renamed while this goes on.)
		for (const rec of recs) {
			const at = this.nowAt(rec);
			if (at === null || ((await this.isGone(at)) && !(await this.notTakenAway(rec, at)))) missing.push(rec.fileId);
		}
		// (First: with the others written down as missing, nothing would say any more that these are no edits.)
		if (missing.length && vault) await this.keepApart(other);
		// (Told of the delete of one, whatever is missing with it may be hers too: that is asked, and doesn't come down by itself.)
		const placeOf = this.places();
		const told = vault ? this.keptRecords().filter((r) => this.isTold(r) && !onDisk.has(placeOf(r))) : [];
		if (missing.length && vault && !unsaid.size && !told.length) {
			await this.listToComeAgain(missing);
			this.events.emit('folder-reset', { reason: 'emptied', files: missing.length, kept: 0 });
		} else if (missing.length) {
			const asked = [...new Set([...missing.map((fileId) => this.recordOf(fileId)!), ...told])];
			// (Known to be another program's just now, it may write them anew.)
			await this.hold(asked, !this.noticed || asked.some((r) => this.ports.deletedBy?.(placeOf(r)) !== 'another'));
		}
		this.noticed = true;
		return missing.length > 0;
	}

	/**
	 * Which missing files are somewhere else in the vault now, by where they were (`places`).
	 * → KEY: `some` is right in how many, and may take one for another of the same size and time (an archive unpacked, a copied folder):
	 *   for counting. Whatever is then done with one of them goes by `sure`, or the vault would lose the wrong one: known again as after any
	 *   move that nothing told of (moved-unseen.ts), by itself and not by the folder it was in. Never by a name alone (`elsewhere`).
	 * @param entries - the whole disk, just listed
	 */
	private async elsewhereFor(
		missing: readonly TreeRecord[],
		entries: readonly Entry[],
		placeOf: (rec: TreeRecord) => string
	): Promise<{ some: ReadonlySet<string>; sure: ReadonlySet<string> }> {
		if (!missing.length) return { some: new Set(), sure: new Set() };
		const known = this.byPlace(this.tree.all(), placeOf);
		// (One in the vault's own trash, another hidden folder, or one that doesn't sync here, wasn't moved but deleted, as the others see it.)
		// Known already, it may be a missing one too: moved outside, it went up as a new file before that one was counted. (Not every file that
		// is known since a moment ago: of a vault that was just filled, many have the same time, and some the same size.) A large folder takes a program
		// minutes to move, as it copies all of it first: so of those made since not long ago, one that is just what a missing one was.
		const was = new Set(missing.map(({ hash, size, mtime }) => `${hash} ${size} ${mtime}`));
		const isLate = (rec: TreeRecord | undefined) => !rec || this.clock().now() - (this.tree.addedAt(rec.fileId) ?? -Infinity) < LONGEST_WAIT_MS;
		const isCopy = (rec: TreeRecord) => rec.size > 0 && was.has(`${rec.hash} ${rec.size} ${rec.mtime}`) && isLate(rec);
		const isNew = (path: string) => !known.has(path) || this.isRecent(this.madeLately.get(path)) || this.cameSince(known.get(path)!) || isCopy(known.get(path)!);
		const fresh = new Map(entries.flatMap((e) => (isNew(e.path) && !staysBehind(e.path) && syncs(classify(this.ctx, e.path)) ? [[e.path, e]] : [])));
		const gone = new Map(missing.map((r) => [placeOf(r), { ...r, path: placeOf(r) }]));
		if (!fresh.size) return { some: new Set(), sure: new Set() };
		// (RECOVER: one that can't be read isn't known to be the same, nor another. Its own look tells why.)
		const { same, not } = await foundAgain([...gone.values()], [...fresh.values()], (from, to) => this.holdsSame(to, gone.get(from)!).catch(() => null));
		// (Also by those files of a copy that are known already. Of them only the ones that a missing file may be are new here.)
		const beside = entries.filter((e) => isLate(known.get(e.path)));
		const isOther = (rec: Pick<Entry, 'path'>, e: Pick<Entry, 'path'>) => not.get(rec.path) === e.path || (!!known.get(e.path)?.hash && known.get(e.path)!.hash !== gone.get(rec.path)!.hash);
		for (const at of olderCopies([...gone.values()], beside, isOther)) fresh.delete(at);
		const { free, inTurn } = movedUnseen([...gone.values()], [...fresh.values()], same, not);
		const to = movedByAll([...free, ...inTurn]);
		const sure = new Set([...gone].flatMap(([at, rec]) => (to(at) !== at && (same.get(at) === to(at) || (not.get(at) !== to(at) && sameStat(fresh.get(to(at)) ?? null, rec))) ? [at] : [])));
		for (const at of sure) fresh.delete(to(at));
		const some = elsewhere([...gone.values()].filter((rec) => !sure.has(rec.path)), [...fresh.values()]);
		return { some: new Set([...sure, ...some]), sure };
	}

	/**
	 * Whether a missing file is no delete at all: it lies beside its place, where a write that was cut short left it, and is put right, or
	 * fetched, by itself. Or it came down at the old name of a folder that was renamed here, and the server doesn't know that yet (`wentAlong`).
	 * @param at - where it was looked for (`nowAt`)
	 */
	private async notTakenAway(rec: TreeRecord, at: string): Promise<boolean> {
		if (this.tree.leftFile(rec.fileId)) return false;
		// RECOVER: where the disk refuses to look for that, a name too long for it say, no write can have left one there.
		if (await waitsBeside(this.ctx, rec.path).catch(() => false)) return true;
		return at !== rec.path && (await this.stillAsSynced(rec));
	}

	/**
	 * Lists missing files to come again (`takeBack`), for sure and before any of them is forgotten: Obsidian ended in between, one still
	 * known and on no list would be one that was deleted.
	 */
	private async listToComeAgain(fileIds: readonly string[]): Promise<void> {
		await this.addListed(TAKE_BACK, [...fileIds], true);
		for (const fileId of fileIds) {
			const left = this.tree.leftFile(fileId);
			this.takingBack.add(fileId);
			if (!left || (await this.tree.back(fileId))) continue;
			// Another file has its name by now: it comes down as one that this device never had, beside that.
			this.takingBack.delete(fileId);
			await this.listToFetch([left], true);
			await this.forget(left);
		}
	}

	/**
	 * `listDisk`, or where the vault's own folder can't be listed, those of `files` that are there.
	 * @param unsaid - gets those that nothing is known of then, and `''`
	 * @throws when none of them is seen either
	 */
	private async seeDisk(files: readonly TreeRecord[], unsaid: Set<string>): Promise<Entry[]> {
		try {
			const entries = await this.listDisk();
			this.ctx.gitRepos = this.ports.fs.gitRepos();
			return entries;
		} catch (e) {
			// RECOVER: as long as some of them are seen. The scan says that the files here can't be listed.
			const entries = await this.askEach(files, unsaid);
			if (!entries.length) throw e;
			unsaid.add('');
			return entries;
		}
	}

	/**
	 * The files that are here, each asked for by itself: for a vault whose own folder can't be listed.
	 * @param unsaid - gets those that can't be looked at. (With the first few of them, and none seen, it's given up: a drive that isn't
	 *   there may take its time over each.)
	 */
	private async askEach(files: readonly TreeRecord[], unsaid: Set<string>): Promise<Entry[]> {
		const there: Entry[] = [];
		for (const path of spread(files).flatMap((rec) => this.nowAt(rec) ?? [])) {
			if (!there.length && unsaid.size >= 20) break;
			try {
				const stat = await this.ports.fs.stat(path);
				if (stat) there.push({ path, ...stat });
			} catch {
				unsaid.add(path);
			}
		}
		return there;
	}

	/**
	 * @description Of files that were taken away with all of the vault, those with something else in their place by now: today's note,
	 *   made anew from its template as Obsidian opens. That is no edit of what was there. Their records are forgotten, so the vault's come
	 *   down beside what is here, and both stay. Not one that an editor has, whose file is ahead of its record, nor a stand-in.
	 *   Of one renamed here that the server hasn't heard of, the record stays until it has: it's listed to come again, and `takeBack` does
	 *   this after its move. Forgotten before that, it would come down under its old name, and in a folder that is Private, outside it.
	 * → NOTE: not where only a folder was emptied. Somebody who clears one out by hand and goes on writing in its last file did edit that.
	 * @returns whether any record was forgotten
	 */
	private async keepApart(recs: readonly TreeRecord[]): Promise<boolean> {
		const apart: TreeRecord[] = [];
		const afterMove: string[] = [];
		for (const rec of recs) {
			if (rec.placeholder || this.unsettled(rec) || this.ctx.held.has(rec.fileId) || this.ctx.letGo.has(rec.fileId)) continue;
			const at = this.nowAt(rec);
			// (RECOVER: one that can't be looked at isn't known to be something else.)
			if (at === null || !(await this.ports.fs.stat(at).catch(() => null)) || (await this.stillAsSynced({ ...rec, path: at }))) continue;
			if (!this.movedAway(rec.path)) apart.push(rec);
			else if (!this.takingBack.has(rec.fileId)) afterMove.push(rec.fileId);
		}
		if (afterMove.length) await this.addListed(TAKE_BACK, afterMove, true);
		for (const fileId of afterMove) this.takingBack.add(fileId);
		if (!apart.length) return false;
		// Listed before the records go, as in `takeBack`.
		await this.listToFetch(apart, true);
		for (const { path } of apart) await this.tree.delete(path);
		return true;
	}

	/** Whether a file that is to come again after the vault was emptied has something else in its place, made since: see `keepApart`. */
	private async madeAnew(rec: TreeRecord | undefined): Promise<boolean> {
		return !!rec && !this.ports.deleteBrake && this.takingBack.has(rec.fileId) && this.keepApart([rec]);
	}

	/** The files that say whether the vault, or a folder of it, was emptied: all that aren't there anyway, or all there are. (Not one that was to leave.) */
	private filesHad(): TreeRecord[] {
		const kept = this.keptRecords().filter((r) => !this.isToLeave(r));
		const own = kept.filter((r) => !staysBehind(r.path));
		return own.length ? own : kept;
	}

	/**
	 * What became of a file this device had; null when that says nothing: sync's own doing, a move or a delete under way here, or known to be
	 * missing (it is to come again, or asked about).
	 * @param told - what a missing file is whose delete was told of (`toldGone`, `judged`): nothing, where only what went unseen counts
	 * → NOTE: a further kind of file that isn't at its place, and wasn't taken away either, belongs here.
	 * @param at - where it was looked for (`nowAt`)
	 */
	private foundNow(rec: TreeRecord, now: Stat | null, at: string, told: Found | null = null): Found | null {
		if (now) return now.size === rec.size && now.mtime === rec.mtime ? 'there' : 'other';
		if (this.unsettled(rec) || this.isWanted(rec) || this.heldDeletes.has(rec.fileId)) return null;
		if (this.isTold(rec)) return told;
		if (this.tree.leftFile(rec.fileId)) return 'gone';
		return this.ctx.movingFrom(rec.path) || this.goesNow(at) ? null : 'gone';
	}

	/**
	 * Whether a folder may have been emptied, or so much is missing that the brake asks: files of each are looked for, picked from all over
	 * it, until it can't have been (`mayBeEmptied`). Also when one can't be looked at: only a listing says how much else can't.
	 * @param told - see `foundNow`
	 */
	private async seemsEmptied(files: readonly TreeRecord[], into?: ReadonlySet<string>, told: Found | null = null): Promise<boolean> {
		const had = this.byPlace(files);
		const looksAt = foldersThatCount(had.keys());
		if (into) for (const folder of looksAt.keys()) if (!into.has(folder)) looksAt.delete(folder);
		const seen = new Map([...looksAt.keys()].map((folder) => [folder, { there: 0, gone: 0 }]));
		const found = new Map<string, Found>();
		const stillUnseen = new Set<Unseen>();
		for (const [at, rec] of spread([...had])) {
			if (!looksAt.size) break;
			const folders = foldersOf(at).filter((folder) => looksAt.has(folder));
			const part = this.unseen.find(({ path }) => within(at, path));
			if (!folders.length || (part && stillUnseen.has(part))) continue;
			let stat: Stat | null = null;
			try {
				if (!this.tree.leftFile(rec.fileId)) stat = await this.ports.fs.stat(at);
			} catch {
				if (!part) return true;
				stillUnseen.add(part);
				continue;
			}
			const now = this.foundNow(rec, stat, at, told);
			if (now) found.set(at, now);
			if (!now || now === 'other') continue;
			for (const folder of folders) {
				const count = seen.get(folder)!;
				count[now]++;
				if (!mayBeEmptied(looksAt.get(folder)!, count)) looksAt.delete(folder);
			}
		}
		const all = seen.get('');
		return takenAway(found).gone.size > 0 || (!!all && files.length >= this.brake.min && all.gone > all.there);
	}

	/** As `noticeEmptied`, before files from elsewhere are written where none is: only the folders they go into are looked at. */
	private async noticeBefore(coming: readonly { fileId: string; path: string }[]): Promise<void> {
		if (this.ports.deleteBrake) return;
		if (this.toldGone.size) await this.countFirst();
		const into = new Set<string>();
		for (const { fileId, path } of coming) {
			const rec = this.tree.byFile(fileId);
			const at = rec && this.nowAt(rec);
			if (at === path && !(await this.mayBeGone(path))) continue;
			// (Moved elsewhere, it goes from one folder into the other.)
			for (const folder of [...foldersOf(at ?? path), ...foldersOf(path)]) into.add(folder);
		}
		if (into.size && (await this.noticeEmptied({ into }))) this.queuePass();
	}

	/** Of missing files whose deletes are to be asked about, those held back now: nobody said that they are meant (`FlushOptions`). */
	private heldBack(gone: readonly TreeRecord[]): TreeRecord[] {
		if (this.deletesAllowed) return [];
		const named = new Set([...this.named.values()].flat().map(({ is }) => is));
		const rest = gone.filter((r) => !named.has(r.path) && !this.answered.has(r.fileId));
		// (By name, all others wait. After a yes, the few that went missing since go along, as they would have by themselves.)
		return this.answered.size && !this.named.size && !this.trips(rest) ? [] : rest;
	}

	/** The new files the last scan met: one still not in the vault, a login refused say, isn't where a file deleted later went. */
	private newBefore: ReadonlySet<string> = new Set();

	/** Whether a missing file may be a new one of its name. Not a placeholder, nor one whose delete was refused and told of already. */
	private mayBeWrittenTo(rec: TreeRecord): boolean {
		return !rec.placeholder && this.ctx.refused.get(rec.path) !== REFUSED_DELETE;
	}

	/**
	 * Whether nothing is at a path any more. One that can't be looked at (behind a link, in a folder closed to this program) isn't known
	 * to be gone: whatever is done with that file next fails for it alone, and says why.
	 */
	private async isGone(path: string): Promise<boolean> {
		try {
			return !(await this.ports.fs.stat(path));
		} catch {
			// RECOVER: as above.
			return false;
		}
	}

	/** As `isGone`, but so is one that can't be looked at: for what may only be done with a file that is there for certain. */
	private async mayBeGone(path: string): Promise<boolean> {
		return !(await this.ports.fs.stat(path).catch(() => null));
	}

	/**
	 * Whether a new file may hold what a synced one did, going by its text. What can't be told by that (an image, a file of an exact
	 * folder, a very long text, one that can't be read) may: taken for the same file it stays closed to those the old one was closed to.
	 */
	private async mayHoldTextOf(rec: TreeRecord, path: string): Promise<boolean> {
		const was = await this.ports.store.get<string>(`${rec.kind === 'note' ? 'text' : 'base'}:${rec.fileId}`);
		if (was === undefined || was.length > BASE_TEXT_MAX) return true;
		let now: string;
		try {
			const stat = await this.ports.fs.stat(path);
			if (!stat || stat.size > BASE_TEXT_MAX) return true;
			now = await this.ports.fs.readText(path);
		} catch {
			// RECOVER: it may. Its own look says that it can't be read.
			return true;
		}
		return alikeTexts(was, now);
	}

	/** Whether a new file may be a synced one that is missing, by its name or its size and time: a scan sees them all, and says. */
	private async mayBeMovedHere(file: Entry): Promise<boolean> {
		if (this.newBefore.has(file.path) || !syncs(classify(this.ctx, file.path))) return false;
		const name = nameOf(file.path);
		for (const rec of this.tree.all()) {
			const same = nameOf(rec.path) === name || (rec.size > 0 && rec.size === file.size && rec.mtime === file.mtime);
			if (!same || !this.mayBeWrittenTo(rec) || this.ctx.movingFrom(rec.path)) continue;
			if (await this.isGone(rec.path)) return true;
		}
		const same = this.gone ? [...(await this.gone.alike(file)).same.keys()] : [];
		return same.some((fileId) => !!this.tree.byFile(fileId));
	}

	/** The new files that deletes of the last scan wait for (see `whereTheyWent`). */
	private goesAfter: string[] = [];
	/** The missing files those deletes are of. */
	private waitsWithIt: TreeRecord[] = [];

	/** The files missing here, where each one that moved went, and the new ones, as `findMoved` last saw them (null: not looked yet). */
	private missingNow: { gone: ReadonlySet<string>; movedTo: ReadonlyMap<string, string>; fresh: readonly Entry[] } | null = null;

	/**
	 * @description Before the log's word of a file is taken on an agent's machine: missing where its record has it, it may have been moved
	 *   with nothing having looked since. Its record goes along then, so a change, a delete or a lost access finds the file.
	 * → KEY: otherwise the record goes alone, the moved copy looks like a new file, and what someone deleted is back for everyone, open
	 *   though it was Private.
	 * @param goes - the log says it's deleted, or that this workspace may not see it any more
	 */
	private async findMoved(fileId: string, goes: boolean): Promise<void> {
		const rec = this.tree.byFile(fileId);
		// Its copies are looked for whatever became of its record since: another file may have its path by now.
		if (goes && this.copiesLeft.has(fileId)) return this.putCopiesAside(fileId, rec, (this.missingNow ??= await this.lookForMissing()).fresh);
		if (!rec || rec.placeholder || !this.api.forAgent || !(await this.isGone(rec.path))) return;

		const seenAt = this.missingNow?.movedTo.get(fileId);
		const seen = this.missingNow?.gone.has(fileId) && (seenAt === undefined || (!this.tree.get(seenAt) && !(await this.isGone(seenAt))));
		if (!seen) await this.lookUntilStill(fileId);
		const { movedTo, fresh } = this.missingNow!;
		const to = movedTo.get(fileId);
		const at = fresh.find((e) => e.path === to);
		// (Known by its text alone, it's kept aside, as a copy is, rather than removed as the file itself.)
		const sure = !!at && (nameOf(at.path) === nameOf(rec.path) || (at.size === rec.size && at.mtime === rec.mtime));
		if (to === undefined || (goes && !sure)) {
			await (goes ? this.gone!.taken(rec, false) : this.gone!.missing([rec]));
			if (goes) await this.putCopiesAside(fileId, rec, fresh);
			return;
		}
		await this.moveHere([{ rec, to }]);
		// The next one sends the move. (This one may be past that.)
		this.queuePass();
	}

	/**
	 * Looks for what is missing here until where this file is now still holds once the look is over: it may be moved on meanwhile.
	 * → KEY: its record would go to a place with nothing at it otherwise, and the file itself be a new one, that may be one somebody
	 *   deleted: held back for good.
	 * @throws when it never stands still: the log's entry waits for the next pass (`retryRemote`)
	 */
	private async lookUntilStill(fileId: string): Promise<void> {
		for (let looks = 0; looks < MOVED_ON_LOOKS; looks++) {
			this.missingNow = await this.lookForMissing();
			const at = this.missingNow.movedTo.get(fileId);
			if (at === undefined || !(await this.isGone(at))) return;
		}
		throw new Error("It's being moved each time it's looked for. Tried again at each pass.");
	}

	private async lookForMissing(): Promise<NonNullable<SyncEngine['missingNow']>> {
		const entries = await this.ports.fs.list();
		this.ctx.gitRepos = this.ports.fs.gitRepos();
		const onDisk = new Set(entries.map((e) => e.path));
		const missing = (recs: TreeRecord[]) => recs.filter((r) => !onDisk.has(r.path));
		const fresh = this.unknownFiles(entries);
		const { moved } = await this.whereTheyWent(missing(this.keptRecords()), fresh, true);
		// (One that went up as a new file already is taken back by a scan.)
		const there = moved.filter(({ to }) => !this.tree.get(to));
		return { gone: new Set(missing(this.tree.all()).map((r) => r.fileId)), movedTo: new Map(there.map(({ rec, to }) => [rec.fileId, to])), fresh };
	}

	/**
	 * Keeps aside every new file that may be a copy of a synced one that is missing here and now goes from the vault, or from what this
	 * workspace may see, where it wasn't clear enough that it was moved there. Sent as new files they would bring it back.
	 * → KEY: judged by what it holds, each time anew (`LatelyGone.alike`). One that can't be put aside yet may be saved again or moved,
	 *   and a new file may be made where it was.
	 * @param rec - its record, unless another file has its path by now
	 */
	private async putCopiesAside(fileId: string, rec: TreeRecord | undefined, fresh: readonly Entry[]): Promise<void> {
		let failed: unknown;
		for (const entry of fresh) {
			const { path, size } = entry;
			const same = (await this.gone!.alike(entry, this.missingNow?.gone)).same.has(fileId);
			// By the list in hand: a look at the disk for each new file and each one that goes would take hours for many of both.
			const named = !!rec && nameOf(path) === nameOf(rec.path);
			if (!same && !named && (!rec || rec.size === 0 || size !== rec.size)) continue;
			try {
				const seen = await this.ports.fs.stat(path);
				if (!seen || this.tree.get(path)) continue;
				if (same || (named ? await this.mayHoldTextOf(rec, path) : await this.holdsSame(path, rec!))) await putAside(this.ctx, path, (await this.ctx.transfers.hashFile(path)).hash, seen);
			} catch (e) {
				failed ??= e;
			}
		}
		// (One that may be it, and that the list leaves out as it can't be looked at: its folder is a link now, say.)
		for (const path of this.gone!.newOnes(fileId)) if (!fresh.some((e) => e.path === path)) await this.ports.fs.stat(path).catch((e: unknown) => (failed ??= e));
		if (failed === undefined) return void this.copiesLeft.delete(fileId);
		// PROPAGATE: the log's entry waits (`retryRemote`). Until it's through, what may be that file stays here (`LatelyGone.why`).
		this.copiesLeft.add(fileId);
		throw failed;
	}

	/**
	 * Files that go from the vault, or from what this workspace may see, and are missing here, with a copy that couldn't be kept aside
	 * (locked, or not to be read), by id. Every pass tries again before its scan. Stored with that (`saveRetries`).
	 */
	private readonly copiesLeft = new Set<string>();

	/** Whether a file is where it is now as it was last synced. (RECOVER: one that can't be looked at isn't known to have changed.) */
	private async holdsAsSynced(rec: TreeRecord): Promise<boolean> {
		const at = this.placeOf(rec);
		try {
			const stat = await this.ports.fs.stat(at);
			return !stat || unchanged(rec, stat) || (await this.holdsSame(at, rec));
		} catch {
			return true;
		}
	}

	private async holdsSame(path: string, rec: TreeRecord): Promise<boolean> {
		return rec.kind === 'note' ? (await textHash(await this.ports.fs.readText(path))) === rec.hash : this.diskHashIs(path, rec.hash);
	}

	/**
	 * Sends one file's rename, and moves its record when the server took it. Returns the refusal's code, or null.
	 * A file whose content changed elsewhere, with that change not here yet (it was moved while it came down), is
	 * renamed as it now is: refused, it would become two files. Its record stays behind, so the look after a move
	 * brings the change to where the file went.
	 * @param made - how the move came about. One that nothing told of (`unseen`) isn't sent for a file that was moved there meanwhile, and nothing
	 *   else: what is on this disk may be one of those moves, taken in right before Obsidian ended.
	 */
	private async sendRename(rec: TreeRecord, to: string, made: Made): Promise<ErrorCode | null> {
		const send = async (base: number) => (await this.api.commit([{ op: 'rename', fileId: rec.fileId, to, base, ...asMade(made) }]))[0];
		let result = await send(rec.placeholder?.version ?? rec.version);
		const newer = !result.ok && result.code === 'conflict' && rec.kind === 'blob' && !rec.placeholder ? result.current : undefined;
		const behind = newer && !newer.deleted && foldPath(newer.path) === foldPath(rec.path) && !(made.unseen && newer.hash === rec.hash);
		if (behind) result = await send(newer.version);
		// The record as it is now (downloaded or re-recorded meanwhile, perhaps), moved.
		const now = this.tree.byFile(rec.fileId) ?? rec;
		// It's there already: the server took the move before, and its answer was lost with the connection.
		const there = !result.ok && result.code === 'conflict' ? result.current : undefined;
		if (there && !there.deleted && there.fileId === rec.fileId && there.path === to) {
			const edited = rec.kind === 'blob' && !rec.placeholder && there.hash !== rec.hash;
			await this.tree.set(edited ? { ...now, path: to, version: rec.version, mtime: -1 } : movedRecord({ ...now, path: rec.path }, to, there.version));
			return null;
		}
		if (!result.ok) return result.code;
		const moved = behind ? { ...now, path: to, version: rec.version, mtime: -1 } : movedRecord({ ...now, path: rec.path }, to, result.version);
		await this.tree.set(moved);
		await this.wantWholeIfKept(moved);
		return null;
	}

	/**
	 * A placeholder whose disk file was moved to \`at\` downloads there: put back at its own path, downloaded, and
	 * moved again. Offline it stays a placeholder, and neither path is sent: the scan pairs the two again on the next
	 * pass (`sortOutPlaceholders`) and tries once more.
	 */
	private async bringDownInPlace(rec: TreeRecord, at: string): Promise<void> {
		if (!(await this.isGone(rec.path))) return;
		// Over the mobile-data limits: as offline, nothing is moved, and no request is made (the scan tries again).
		const why = rec.kind === 'note' || !rec.placeholder ? null : await this.mobile.waitsFor(rec.placeholder.size);
		if (why) return this.mobile.hold(at, why);
		// Reachable first: offline nothing is moved (Obsidian reports every rename back, and a move undone and redone
		// on each report would loop until the network returns).
		try {
			await this.api.file(rec.fileId);
		} catch (e) {
			if (!transient(e)) this.events.emit('error', { message: e instanceof Error ? e.message : String(e), path: at });
			return;
		}
		// Tried once per pass: the moves below are reported back by Obsidian, and a download that keeps failing must not
		// be retried on each report (cleared when the scan starts, which tries again).
		if (this.carried.has(rec.fileId)) return;
		this.carried.add(rec.fileId);
		await this.ports.fs.rename(at, rec.path);
		try {
			await this.downloadPlaceholder(rec);
		} catch (e) {
			// Offline, or over the mobile-data limits: left a placeholder, tried again by the scan (see the comment
			// above). Anything else is reported, so a file that keeps waiting doesn't do so silently.
			if (!transient(e) && !(e instanceof WaitingForWifi)) this.events.emit('error', { message: e instanceof Error ? e.message : String(e), path: at });
		} finally {
			if (!(await this.ports.fs.stat(at))) await this.ports.fs.rename(rec.path, at);
		}
	}

	/** Placeholders \`bringDownInPlace\` has tried to carry this pass (see there). */
	private readonly carried = new Set<string>();

	private async placeholderMoves(): Promise<StandInMove[]> {
		return (await this.ports.store.get<StandInMove[]>(PLACEHOLDER_MOVES)) ?? [];
	}

	/** Where the server has the stand-ins that moved here, by their ids (`PLACEHOLDER_MOVES`): asked where nothing can be waited for. */
	private standInsFrom = new Map<string, string>();

	private async keepPlaceholderMoves(moves: StandInMove[]): Promise<void> {
		this.standInsFrom = new Map(moves.map((m) => [m.fileId, m.from]));
		await this.ports.store.set(PLACEHOLDER_MOVES, moves);
	}

	/** A placeholder moved in the vault (see movePlaceholdersHere). */
	private movePlaceholderHere(rec: TreeRecord, to: string, made: Made): Promise<void> {
		return this.movePlaceholdersHere([{ rec, to }], made);
	}

	/**
	 * Placeholders moved in the vault: their records move now, and each move is written down (with the file's path on
	 * the server) until the server has it. \`resendPlaceholderMoves\` sends them, now and before each pass's scan.
	 * A record still at a destination belongs to a file deleted here and not sent yet (the disk can hold one file at a
	 * path): its delete is written down too, rather than lost under the moved record. (One that is known as deleted here,
	 * `TreeRecord.deletedHere`, stays as it is, and goes first as well.)
	 */
	private async movePlaceholdersHere(list: { rec: TreeRecord; to: string }[], made: Made): Promise<void> {
		if (!list.length) return;
		const moves = await this.placeholderMoves();
		const deletes = await this.placeholderDeletes();
		// A file kept whole may only have moved on from there, the server not told of that yet: no delete. Its record goes along now too.
		const going = list.flatMap((move) => {
			const before: typeof list = [];
			for (let at = move.to; ; ) {
				const there = this.tree.get(at);
				const next = there && this.nowAt(there);
				if (!there || !next || next === at || [...list, ...before].some(({ rec }) => rec.fileId === there.fileId)) break;
				before.unshift({ rec: there, to: next });
				at = next;
			}
			return [...before, move];
		});
		for (const { rec, to } of going) {
			const there = this.tree.get(to);
			// (On a person's device it's counted first, and goes by its id: `freeNames`.)
			if (there && there.fileId !== rec.fileId && this.mayLeave(there)) {
				this.leave(there);
				await this.tree.keepLeft(there.fileId);
			} else if (there && there.fileId !== rec.fileId) {
				deletes.push({ fileId: there.fileId, base: there.placeholder?.version ?? there.version, has: await seenHere(this.ctx, there), was: { path: there.path, hash: (there.placeholder ?? there).hash } });
				await this.tree.delete(there.path);
			}
			// (One that goes along goes by its own moves, never by what was known at this one.)
			const by = list.some((move) => move.rec.fileId === rec.fileId) ? made : allMade(this.madeBy(rec.path));
			if (!moves.some((m) => m.fileId === rec.fileId)) moves.push({ fileId: rec.fileId, from: rec.path, ...asMade(by) });
			// Its own time and size (see movedRecord): a write since the move is then read as one.
			await this.tree.set({ ...rec, path: to });
			// (What failed there was another file.)
			this.clearFailure(to);
		}
		await this.ports.store.set(PLACEHOLDER_DELETES, deletes);
		await this.keepPlaceholderMoves(moves);
	}

	private async placeholderDeletes(): Promise<StandInDelete[]> {
		return (await this.ports.store.get<StandInDelete[]>(PLACEHOLDER_DELETES)) ?? [];
	}

	/**
	 * Sends what \`movePlaceholdersHere\` wrote down: first the deletes, then the moves, in rounds. A move refused
	 * because another waiting move still holds its path (two notes swapped, or moved along a chain) waits for a later
	 * round; when nothing else can go (a swap), one of them goes to a free name first. Any other refusal (a read-only
	 * shared file) puts it back where it was, if that place is free. Offline, everything stays written down and the
	 * scan leaves those paths alone.
	 */
	private async resendPlaceholderMoves(): Promise<void> {
		// (Not of one that came down again meanwhile, as others had changed it.)
		const listed = await this.placeholderDeletes();
		const deletes = listed.filter((d) => !this.tree.byFile(d.fileId));
		const isBack = ({ base, was }: StandInDelete, file: Pick<FileMeta, 'fileId' | 'path' | 'kind' | 'version' | 'hash'>) =>
			this.ctx.cameBack({ fileId: file.fileId, path: was?.path ?? file.path }, file.version === base || (file.kind === 'blob' && file.hash !== was?.hash));
		if (deletes.length < listed.length) {
			for (const d of listed) {
				const rec = this.tree.byFile(d.fileId);
				if (rec) isBack(d, { ...rec, ...rec.placeholder });
			}
			await this.ports.store.set(PLACEHOLDER_DELETES, deletes);
		}
		if (deletes.length) {
			try {
				const results = await this.api.commit(deletes.map((d) => ({ op: 'delete' as const, fileId: d.fileId, base: d.base, has: d.has })));
				// (Words that nobody here has seen: the log may have told of them before.)
				const kept = results.flatMap((r) => (!r.ok && r.code === 'conflict' && r.current && !r.current.deleted ? [r.current] : []));
				for (const file of kept) isBack(deletes.find((d) => d.fileId === file.fileId)!, file);
				await this.listToFetch(kept.filter((file) => file.kind === 'note'));
			} catch (e) {
				if (!transient(e)) this.events.emit('error', { message: e instanceof Error ? e.message : String(e) });
				return;
			}
			// Sent, refused or not: a refused delete (changed elsewhere meanwhile) comes back through the log.
			await this.ports.store.set(PLACEHOLDER_DELETES, []);
		}

		try {
			const moved = (await this.placeholderMoves()).flatMap((m) => this.tree.byFile(m.fileId) ?? []);
			await this.freeNames(moved.map((rec) => ({ from: this.standInsFrom.get(rec.fileId)!, to: rec.path, file: true as const })));
		} catch (e) {
			if (!transient(e)) throw e;
			return;
		}
		// (Not one that a waiting move takes along by its name here: `leaveFirst`.)
		const all = await this.placeholderMoves();
		let left = all.filter((m) => {
			const rec = this.tree.byFile(m.fileId);
			return !rec || rec.placeholder || movedBy(this.owedNow, rec.path) === rec.path;
		});
		const sent = new Set(left.map((m) => m.fileId));
		// (With those that came in meanwhile.)
		const settle = async () => this.keepPlaceholderMoves([...(await this.placeholderMoves()).filter((m) => !sent.has(m.fileId)), ...left]);
		for (let round = 0; left.length && round <= left.length; round++) {
			const sendable = left.filter((m) => {
				const rec = this.tree.byFile(m.fileId);
				return rec && rec.path !== m.from;
			});
			// Gone here, or moved back to where the server has it: nothing to send.
			left = sendable;
			if (!left.length) break;
			const ops: CommitOp[] = left.map((m) => {
				const rec = this.tree.byFile(m.fileId)!;
				return { op: 'rename', fileId: m.fileId, to: rec.path, base: rec.placeholder?.version ?? rec.version, ...asMade(m) };
			});
			let results: Awaited<ReturnType<Api['commit']>>;
			try {
				results = [];
				for (let i = 0; i < ops.length; i += LIMITS.commitBatch) results.push(...(await this.api.commit(ops.slice(i, i + LIMITS.commitBatch))));
			} catch (e) {
				if (!transient(e)) this.events.emit('error', { message: e instanceof Error ? e.message : String(e) });
				return settle();
			}
			const waiting: typeof left = [];
			const held = new Set(left.map((m) => m.from.toLowerCase()));
			for (const [i, m] of left.entries()) {
				const result = results[i];
				const rec = this.tree.byFile(m.fileId)!;
				if (result.ok) {
					await this.tree.set(movedRecord({ ...rec, path: m.from }, rec.path, result.version));
					continue;
				}
				// (A file kept whole, edited elsewhere meanwhile: it goes there as it now is.)
				const code = result.code === 'conflict' && !rec.placeholder ? await this.sendRename({ ...rec, path: m.from }, rec.path, m) : result.code;
				if (!code) continue;
				// Its new path is still another waiting move's old one: after that one goes.
				if (code === 'path-taken' && held.has(rec.path.toLowerCase())) {
					waiting.push(m);
					continue;
				}
				if (!rec.placeholder && (code === 'not-found' || (!result.ok && result.current?.deleted))) {
					// Deleted there, or closed to this person: as in `moveKept`.
					await renamedAndGone(this.ctx, { ...rec, path: m.from }, rec.path, code === 'not-found');
					await this.forget(rec);
					this.ctx.again(rec.path);
					continue;
				}
				const isPutBack = !(await this.mayBeGone(rec.path)) && (await this.isGone(m.from)) && !this.tree.get(m.from);
				if (isPutBack) {
					await this.ports.fs.rename(rec.path, m.from);
					await this.tree.set({ ...rec, path: m.from });
				}
				this.events.emit('refused', { path: isPutBack ? m.from : rec.path, code });
			}
			// Nothing went this round, so the rest wait on each other (a swap): one goes to a free name on the server.
			if (waiting.length && waiting.length === left.length) {
				try {
					waiting[0] = await this.outOfTheWay(waiting[0]);
				} catch (e) {
					if (!transient(e)) this.events.emit('error', { message: e instanceof Error ? e.message : String(e) });
					left = waiting;
					return settle();
				}
			}
			left = waiting;
		}
		await settle();
	}

	/** A placeholder that moved here goes to a free name on the server, as the one it has here isn't free there yet. Refused, it stays where it was. */
	private async outOfTheWay(move: StandInMove): Promise<StandInMove> {
		const rec = this.tree.byFile(move.fileId)!;
		const aside = asideOf(rec.path);
		const [r] = await this.api.commit([{ op: 'rename', fileId: move.fileId, to: aside, base: rec.placeholder?.version ?? rec.version, ...asMade(move) }]);
		if (!r.ok) return move;
		await this.tree.set(movedRecord({ ...rec, path: move.from }, rec.path, r.version));
		return { ...move, from: aside };
	}

	/**
	 * Placeholders that moved here leave the names the server has them at, where files kept whole are given these now: their own moves would only
	 * go after those (`resendPlaceholderMoves`), and the names seem taken by somebody else until then.
	 */
	private async standInsLeave(given: readonly { rec: TreeRecord; to: string }[]): Promise<void> {
		const names = new Map(given.map(({ rec, to }) => [to.toLowerCase(), rec.fileId]));
		// (Not one that gets its own name back.)
		const leaves = (fileId: string, from: string) => names.has(from.toLowerCase()) && names.get(from.toLowerCase()) !== fileId;
		if (![...this.standInsFrom].some(([fileId, from]) => leaves(fileId, from))) return;
		const moves = await this.placeholderMoves();
		for (const [i, move] of moves.entries()) {
			const rec = this.tree.byFile(move.fileId);
			if (!rec || rec.path === move.from || !leaves(move.fileId, move.from)) continue;
			const send = async (as: TreeRecord) => this.sendRename({ ...as, path: move.from }, rec.path, move);
			let refused = await send(rec);
			// (Written into elsewhere meanwhile, which says nothing against its move.)
			const file = refused === 'conflict' && rec.placeholder ? await this.fileById(move.fileId) : null;
			if (file && !file.deleted && foldPath(file.path) === foldPath(move.from)) {
				const now = { ...rec, placeholder: { ...rec.placeholder, version: file.version, hash: file.hash, size: file.size } };
				await this.tree.set(now);
				refused = await send(now);
			}
			moves[i] = !refused ? { ...move, from: rec.path } : refused === 'path-taken' ? await this.outOfTheWay(move) : move;
			await this.keepPlaceholderMoves(moves);
		}
	}

	/** Whether a placeholder's move is written down and not yet on the server. */
	private async moveWaiting(fileId: string): Promise<boolean> {
		return (await this.placeholderMoves()).some((m) => m.fileId === fileId);
	}

	/**
	 * Sorts out placeholders missing from their path and the new files that are them, moved while the vault wasn't
	 * watching (a file manager, Obsidian closed, or a move reported as a delete plus a create). Taken apart, such a
	 * move would read as a delete of the whole file plus a new file holding only the placeholder.
	 *
	 * A new file is a missing placeholder moved when it has the placeholder's size, modified time and content: a move
	 * keeps all three, and a file made new (an empty note, a note from a template) gets a fresh modified time.
	 * - **moved:** paired by file name (a folder moved keeps its files' names), else when only one pairing is
	 *   possible. Sent as renames.
	 * - **carried:** paired, but the new path can't hold it as it is (another kind, `.md` to `.txt`, or a part that
	 *   doesn't sync): the real content is downloaded into it first, then it syncs as an ordinary file.
	 * - **restored:** still ambiguous (identical placeholders moved and renamed in one go): put back where they were.
	 *   They are byte for byte the same, so undoing the move loses nothing, where a guess could swap two files.
	 * - **rewritten:** a new file with the same name and the same non-empty content but not the same time, at a path
	 *   that syncs: as likely as not a move by copying and deleting. The missing placeholder is written again at its
	 *   own path rather than deleted, and the new file is new.
	 * Missing placeholders that are none of these are real deletes. Files in Obsidian's `.trash` are never any of
	 * them: a placeholder moved there was deleted.
	 *
	 * → GOTCHA: this is a guess, made only for moves the vault didn't report. Moves Obsidian reports are written
	 *   down and win (`movePlaceholderHere`). A move made outside Obsidian that also changes the file before the
	 *   next pass (a git checkout with edits) still reads as a delete plus a new file.
	 */
	private async sortOutPlaceholders(
		gone: TreeRecord[],
		entries: { path: string; size: number; mtime: number }[]
	): Promise<{ moved: Map<TreeRecord, string>; carried: Map<TreeRecord, string>; restored: Map<TreeRecord, string>; rewritten: Set<TreeRecord> }> {
		const result = { moved: new Map<TreeRecord, string>(), carried: new Map<TreeRecord, string>(), restored: new Map<TreeRecord, string>(), rewritten: new Set<TreeRecord>() };
		// (Not one asked about whose place can't be seen now: nothing can be put back there, or known to have left.)
		// (Nor one known as deleted: that it wasn't moved was seen then. An empty new file is as empty as many a stand-in.)
		let lost = gone.filter((r) => r.placeholder && !this.outOfSight(r.path) && !this.tree.leftFile(r.fileId));
		if (!lost.length) return result;
		const fresh = entries.filter((e) => !this.tree.get(e.path) && !e.path.startsWith(TRASH));
		let found: { path: string; recs: TreeRecord[] }[] = [];
		for (const e of fresh) {
			const recs = await this.samePlaceholders(e.path, e, lost);
			if (recs.length) found.push({ path: e.path, recs });
		}
		const pair = (r: TreeRecord, path: string) => {
			(this.movesAsIs(r, path) ? result.moved : result.carried).set(r, path);
			lost = lost.filter((x) => x !== r);
			found = found.filter((f) => f.path !== path).map((f) => ({ ...f, recs: f.recs.filter((x) => x !== r) }));
		};
		const name = (path: string) => path.slice(path.lastIndexOf('/') + 1).toLowerCase();
		const pairWhere = (fits: (r: TreeRecord, path: string) => boolean) => {
			for (const r of [...lost]) {
				const places = found.filter((f) => f.recs.includes(r) && fits(r, f.path));
				const rivals = lost.filter((x) => places.length === 1 && places[0].recs.includes(x) && fits(x, places[0].path));
				if (places.length === 1 && rivals.length === 1) pair(r, places[0].path);
			}
		};
		pairWhere((r, path) => name(r.path) === name(path));
		pairWhere(() => true);

		const byPath = (a: { path: string }, b: { path: string }) => a.path.localeCompare(b.path);
		for (const r of [...lost].sort(byPath)) {
			const place = found.find((f) => f.recs.includes(r));
			if (!place) continue;
			result.restored.set(r, place.path);
			found = found.filter((f) => f !== place);
			lost = lost.filter((x) => x !== r);
		}

		// Only what a copy-and-delete leaves: the same file name, a path that syncs, and content (an empty placeholder
		// can't be told from any empty file, so an empty one missing is a delete).
		const used = new Set([...result.moved.values(), ...result.carried.values(), ...result.restored.values()]);
		for (const r of lost) {
			if (r.size === 0) continue;
			for (const e of fresh) {
				if (used.has(e.path) || e.size !== r.size || name(e.path) !== name(r.path) || !syncs(classify(this.ctx, e.path))) continue;
				if ((await this.samePlaceholders(e.path, { size: e.size, mtime: r.mtime }, [r])).length) {
					result.rewritten.add(r);
					break;
				}
			}
		}
		return result;
	}

	/**
	 * Acts on what `sortOutPlaceholders` made of the files missing from the disk (`gone`) and the disk's files
	 * (`entries`): moves go up (one the server refuses is undone), rewritten placeholders are written again, ambiguous
	 * moves are put back, and carried ones come down at their new place.
	 * @returns the files of `gone` none of that explains: deleted here (or, carried and still a placeholder because
	 *   the server can't be reached, left for the next scan, so not among them)
	 */
	private async settleMissingPlaceholders(gone: TreeRecord[], entries: { path: string; size: number; mtime: number }[]): Promise<TreeRecord[]> {
		const sorted = await this.sortOutPlaceholders(gone, entries);
		// A move the server refuses (a read-only shared file) is undone, like one that can't be told apart.
		for (const [rec, to] of sorted.moved) {
			const refused = await this.sendRename(rec, to, this.api.forAgent ? {} : { unseen: true });
			if (!refused) continue;
			sorted.restored.set(rec, to);
			this.events.emit('refused', { path: rec.path, code: refused });
		}
		for (const rec of sorted.rewritten) {
			const head = rec.kind === 'note' ? ((await this.ports.store.get<string>(`text:${rec.fileId}`)) ?? '') : '';
			await this.writePlaceholder(rec.path, rec.fileId, rec.kind, head, rec.placeholder!, null);
		}
		for (const [rec, from] of sorted.restored) if (await this.isGone(rec.path)) await this.ports.fs.rename(from, rec.path);
		for (const [rec, to] of sorted.carried) await this.bringDownInPlace(rec, to);
		// Carried and still a placeholder (offline): neither half is sent; the next scan tries again.
		const waiting = (r: TreeRecord) => sorted.carried.has(r) && !!this.tree.byFile(r.fileId)?.placeholder;
		return gone.filter((r) => !sorted.moved.has(r) && !sorted.restored.has(r) && !sorted.rewritten.has(r) && !waiting(r));
	}

	/**
	 * A placeholder deleted here (`gone`), or a new file that may be one moved here (`created`), waits a moment
	 * (`PLACEHOLDER_SETTLE_MS`) for the other half of a move to show, then `checkPlaceholders` sorts them out: one
	 * check for a burst of them. Before, they waited for the next scan, up to a minute.
	 */
	private checkPlaceholdersSoon(gone: { path: string; told: ToldGone } | null, created: string | null): void {
		// What the check itself leaves unexplained (a move to carry while offline) waits for the scan: checking again
		// each second would only list the disk again.
		if (this.checkingPlaceholders) return;
		if (gone !== null) this.placeholdersGone.set(gone.path, gone.told);
		if (created !== null) this.maybeMoved.add(created);
		this.placeholderCheck?.();
		this.placeholderCheck = this.clock().after(PLACEHOLDER_SETTLE_MS, () => {
			this.placeholderCheck = null;
			if (this.started) this.enqueue(() => this.checkPlaceholders());
		});
	}

	/**
	 * Sorts out the placeholders deleted here and the new files that may be them moved, as the scan does
	 * (`sortOutPlaceholders`), against the whole disk: a placeholder moved into a folder Obsidian doesn't watch
	 * (a hidden one) is still found. Those none of it explains are real deletes and go up now; the new files that
	 * waited are looked at again.
	 * → NOTE: only placeholders reported deleted are deleted here. One gone without a word (Obsidian closed) waits
	 *   for the scan, where the delete brake can stop a whole folder going at once.
	 */
	private async checkPlaceholders(): Promise<void> {
		if (!(await this.loaded())) return;
		const reported = new Map(this.placeholdersGone);
		const created = [...this.maybeMoved];
		// A scan since did it all (see `scan`).
		if (!reported.size && !created.length) return;
		this.placeholdersGone.clear();
		this.maybeMoved.clear();
		const entries = await mendWrites(this.ctx, await this.listDisk());
		const onDisk = new Set(entries.map((e) => e.path));
		const stats = new Map(entries.map((e) => [e.path, e]));
		const candidates = (r: TreeRecord) => {
			if (reported.has(r.path)) return true;
			return created.some((path) => stats.get(path)?.size === r.size && stats.get(path)?.mtime === r.mtime);
		};
		const missing = this.standIns().filter((r) => !onDisk.has(r.path) && candidates(r));
		this.checkingPlaceholders = true;
		try {
			const left = await this.settleMissingPlaceholders(missing, entries);
			for (const r of left) {
				if (!reported.has(r.path)) continue;
				this.scanGone.set(r.path, reported.get(r.path)?.was);
				await this.look(r.path);
			}
			for (const path of created) if (onDisk.has(path)) await this.look(path);
		} finally {
			this.checkingPlaceholders = false;
		}
	}

	/** `checkPlaceholders` is running (see `checkPlaceholdersSoon`). */
	private checkingPlaceholders = false;

	/**
	 * The placeholders among `among` that the file at `path` is, moved: same size, modified time and content (hashed
	 * the way each placeholder's record was, so a note renamed to `.txt` still matches).
	 */
	private async samePlaceholders(path: string, stat: { size: number; mtime: number }, among: TreeRecord[]): Promise<TreeRecord[]> {
		const alike = among.filter((r) => r.placeholder && r.size === stat.size && r.mtime === stat.mtime);
		const hashes = new Map<string, string>();
		const same: TreeRecord[] = [];
		for (const r of alike) {
			if (!hashes.has(r.kind)) hashes.set(r.kind, r.kind === 'note' ? await textHash(await this.ports.fs.readText(path)) : (await this.ctx.transfers.hashFile(path)).hash);
			if (hashes.get(r.kind) === r.hash) same.push(r);
		}
		return same;
	}

	/**
	 * Whether a file this device has no record of is a placeholder moved here whose own path is now empty: then it
	 * waits for the scan, which pairs the two (outside the scan, one half of a move can't be told from the other).
	 * (With its own path out of sight, it waits until that can be looked at.)
	 */
	private async mayBeMovedPlaceholder(path: string): Promise<boolean> {
		const stat = await this.ports.fs.stat(path);
		if (!stat) return false;
		const missing: TreeRecord[] = [];
		for (const r of this.standIns()) if (r.size === stat.size && r.mtime === stat.mtime && (await this.mayBeGone(r.path))) missing.push(r);
		return missing.length > 0 && (await this.samePlaceholders(path, stat, missing)).length > 0;
	}

	/** Placeholders the scan found gone for good (no move explains them): `syncPath` may send their delete. With `DeletedHere.was`, where that was told. */
	private scanGone = new Map<string, ToldGone['was']>();

	/** A placeholder now in a part this device keeps whole: it downloads (each pass, until it has). */
	private async wantWholeIfKept(rec: TreeRecord): Promise<void> {
		if (!rec.placeholder || modeFor(rec.path, this.modes) !== 'keep') return;
		await this.addListed(TO_DOWNLOAD, [rec.fileId]);
	}

	/**
	 * Whether some files inside a folder (those `only` picks, if given) still have to come down or be sent: they failed
	 * and wait for the next pass, the server's version of them waits for Wi-Fi, or they are to come down anew (`TO_FETCH`).
	 */
	waitingUnder(dir: string, only: (path: string) => boolean = () => true): boolean {
		const under = dir.endsWith('/') ? dir : dir + '/';
		return [...this.waitingPaths(), ...this.comingAnew(under.slice(0, -1))].some((p) => p.startsWith(under) && only(p));
	}

	/** Every path that waits (see `waitingUnder`), some more than once, but for what comes down anew (`comingAnew`). */
	private waitingPaths(): string[] {
		return [...this.progressOf.failed.keys(), ...[...this.retryRemote.values()].map((k) => k.replace(/^hidden:/, '')), ...this.wifiPaths.values()];
	}

	/**
	 * What is to come down anew inside a folder and isn't here: each file that the last try left for another time, and what the server hasn't
	 * been asked about yet. One whose place is filled counts as here, and so does one in staging: it goes in with its plugin, as soon as nothing
	 * else of that is missing. Of a plugin only what it can't start without: the version in place, if any, is without the rest too.
	 * → KEY: without these, a plugin whose main.js is still to come would be put in place without it, and Oxidian itself wouldn't start any more.
	 * @param dir - the folder; where the server hasn't said yet what is in it, it's taken for a plugin's
	 */
	private comingAnew(dir: string): string[] {
		const parts = [...this.notAsked.keys()];
		const unknown = parts.some((part) => within(dir, part)) ? neededToStart(dir) : [];
		const isNeeded = (path: string) => {
			const plugin = pluginCodeDir(path, this.ctx.configDir);
			return plugin === null || neededToStart(plugin).includes(path);
		};
		return [...this.toCome.values(), ...parts, ...unknown].filter((path) => within(path, dir) && isNeeded(path) && !this.tree.get(path) && !this.ctx.staging!.has(path));
	}

	/**
	 * @description Runs `run`, which writes Oxidian's own code files (its updater), as one step of this engine's work:
	 *   sync neither puts a build in place nor reads one to send it meanwhile, so the two never write the same files at
	 *   once and no device is sent half of an update. What it changed is marked as the updater's, and goes to the vault
	 *   (see `Ports.ownCodeByUpdaterOnly`). It waits for what sync is doing now.
	 *   Of someone who may only read Oxidian's code in the vault, it stays on this device while it is the newer
	 *   (`keepsOwnBuild`): a build still on its way here is then let go of, and looked at again against the new one.
	 * → KEY: `asked` for by the person, it is no dead end. It has its turn between two files of what sync is doing: a first
	 *   sync is one long read, which on a phone may take many starts, and each would end before the update had its turn. Nor
	 *   does it wait for a build of the vault's that is on its way here: that may be held up for good (its content lost on the
	 *   server, no Wi-Fi, this device removed). What it wrote then counts as a change of the build the vault has, when it is
	 *   newer by number (`OwnUpdates.overVaults`), so nothing older is put back over it; else the vault's still comes.
	 * → KEY: that is found out before sync next does anything about these files (`settleOwnCode`), and not here: the server may
	 *   give no answer now, and Oxidian is about to be reloaded, which waits for this engine's end.
	 * → KEY: where no build is in place that could start, and the vault's is still to come, it's done as if `asked`: that one may never come,
	 *   and once Obsidian is closed there is no Oxidian here to fetch it.
	 * @param run - `coming`: another build is on its way here from the vault and hasn't gone in yet, so whatever `run`
	 *   wrote would only be replaced by it (never when `asked`). `isExpected`: whether sync is to put these files here, now: only
	 *   then is a folder without them no sign that Oxidian was uninstalled
	 * @param asked - the person asked for it, just now
	 * @returns what `run` returns
	 * @throws what `run` throws, or loading the engine; and when sync stopped before its turn came: Oxidian may have been
	 *   uninstalled meanwhile, and nothing may be written back into its folder
	 */
	changeOwnCode<T>(run: (coming: boolean, isExpected: () => boolean) => Promise<T>, asked = false): Promise<T> {
		return new Promise((resolve, reject) => {
			const take = async () => {
				try {
					await this.ready;
					if (!this.started) throw new Error('Sync stopped on this device before Oxidian could be updated.');
					const dir = ownCodeDir(this.ctx);
					const known = this.tree.all().map((rec) => rec.path).filter((path) => isOwnCode(this.ctx, path));
					const onItsWay = this.ctx.staging!.coming(dir) || this.waitingUnder(dir, (p) => pluginCodeDir(p, this.ctx.configDir) !== null);
					// (Staged, but for another protocol, it isn't on its way, and still nobody uninstalled anything.)
					const isMissing = (onItsWay || neededToStart(dir).some((path) => this.ctx.staging!.has(path))) && !(await isStartable(this.ctx, dir));
					// (Any file of it that comes down anew is unknown here: what was put in its place would give way to the vault's, among files of a newer build.)
					const asked = turn.asked || isMissing || [...this.toCome.values(), ...this.notAsked.keys()].some((path) => within(path, dir) || within(dir, path));
					const goesIn = asked || this.onlyReads(known);
					const { result, changed } = await this.ctx.ownUpdates!.during(() => run(onItsWay && !goesIn, () => isMissing && this.started), asked);
					if (goesIn && changed) await this.lookAgainAtOwnCode(dir);
					// (Also with a build known in full, and none on its way: a newer one may be in the log, not read yet.)
					if (asked && changed) this.ownCodeSettled = false;
					resolve(result);
				} catch (e) {
					reject(e);
				}
			};
			const turn: CodeTurn = { asked, take };
			this.codeTurns.add(turn);
			this.enqueue(async () => {
				if (this.codeTurns.delete(turn)) await take();
			});
		});
	}

	/** The person asks for what waits for its turn by itself (`changeOwnCode`): it has it as soon as if they had asked from the start. */
	hurryOwnCode(): void {
		for (const turn of this.codeTurns) turn.asked = true;
	}

	/** Whether the person waits for a turn: a moment is due when nothing else is being written. */
	private get codeAsked(): boolean {
		return [...this.codeTurns].some((turn) => turn.asked);
	}

	/** Has what the person asked for done (`changeOwnCode`): to be called where nothing else is being written. Never throws. */
	private async takeCodeTurns(): Promise<void> {
		for (const turn of this.codeTurns) if (turn.asked && this.codeTurns.delete(turn)) await turn.take();
	}

	/**
	 * Lets go of the vault's build of Oxidian that was on its way into `dir`, staged or waiting for Wi-Fi, now that another is
	 * there which the updater put there: each of its files is looked at again, against that one.
	 */
	private async lookAgainAtOwnCode(dir: string): Promise<void> {
		const waiting = [...this.wifiPaths].filter(([, path]) => isOwnCode(this.ctx, path));
		await this.waitForWifi({}, new Set(waiting.map(([fileId]) => fileId)));
		for (const path of [...(await this.ctx.staging!.letGo(dir)), ...waiting.map(([, path]) => path)]) {
			this.mobile.waiting.delete(path);
			this.ctx.again(path);
		}
	}

	/** Whether `paths` are Oxidian's own code, and this person may only read it in the vault (only an admin changes it). */
	private onlyReads(paths: readonly string[]): boolean {
		return paths.every((path) => isOwnCode(this.ctx, path)) && paths.some((path) => this.mayOnlyRead(path));
	}

	/**
	 * @description Whether the server last said this person may only read the file at `path` (synced here), without
	 *   opening it: an editor that can't be bound live is kept from typing the server would refuse.
	 * → GOTCHA: a level changed with nothing else about the file is never in the log; it's learned only when the note
	 *   is next opened, a save of it is refused, the file next changes, or `checkLevel` asks. Until then this says
	 *   what it said before (and nothing, on a device synced before levels were kept).
	 */
	mayOnlyRead(path: string): boolean {
		path = this.spelledHere(path);
		const rec = this.tree.get(path);
		return !!rec && this.readOnly.has(rec.fileId);
	}

	/**
	 * @description Asks the server, once a session per file, for this person's level on the note at `path` now, for
	 *   an editor that can't be opened live (which would say): it corrects a level changed with nothing logged, and
	 *   one never learned. A `read-only` event follows when it changed. Never rejects: offline, or a file it can't
	 *   see, leaves the level as it was, asked again on the next call.
	 */
	async checkLevel(path: string): Promise<void> {
		path = this.spelledHere(path);
		const rec = this.tree.get(path);
		if (!rec || this.levelChecked.has(rec.fileId)) return;
		this.levelChecked.add(rec.fileId);
		// RECOVER: what was known stands; the next editor to show the note asks again.
		const file = await this.api.file(rec.fileId).catch(() => null);
		if (!file || file.deleted) return void this.levelChecked.delete(rec.fileId);
		await this.learnLevel(rec.fileId, file.level);
	}

	/** Records the level the server gave this person on a file, and says so when it changed. */
	private async learnLevel(fileId: string, level: Level): Promise<void> {
		const at = this.tree.byFile(fileId)?.path;
		// A delete refused while it could only be read may be asked again.
		if (level === 'edit' && at && this.ctx.refused.get(at) === REFUSED_DELETE) this.ctx.refused.delete(at);
		const only = level === 'read';
		if (only === this.readOnly.has(fileId)) return;
		if (only) this.readOnly.add(fileId);
		else this.readOnly.delete(fileId);
		// One key per file: learning a whole vault's levels on a first sync writes each once.
		if (only) await this.ports.store.set(READ_ONLY + fileId, true);
		else await this.ports.store.delete(READ_ONLY + fileId);
		if (at) this.events.emit('read-only', { path: at, readOnly: only });
	}

	/** Where a synced file is on this device, by the server's id, or null. */
	pathOfFile(fileId: string): string | null {
		return this.tree.byFile(fileId)?.path ?? null;
	}

	// ── What this device keeps ──

	private modes: DeviceModeSetting[] = [];
	/** The notes editors have open (`ctx.held`), by id. */
	private readonly opens = new Map<string, Opening>();

	/** This device's choices of what it keeps (only the exceptions; everything else is kept), by path. */
	deviceModes(): DeviceModeSetting[] {
		return this.modes.map((m) => ({ ...m })).sort((x, y) => x.path.localeCompare(y.path));
	}

	/** What a path's mode is on this device (its own setting, its nearest folder's, or `keep`). */
	deviceModeOf(path: string): DeviceMode {
		return modeFor(path, this.modes);
	}

	/**
	 * @description The synced files this device has that choosing "Not on this device" for a path would remove, and their size.
	 * → GOTCHA: `isCounted` false: it may be more by the time that choice has its turn, also where nothing is told of here. A file here that sync
	 *   hasn't recorded yet is among them once it has: before the first look at all of them since the start, and with work ahead in the queue.
	 *   (A file that is recorded is just that one.)
	 */
	onDevice(path: string): { files: number; bytes: number; isCounted: boolean } {
		const after = withMode(this.modes, path, 'skip');
		const recs = this.tree.all().filter((r) => within(r.path, path) && modeFor(r.path, after) === 'skip');
		return { files: recs.length, bytes: recs.reduce((n, r) => n + r.size, 0), isCounted: this.isCountedAt(path) };
	}

	/**
	 * How many synced files of a file's or folder's place are on this device, and how many more are there but not downloaded: all of them, also in
	 * folders inside that have a choice of their own. `isCounted` as for `onDevice`.
	 */
	filesIn(path: string): { here: number; waiting: number; isCounted: boolean } {
		const here = this.tree.all().filter((r) => within(r.path, path) && !r.placeholder).length;
		return { here, waiting: this.placeholdersIn(path).length, isCounted: this.isCountedAt(path) };
	}

	/** Whether what is recorded below a path is all that is there. */
	private isCountedAt(path: string): boolean {
		return !!this.tree.get(path) || (this.wentThroughAll && !this.queued && !this.burst.size);
	}

	/**
	 * @description An agent's machine is about to get these files or folders again (`setDeviceMode`, `keep`): from now on a file
	 *   missing below one isn't told as deleted. Before `start` too, whose first pass would otherwise delete it in the vault.
	 * @returns ends it; so does `setDeviceMode` with `keep` for the same path, once it's done
	 */
	wantBack(paths: string[]): () => void {
		const asked = paths.map((path) => path.replace(/\/+$/, ''));
		this.wanted.add(asked);
		return () => void this.wanted.delete(asked);
	}

	private isWanted(rec: Pick<TreeRecord, 'fileId' | 'path'>): boolean {
		if (this.takingBack.has(rec.fileId)) return true;
		for (const asked of this.wanted) if (asked.some((at) => within(rec.path, at))) return true;
		return false;
	}

	/**
	 * Chooses what this device keeps of a file or folder (`null`: follow its folder). Choosing `skip` sends any
	 * change still waiting there, then removes this device's copies as the engine's own removal (never a delete:
	 * they stay on the server and on other devices). A file open in an editor, or with a change that couldn't be
	 * sent, stays for now and goes on a later pass, once it can. Choosing `keep` again downloads what's there from
	 * the server's list of files; if that fails (offline), every pass tries again until it's done.
	 * Runs in the engine's queue, so it never races a sync pass.
	 * @param without - folders inside it that are to be off this device (`skip`), chosen in the same step: nothing of them comes down
	 */
	setDeviceMode(path: string, mode: DeviceMode | null, without: readonly string[] = []): Promise<DeviceModeResult> {
		return this.choosing(() => this.applyDeviceModeNow(path, mode, without));
	}

	/**
	 * @description Keeps several files and folders as one step: each as `setDeviceMode(path, 'keep', without)` would, but the server's
	 *   list of files there is asked for once for all of them.
	 * → KEY: the list is taken in the engine's queue. Taken before, this machine could have read of a delete or a rename since, and
	 *   would then bring the file back by the older list, with nothing left to tell it that it's gone.
	 * → GOTCHA: `choose` runs in the queue too, and mustn't wait for anything else that goes through it.
	 * @param choose - given the list (of what is below the paths, and perhaps of more), answers which folders inside a path are to be off this
	 *   device; asked for each path in turn, once those before it are kept. It throws to refuse: nothing is kept then
	 * @returns the paths of the files that came down
	 * @throws what `choose` throws, and why there is no list. Of the paths, those with files here are then kept all the same, and a
	 *   later pass fetches what is missing of them: else a file removed here would be told as deleted once the server answers, though
	 *   it was asked for again. (Whether anything else is there can't be told without the list.)
	 */
	keepTogether(paths: readonly string[], choose: (files: readonly FileMeta[]) => Promise<(path: string) => readonly string[]>): Promise<string[]> {
		return this.choosing(async () => {
			// (Its first question about the log went unanswered: asked before anything is kept, the end of it is enough still. RECOVER: else it's read whole
			// afterwards, and `progress` says why it couldn't be.)
			if (this.position === 0 && (await this.hasNothing())) await this.pullNow().catch(() => {});
			try {
				// (What waits to come down anyway is fetched by the same list: `fetchPending`.)
				this.list = await this.fetchList([...paths, ...(await this.toFetch())]);
			} catch (e) {
				for (const path of paths) if (this.onDevice(path).files) await this.chooseMode(path, 'keep');
				await this.takeBack();
				throw e;
			}
			try {
				const without = await choose(this.list.files);
				const chosen: ChosenMode[] = [];
				for (const path of paths) chosen.push(await this.chooseMode(path, 'keep', without(path)));
				return [...chosen.flatMap(({ result }) => result.downloaded), ...(await this.bringChosen(chosen))];
			} finally {
				this.list = null;
			}
		});
	}

	/**
	 * @description Looks at what is here between two steps of sync: behind all that is queued by then, a read of the server's log included, and with
	 *   nothing changed by sync while it looks. (Between two steps of a read, a file may be at neither of its places.)
	 * → GOTCHA: `look` mustn't wait for anything else that goes through the queue.
	 * @param look - `readOn` reads the server's log to its end for it, and answers whether that could be done
	 */
	betweenSteps<T>(look: (readOn: () => Promise<boolean>) => Promise<T>): Promise<T> {
		return this.choosing(() =>
			look(async () => {
				try {
					await this.pullNow();
					return this.started;
				} catch (e) {
					// RECOVER: out of reach, so nobody can say what is new.
					if (!(e instanceof SyncError)) throw e;
					return false;
				}
			})
		);
	}

	/**
	 * @description Which of two places is the vault's, for a file that a list of the server's had at one, and that is at another here. Asks nobody.
	 * @returns `move`: it was moved on this agent's machine, and the server hasn't said yet that it has that, with what is to be said of it. `here`: it was
	 *   moved in the vault since the list, to where it is here. `listed`: the list is newer than what this device has read. Null: not known.
	 *   `isSure`: the log needn't be read on for it
	 */
	async placeInVault(file: FileMeta): Promise<{ by: 'move'; isSent: boolean; why: string; isSure: boolean } | { by: 'here' | 'listed'; isSure: boolean } | null> {
		const rec = this.tree.byFile(file.fileId);
		if (!rec) return null;
		// → KEY: written down before the record moves, and taken off as the server has it: nothing else tells this machine's moves from those of others.
		const move = this.owed.of(file.fileId);
		if (move && rec.path !== move.from) {
			const isSure = file.path === move.from || file.version < rec.version;
			// (RECOVER: a place that can't be looked at is none to send anybody to.)
			const isFree = isSure && !(await this.ports.fs.stat(move.from).catch(() => true));
			return { by: 'move', isSent: move.code !== null, why: whyStillThere(move, rec.path, isSure ? { isFree } : null), isSure };
		}
		if (rec.version === file.version) return null;
		return rec.version > file.version ? { by: 'here', isSure: true } : { by: 'listed', isSure: false };
	}

	/**
	 * @description What the server says became of files that this device doesn't know. Of more than `ASKED_ONE_BY_ONE`, its whole list says it.
	 * @returns by file id: where it is; or `deleted`, `closed` (this person may not see it any more), or `gone` (one of the two). Missing: it couldn't be asked
	 */
	async becameOf(fileIds: readonly string[]): Promise<Map<string, { path: string } | 'deleted' | 'closed' | 'gone'>> {
		const out = new Map<string, { path: string } | 'deleted' | 'closed' | 'gone'>();
		try {
			if (fileIds.length > ASKED_ONE_BY_ONE) {
				const listed = new Map((await this.api.snapshot()).files.map((f) => [f.fileId, f]));
				for (const fileId of fileIds) {
					const file = listed.get(fileId);
					out.set(fileId, file && !file.deleted ? { path: file.path } : 'gone');
				}
			}
			// (Of the first of many it's asked as well which of the two it is.)
			for (const fileId of fileIds.filter((id) => typeof (out.get(id) ?? 'gone') === 'string').slice(0, ASKED_ONE_BY_ONE)) {
				const file = await this.fileById(fileId);
				out.set(fileId, !file ? 'closed' : file.deleted ? 'deleted' : { path: file.path });
			}
		} catch (e) {
			// RECOVER: out of reach, so nobody can say it.
			if (!(e instanceof SyncError)) throw e;
		}
		return out;
	}

	/** Changes from the server that couldn't be brought here yet, by file id with their paths: each pass tries again. */
	notBrought(): { fileId: string; path: string }[] {
		return [...this.retryRemote].flatMap(([fileId, path]) => (path.startsWith('hidden:') ? [] : [{ fileId, path }]));
	}

	/**
	 * The server's list of files, while a step has one that is still true of what this device last knew (`keepTogether`). `head`: how far the log was by then.
	 * → KEY: `below`: where it has every file. Elsewhere, that one isn't in it says nothing.
	 */
	private list: Awaited<ReturnType<SyncEngine['fetchList']>> | null = null;

	/**
	 * The server's list of the files at some paths or below them, or of more; and how much came with it in what time, as it is the first that says how
	 * quick the line is (`Bringer`).
	 */
	private async fetchList(paths: readonly string[]): Promise<{ files: readonly FileMeta[]; below: readonly string[]; head: number; seen: { bytes: number; ms: number } }> {
		const since = this.clock().now();
		const before = this.api.received;
		const { files, head, below } = await this.api.snapshot(paths);
		return { files, below: below ? paths : [''], head, seen: { bytes: this.api.received - before, ms: Math.max(1, this.clock().now() - since) } };
	}

	/** Runs a choice of what this device keeps in the engine's queue, once it's loaded. */
	private choosing<T>(run: () => Promise<T>): Promise<T> {
		return new Promise((resolve, reject) => {
			this.enqueue(async () => {
				try {
					// A choice made while the engine is still loading would overwrite the stored settings with an empty list.
					await this.ready;
					resolve(await run());
				} catch (e) {
					reject(e);
				}
			});
		});
	}

	/**
	 * `setDeviceMode` on a loaded engine (or from loading itself, for the join choices).
	 * → GOTCHA: loading calls this, so nothing it reaches may wait for loading (`this.ready`, `loaded()`) or for the
	 *   queue: it would wait for itself, and `start` would never finish.
	 */
	private async applyDeviceModeNow(path: string, mode: DeviceMode | null, without: readonly string[] = []): Promise<DeviceModeResult> {
		const chosen = await this.chooseMode(path, mode, without);
		chosen.result.downloaded.push(...(await this.bringChosen([chosen])));
		return chosen.result;
	}

	/** Brings down what choices left to come (`chooseMode`), all of it with one list. Returns the paths downloaded. */
	private async bringChosen(chosen: readonly ChosenMode[]): Promise<string[]> {
		const downloaded = chosen.some(({ comes }) => comes) ? await this.fetchPending() : [];
		for (const { folder, mode } of chosen) if (mode === 'keep') for (const asked of this.wanted) if (asked.includes(folder)) asked.splice(asked.indexOf(folder), 1);
		this.status();
		return downloaded;
	}

	/**
	 * Does all of a choice but fetching what has to come down for it, which is written down.
	 * → KEY: what has to come or go is listed before the choice itself is kept. Obsidian ended in between, it's as if it was never made; ended after
	 *   that, the next start carries it out. (Stand-ins that were to be kept whole may have come down by then: that is all there is of it.)
	 */
	private async chooseMode(path: string, mode: DeviceMode | null, without: readonly string[] = []): Promise<ChosenMode> {
		// '' is the whole vault (see `DeviceModeSetting`). Only an agent's machine chooses for it: Obsidian's root folder is `/`, and a
		// person choosing "Not on this device" there would empty their vault.
		const folder = path.replace(/\/+$/, '');
		if (!folder && !this.api.forAgent) throw new Error('Choose a file or folder, not the whole vault.');
		const before = this.modes;
		const after = without.reduce((modes, inside) => withMode(modes, inside, 'skip'), withMode(before, folder, mode));
		const result: DeviceModeResult = { removed: [], kept: [], downloaded: [] };

		// To stay after all: what was taken away of it by now went by the choice before this one, and comes again.
		const stays = this.tree.all().filter((r) => this.toLeave.has(r.fileId) && within(r.path, folder) && modeFor(r.path, after) !== 'skip');
		const others = new Set(stays.length ? await this.notChosen(stays, await this.listDisk()) : []);
		// (Known still: something typed in it isn't sent yet, which it's put back with. Or it's missing since a moment ago.)
		const typed = stays.filter((r) => !others.has(r) && this.recordOf(r.fileId));
		if (typed.length) await this.listToComeAgain(typed.map((r) => r.fileId));

		// Newly skipped: this device's copies there go. Any left (open, unsent, locked) are retried on each pass.
		const leaving = this.tree.all().filter((r) => within(r.path, folder) && modeFor(r.path, after) === 'skip' && modeFor(r.path, before) !== 'skip');
		// Now on demand: files kept here start their quiet period now, rather than going at once.
		const starting = this.tree.all().filter((r) => within(r.path, folder) && !r.placeholder && modeFor(r.path, after) === 'demand' && modeFor(r.path, before) !== 'demand');
		// Placeholders now kept: downloaded, now or on a later pass.
		const wanted = this.tree.all().filter((r) => r.placeholder && within(r.path, folder) && modeFor(r.path, after) === 'keep');
		// Newly kept: what's there on the server comes down, now or on a later pass. (Where nothing is kept now either, nothing comes: no
		// list is asked for.)
		const keeps = modeFor(folder, after) !== 'skip' || after.some((m) => m.mode !== 'skip' && within(m.path, folder));
		const kept = keeps && before.some((m) => m.mode === 'skip' && (within(m.path, folder) || within(folder, m.path)));

		// (Not one that she deleted before this: that was for everyone, and goes on as it was.)
		const go: string[] = [];
		for (const r of leaving) if (!this.tree.leftFile(r.fileId) && !(this.isTold(r) && (await this.isGone(this.placeOf(r))))) go.push(r.fileId);
		if (go.length) await this.setToLeave([...this.toLeave, ...go], true);
		if (starting.length)
			await this.usingUsed(async () => {
				const used = await this.usedTimes();
				for (const r of starting) used[r.fileId] = this.clock().now();
				await this.ports.store.set(USED, used);
			});
		if (wanted.length) await this.ports.store.set(TO_DOWNLOAD, [...new Set([...(await this.listed(TO_DOWNLOAD)), ...wanted.map((r) => r.fileId)])], true);
		if (kept) await this.listToFetch([{ path: folder }], true);
		await this.ports.store.set(DEVICE_MODES, after, true);
		this.modes = after;
		// (Only now, as until here they were to leave. Deleted from here on, one of them is deleted for everyone.)
		if (stays.length) await this.setToLeave([...this.toLeave].filter((fileId) => !stays.some((r) => r.fileId === fileId)));
		// What another program had open is tried at once by a new choice.
		this.locked.clear();
		this.standInsKept.clear();
		// Kept anew: its files may have gone from here since only those in repositories were missing.
		if (kept) this.onlyGits = null;

		if (leaving.length) {
			const done = await this.removePending();
			for (const r of leaving) {
				const why = done.get(r.fileId);
				if (why === null) result.removed.push(r.path);
				else if (why) result.kept.push({ path: r.path, reason: why });
			}
			if (result.removed.length) await this.ports.fs.removeEmptyFolders?.(folder);
		}
		if (wanted.length) result.downloaded.push(...(await this.downloadPending()));

		// On an agent's machine, what it deleted in a folder that is kept already comes down again too, as it asks for it.
		const back = mode === 'keep' && this.ports.deleteBrake ? await this.missingIn(folder) : [];
		if (back.length) await this.addListed(TAKE_BACK, back.map((r) => r.fileId));
		// Asked for from here on, also when a later path of the same step fails and only the next pass has it back (`takeBack`).
		for (const r of back) this.takingBack.add(r.fileId);
		const listed = !!this.ports.deleteBrake && (await this.toFetch()).length > 0;
		return { folder, mode, result, comes: kept || back.length > 0 || listed };
	}

	/** What `TO_REMOVE` holds: it's asked of each file that is found missing. */
	private toLeave: ReadonlySet<string> = new Set();

	/** Keeps the list of them (ids) from here on. @param sure - only once it's through to the disk */
	private async setToLeave(fileIds: readonly string[], sure = false): Promise<void> {
		const next = new Set(fileIds);
		await this.ports.store.set(TO_REMOVE, [...next], sure);
		this.toLeave = next;
	}

	/** Whether a file, be it missing by now, was to leave this device by the choice that its folder still has. */
	private isToLeave(rec: TreeRecord): boolean {
		return this.toLeave.has(rec.fileId) && modeFor(asItWent(rec).path, this.modes) === 'skip';
	}

	private async toFetch(): Promise<string[]> {
		return (await this.ports.store.get<string[]>(TO_FETCH)) ?? [];
	}

	/**
	 * Removes the files waiting to leave this device (chosen "Not on this device" but still here), as far as it
	 * can. Returns each file id tried: null when removed or no longer here, else why it stays for now.
	 * A file kept by choice since (its part set back to keep) is dropped from the list instead.
	 * → KEY: one that is missing stays on it until the disk was looked at as a whole: it may have been moved, which goes to everyone.
	 */
	private async removePending(): Promise<Map<string, StaysFor | null>> {
		const done = new Map<string, StaysFor | null>();
		const left: string[] = [];
		const listed = [...this.toLeave];
		const seen = new Map<string, Stat | null>();
		for (const [i, fileId] of listed.entries()) {
			if (i % REMOVED_AT_ONCE === 0) await this.seenTogether(listed.slice(i, i + REMOVED_AT_ONCE), seen);
			const rec = this.recordOf(fileId);
			if (!rec || modeFor(asItWent(rec).path, this.modes) !== 'skip') {
				done.set(fileId, null);
				// (Of what an earlier version left behind, these ids may tell which files it was: `settleLeftovers`.)
				if (!rec && (this.halfForgotten.has(fileId) || this.leftovers.size)) left.push(fileId);
				continue;
			}
			let why: StaysFor | 'missing' | null;
			if (this.isTriedLater(fileId)) why = 'locked';
			else {
				try {
					why = this.tree.leftFile(fileId) ? 'missing' : await this.removeByChoice(rec.path, seen.get(rec.path));
				} catch {
					// RECOVER: one that can't be sent or read right now is tried again on the next pass.
					why = 'unsent';
				}
				const tried = this.locked.get(fileId);
				const waits = tried ? Math.min(Math.max(60_000, 2 * tried.waits), LOCKED_LONGEST_MS) : 0;
				if (why === 'locked') this.locked.set(fileId, { at: this.clock().now(), waits });
				else this.locked.delete(fileId);
			}
			done.set(fileId, why === 'missing' ? null : why);
			if (why) left.push(fileId);
			if (why === 'missing' && !this.passing) this.queuePass();
		}
		if (left.length < listed.length) await this.setToLeave(left);
		return done;
	}

	/** Looks at files (ids) that are to be removed next, all at once. What can't be looked at isn't in `seen` then. */
	private async seenTogether(fileIds: readonly string[], seen: Map<string, Stat | null>): Promise<void> {
		seen.clear();
		const paths = fileIds.flatMap((fileId) => (this.isTriedLater(fileId) ? [] : (this.tree.byFile(fileId)?.path ?? [])));
		const found = await Promise.allSettled(paths.map((path) => this.ports.fs.stat(path)));
		for (const [i, there] of found.entries()) if (there.status === 'fulfilled') seen.set(paths[i], there.value);
	}

	/** Files to leave this device (ids) that the disk didn't let go of: when each was tried last, and how long it waits from then on (`LOCKED_LONGEST_MS`). */
	private readonly locked = new Map<string, { at: number; waits: number }>();

	/** Whether one of them isn't to be tried yet. (By how far the clock is from then either way: it may be set back.) */
	private isTriedLater(fileId: string): boolean {
		const tried = this.locked.get(fileId);
		return !!tried && Math.abs(this.clock().now() - tried.at) < tried.waits;
	}

	/**
	 * @description Of missing files, forgets those that were to leave this device (`TO_REMOVE`): that they are gone is what was chosen, be it that a
	 *   program had one open then and it was deleted by hand since. Nobody else's go, and nobody is asked about them.
	 * → KEY: not one that is somewhere else in the vault now: moved by hand, it goes on there for everyone, as any other does.
	 * → KEY: only once it had the time that any missing file has (`isCounted`). The program that has it open may save it by deleting it and writing it
	 *   anew: forgotten in between, that is a new file, which goes to everyone as a copy beside the old one, and stays here for good.
	 * → NOTE: a note with something typed in it that isn't sent yet stays known until it is, and isn't deleted either.
	 * @param entries - the whole disk, just listed; none: it's listed here, if there is any such file
	 * @returns the others. Of those that aren't among them there is nothing to tell, now or later
	 */
	private async notChosen(missing: readonly TreeRecord[], entries?: readonly Entry[]): Promise<TreeRecord[]> {
		const isLeft = (rec: TreeRecord) => !!this.tree.leftFile(rec.fileId);
		const chosen = new Set<TreeRecord>();
		for (const rec of missing.filter((r) => this.isToLeave(r))) if (isLeft(rec) ? !(await this.isItself(rec, asItWent(rec).path)) : await this.isGone(this.placeOf(rec))) chosen.add(rec);
		// (For those that have their time still, the disk needn't be listed.)
		const gone = [...chosen].filter((rec) => entries || this.isCounted(rec));
		if (gone.length) {
			const disk = this.api.forAgent ? [] : (entries ?? (await this.listDisk()));
			const at = this.places();
			const placeOf = (rec: TreeRecord) => (isLeft(rec) ? asItWent(rec).path : at(rec));
			// (On an agent's machine a move was found, and sent, before anything counts as missing.)
			const moved = this.api.forAgent ? new Set<string>() : (await this.elsewhereFor(gone, disk, placeOf)).sure;
			for (const rec of gone) if (moved.has(placeOf(rec))) chosen.delete(rec);
		}
		const forgotten = new Set<string>();
		for (const rec of chosen) {
			if (!this.isCounted(rec) || (rec.kind === 'note' && this.notes.unsent(rec.fileId))) continue;
			// (Whose it was still counts for a new file that may be made from it.)
			if (!this.api.forAgent) await this.ctx.mayBe.more([rec]);
			await this.forget(rec);
			forgotten.add(rec.fileId);
		}
		if (forgotten.size) await this.setToLeave([...this.toLeave].filter((fileId) => !forgotten.has(fileId)));
		return missing.filter((rec) => !chosen.has(rec));
	}

	/**
	 * Downloads what this device keeps again in the parts waiting for it, from the server's list of files (the log
	 * has moved past them). A part stays waiting until every file in it came down; returns the paths downloaded.
	 * → KEY: several files at once (`KeyedPool`), as a page of the log is applied: what a small file takes is the wait for its answer.
	 *   All of them are new to this device, so none moves or removes another, and nothing has to run alone.
	 * → KEY: a file in a Git repository here never comes down, however often the list is asked for, which may be the heaviest request
	 *   there is. Once only such files are missing, it isn't asked for again until the parts or the repositories are others.
	 */
	private async fetchPending(): Promise<string[]> {
		const downloaded = await this.takeBack();
		const parts = await this.toFetch();
		const state = (waiting: Iterable<string>) => JSON.stringify([[...waiting].sort(), [...this.ctx.gitRepos].sort()]);
		if (!parts.length || this.onlyGits === state(parts)) {
			this.notAsked.clear();
			return downloaded;
		}
		let list: NonNullable<SyncEngine['list']>;
		try {
			// → KEY: a part is off the list once nothing of it is left to come, so not by one that doesn't have all that is there.
			const isListed = (part: string) => !!this.list?.below.some((path) => within(part, path));
			list = this.list && parts.every(isListed) ? this.list : await this.fetchList(parts);
		} catch {
			return downloaded;
		}
		const { files } = list;
		const left = new Set<string>();
		const toCome = new Map<string, string>();
		let onlyGits = true;
		const partOf = partFinder(parts);
		this.headsAhead.clear();
		await this.fetchHeadsAhead(files.filter((f) => partOf(f.path) !== undefined));
		const known = (fileId: string) => !!(this.tree.byFile(fileId) ?? this.tree.leftFile(fileId));
		// → KEY: not a new file at the place of one that is here, while the log is behind this list: it has yet to tell where that one went. Written over
		//   it, it was gone from here. In other letters, on a disk that takes them for one name, the vault then got the new one's text for it, and
		//   the new one was deleted for all. Its part stays listed, for the log or the next list to bring it.
		const isBehind = list.head > this.position;
		const asksAgain = (file: FileMeta, isGits = false) => {
			left.add(partOf(file.path)!);
			onlyGits &&= isGits;
		};
		// (One that isn't synced here never comes.)
		const comesLater = (file: FileMeta) => {
			asksAgain(file);
			if (willSync(this.ctx, file.path)) toCome.set(file.fileId, file.path);
		};
		const wanted = files.filter((file) => {
			if (partOf(file.path) === undefined || file.deleted || modeFor(file.path, this.modes) === 'skip' || known(file.fileId)) return false;
			if (!isBehind || !this.spelledLike(file.path)) return true;
			comesLater(file);
			return false;
		});
		const count = new PullCount();
		for (const file of wanted) {
			const bytes = this.arriving(file);
			if (bytes !== null) count.expect(file.fileId, bytes);
		}
		const came = new Map<FileMeta, string>();
		/** Failures without a success in between, of the network or the server; and whether to ask it for nothing more. */
		let inARow = 0;
		let outOfReach = false;
		/** The question whether it is in reach, while it's on its way: one for all that failed meanwhile. */
		let asking: Promise<boolean> | null = null;
		const bring = async (file: FileMeta): Promise<void> => {
			// Recorded meanwhile (by an earlier file's apply): left alone, as before the count was taken.
			if (this.tree.byFile(file.fileId)) return count.applied(file.fileId);
			const entry = { seq: 0, action: file.kind === 'note' ? 'note' : 'put', file } as LogEntry;
			try {
				await this.apply(entry);
				inARow = 0;
			} catch (e) {
				// (RECOVER: with the server out of reach, its part is asked for again. Else it's this file alone, tried again by itself.)
				if (!transient(e)) return await this.notApplied(entry, file.path, e);
				comesLater(file);
				if (!mayBeItAlone(e)) outOfReach = true;
				else if (++inARow >= OUT_OF_REACH_AFTER && !outOfReach) {
					asking ??= this.isInReach().finally(() => (asking = null));
					if (await asking) inARow = 0;
					else outOfReach = true;
				}
				return;
			} finally {
				count.applied(file.fileId);
			}
			const rec = this.tree.byFile(file.fileId);
			if (rec && !rec.placeholder) came.set(file, rec.path);
			// (One this device ignores never comes: it's remembered, see `leaveIgnored`.)
			else if (!rec && !(this.ports.ignored && this.leftAlone(file.path))) asksAgain(file, this.leftAlone(file.path));
		};

		const pool = new KeyedPool(this.pool.size, this.pool.budget);
		const holds = (file: FileMeta) => Math.min(file.size, this.pool.chunk);
		const begun = new Set<FileMeta>();
		const failed: unknown[] = [];
		const goesOn = () => this.started && !outOfReach && !failed.length;
		const ahead = this.bringer(wanted, pool, goesOn, list.seen);
		await this.counting(count, async () => {
			for (const at of wanted.keys()) {
				await pool.vacancy();
				const file = await ahead.before(at);
				// (That may have taken its time: stopped meanwhile, or failed with a file before, it begins no further one.)
				if (!goesOn()) break;
				begun.add(file);
				// (One that became a stand-in, since it waits for Wi-Fi, didn't come.)
				const task = () => bring(file).then(() => ahead.after(file, came.has(file)));
				void pool.run([file.path, `id:${file.fileId}`], holds(file), () => task().catch((e: unknown) => void failed.push(e)));
			}
			await pool.idle();
		});
		this.forgetAhead();
		// PROPAGATE: this device's own store failed. All of the parts stay listed.
		if (failed.length) throw failed[0];
		downloaded.push(...wanted.flatMap((file) => came.get(file) ?? []));
		for (const file of wanted) if (!begun.has(file)) comesLater(file);
		// (Stopped, the list stays as it is: the engine started next may have added to it.)
		if (this.started) await this.ports.store.set(TO_FETCH, [...left]);
		this.notAsked.clear();
		this.toCome = toCome;
		this.onlyGits = onlyGits ? state(left) : null;
		return downloaded;
	}

	/** Has the files of a long run brought before their turns, many with one request (`Bringer`). @param pool - what each is fetched in */
	private bringer(files: readonly FileMeta[], pool: KeyedPool, goesOn: () => boolean, list: { bytes: number; ms: number }): Bringer {
		const { transfers } = this.ctx;
		const by: Fetching = {
			now: () => this.clock().now(),
			received: () => this.api.received,
			news: () => this.api.news,
			idle: () => pool.idle(),
			goesOn,
			isHere: (file) => (file.kind === 'note' ? this.notes.isHere(file.fileId) : transfers.isHere(file)),
			// (Not what is Git's to keep here, or ignored; nor what comes as a stand-in, "On demand"; nor a plugin's file that is here, and waits in
			// staging for the rest of it.)
			travels: (file) => willSync(this.ctx, file.path) && modeFor(file.path, this.modes) === 'keep' && !this.ctx.staging!.holds(file.path, file),
			// (Something at a file's place may be the same, and is compared first. RECOVER: where the disk won't say, its own turn does.)
			isNew: async (file) => file.kind === 'note' || (await this.ports.fs.stat(file.path).catch(() => undefined)) === null,
			bringNotes: (some, most) => this.notes.bringAhead(some, most),
			bringOthers: (some) => transfers.bringAhead(some)
		};
		return new Bringer(files, by, list);
	}

	/**
	 * Whether the server answers at all, asked for something small that is about no file: this device's own name.
	 * → KEY: not told by files that fail, however many. A server may fail over some of them, or a company's network cut off those of a kind, each
	 *   time: a fetch that ended with those would end there at every pass, and nothing behind them would ever come.
	 */
	private async isInReach(): Promise<boolean> {
		try {
			await this.api.call('device');
		} catch (e) {
			// (RECOVER: a refusal is an answer too.)
			return !transient(e);
		}
		return true;
	}

	/** Lets go of what was brought before its turn (`Bringer`), and of what is still on its way. */
	private forgetAhead(): void {
		this.notes.forgetAhead();
		this.ctx.transfers.forgetAhead();
	}

	/**
	 * What is on `TO_FETCH` since the server was last asked which files it has there (at the start: all of it). Of a single file its id, which
	 * tells whether it's here: at its path there may be another one by now. Null: a part, or that isn't known.
	 */
	private notAsked = new Map<string, string | null>();
	/** The files that the last `fetchPending` left for another time: their ids, and where the vault has them. */
	private toCome: ReadonlyMap<string, string> = new Map();
	/** The placeholders (ids) wanted whole here that the last `downloadPending` left as they were. */
	private standInsToCome: ReadonlySet<string> = new Set();

	/**
	 * How many files that this device keeps again haven't come down (`SyncProgress.incomplete.toCome`): while there are any, nothing is said to
	 * be in sync. Null: which are missing isn't known, as the server hasn't been asked, or gave no answer.
	 * → KEY: of what is fetched anew, only what the last try left for another time. A part can stay listed for ever over a file that never comes:
	 *   it's in a Git repository here, or isn't synced here (`fetchPending`). Nor does what has come some other way count, what was set to "Not
	 *   on this device" since, or what is told of otherwise: as failed, or as waiting for Wi-Fi.
	 */
	private stillToCome(): number | null {
		const keepsAny = (part: string) => modeFor(part, this.modes) !== 'skip' || this.modes.some((m) => m.mode !== 'skip' && within(m.path, part));
		if ([...this.notAsked].some(([part, fileId]) => !(fileId && this.tree.byFile(fileId)) && keepsAny(part) && !this.leftAlone(part))) return null;
		// (One that is among the retries and isn't told of, as it only waits for a move made here, counts.)
		const isFailed = (fileId: string) => this.progressOf.failed.has(this.retryRemote.get(fileId) ?? '');
		const files = [...this.toCome].filter(([fileId, path]) => !this.tree.byFile(fileId) && !isFailed(fileId) && modeFor(path, this.modes) !== 'skip' && !this.leftAlone(path));
		const standIns = [...this.standInsToCome].filter((fileId) => {
			const rec = this.tree.byFile(fileId);
			return rec?.placeholder && !isFailed(fileId) && modeFor(rec.path, this.modes) === 'keep' && !this.leftAlone(rec.path) && !this.mobile.waiting.has(rec.path);
		});
		return files.length + standIns.length;
	}

	/** The parts still waiting and the repositories here, when only files in those were missing from them (`fetchPending`). */
	private onlyGits: string | null = null;

	/**
	 * The synced files missing from the disk in a folder (or the file itself), that this machine keeps. One whose move the vault doesn't
	 * have isn't among them: it's listed to come down where the vault has it (`endMoves`).
	 */
	private async missingIn(folder: string): Promise<TreeRecord[]> {
		if (!this.tree.size) return [];
		const entries = await this.ports.fs.list();
		this.ctx.gitRepos = this.ports.fs.gitRepos();
		const onDisk = new Set(entries.map((e) => e.path));
		// (One whose move the vault doesn't have is asked for by its path there.)
		const from = new Map(this.owed.all().map((move) => [move.fileId, move.from]));
		const asked = (r: TreeRecord) => [r.path, from.get(r.fileId) ?? r.path].some((path) => within(path, folder) && modeFor(path, this.modes) !== 'skip');
		const missing = this.keptRecords().filter((r) => !onDisk.has(r.path) && !this.ctx.movingFrom(r.path) && asked(r));
		// One of them may turn out to be moved, and that is sent: by a list from before, it would come down where it was.
		if (missing.length) this.list = null;
		// One moved while nothing looked isn't missing: it's somewhere else.
		if (this.api.forAgent) await this.endMoves(await this.sendMissedMoves(missing, entries));
		return missing.filter((r) => this.tree.get(r.path)?.fileId === r.fileId);
	}

	/**
	 * Files missing here that are to come again (`TAKE_BACK`): deleted on an agent's machine that asked for them again, or those of an
	 * emptied folder. Their records are forgotten, so they're fetched as new ones and never told as deleted. A note with an edit that
	 * isn't on the server is put back from its document, edit and all: with its record gone, nothing would find that edit again.
	 * One that is there again needs nothing, unless something else was made there since (`keepApart`). One moved here that the server
	 * hasn't heard of waits for that: before it, the file would come down under its old name, and the move be undone.
	 * @returns the notes put back
	 */
	private async takeBack(): Promise<string[]> {
		const all = (await this.listed(TAKE_BACK)).flatMap((fileId) => this.tree.byFile(fileId) ?? []);
		const placeOf = this.places();
		// (As `movedAway` has it.)
		const wait = new Set(all.filter((r) => placeOf(r).toLowerCase() !== r.path.toLowerCase()));
		const recs = all.filter((r) => !wait.has(r));
		// Listed before the records go: killed in between, they're fetched all the same.
		if (recs.length) await this.listToFetch(recs, true);
		const back: string[] = [];
		this.takingBack.clear();
		for (const rec of wait) this.takingBack.add(rec.fileId);
		for (const rec of recs) {
			try {
				if (await this.ports.fs.stat(rec.path)) {
					if (!this.ports.deleteBrake) await this.keepApart([rec]);
					continue;
				}
				this.ctx.refused.delete(rec.path);
				this.leaving.release(rec.path);
				this.progressOf.failed.delete(rec.path);
				if (rec.kind !== 'note' || !this.notes.unsent(rec.fileId)) {
					// (A person's device keeps the note's document: only what is new in it comes down, and an editor may still hold it.)
					if (this.ports.deleteBrake) await this.forget(rec);
					else await this.tree.delete(rec.path);
					continue;
				}
				// Missing: it was deleted, and then asked for again.
				await writeNote(this.ctx, rec.fileId, undefined, { wanted: true });
				// (Only what is there is back. Anything else would be told as a delete by the next scan.)
				if (await this.ports.fs.stat(rec.path)) back.push(rec.path);
				else this.takingBack.add(rec.fileId);
			} catch (e) {
				// REPORT: it stays asked for, so its absence isn't a delete, now or once its place can be looked at (behind a link, and the
				// link is taken away). The next pass tries again.
				this.fileFailed(rec.path, e);
				this.takingBack.add(rec.fileId);
			}
		}
		if (this.takingBack.size) await this.ports.store.set(TAKE_BACK, [...this.takingBack]);
		else if (recs.length) await this.ports.store.delete(TAKE_BACK);
		return back;
	}

	/** Files asked for again whose place `takeBack` couldn't look at, or write to, yet (at the start: all on its list). Every pass tries before its scan. */
	private readonly takingBack = new Set<string>();

	/** Whether the file at a path is still to be put back by `takeBack`: an event that tells only now that it's gone deletes it nowhere. */
	private comesAgain(path: string): boolean {
		const rec = this.takingBack.size > 0 && this.tree.get(path);
		return !!rec && this.takingBack.has(rec.fileId);
	}

	/** Something about one file failed, outside its own look: said for that file, and nothing else waits for it. */
	private fileFailed(path: string, e: unknown): void {
		const message = e instanceof Error ? e.message : String(e);
		this.progressOf.failed.set(path, message);
		this.events.emit('error', { message, path });
	}

	/**
	 * Writes a note whose document changed from elsewhere to its file, which may be a while later: other work comes first. Not a
	 * placeholder's: only its download writes it.
	 */
	private async writeArrived(fileId: string): Promise<void> {
		const left = await this.stillLeft(fileId);
		if (left) {
			this.wordsCame.add(fileId);
			// (Else the move that put another file at its name sees to both, when its turn comes.)
			if (!this.putHere(left.path)) await this.comesAgainHere(left);
			return;
		}
		const rec = this.tree.byFile(fileId);
		if (rec?.placeholder && !this.fetching.has(fileId)) return;
		// What such a file lacks would read as taken out by her, and go for everyone. Once it's settled, the change is written as the
		// server's log names it (`apply` turned it down meanwhile, to be tried again).
		if (rec && this.unsettled(rec)) return;
		if (rec && (await this.staysWithGit(rec.path))) return;
		if (rec) await this.noticeBefore([rec]);
		if (await this.madeAnew(rec)) return;
		// (One missing here, with nothing in it that its file didn't have, isn't put back: `writeOnce` sees to that.)
		await writeNote(this.ctx, fileId);
	}

	/**
	 * A file deleted here (`TreeRecord.deletedHere`) that the vault keeps: it comes down as one this device never had, beside what has its name
	 * here by now.
	 * @throws while a move made here that the server hasn't had put another file at its name: that one would be taken for a new one
	 */
	private async comesAgainHere(rec: TreeRecord, now?: FileMeta): Promise<void> {
		const file = now ?? (await this.fileById(rec.fileId));
		if (file && !file.deleted && this.putHere(file.path)) throw new Error('Waits until the server has a move that was made here.');
		// Listed before its record goes: cut off in between, it still comes.
		if (file && !file.deleted) await this.listToFetch([file]);
		await this.forget(rec);
		if (file && !file.deleted) await this.apply({ seq: 0, action: file.kind === 'note' ? 'note' : 'put', file } as LogEntry);
	}

	/** Whether a move made here, told of and not on the server yet, put what is at `path` there. Spelled in any way, unless it's to be `exact`. */
	private putHere(path: string, exact = false): boolean {
		const [at, spelled] = exact ? [path, (m: OwedRename) => m] : [path.toLowerCase(), (m: OwedRename) => ({ ...m, to: m.to.toLowerCase() })];
		return [...this.owedNow, ...this.moving].some((m) => putAt(spelled(m), at));
	}

	/** Forgets a synced file here, without a word to anyone: the vault keeps it. */
	private async forget(rec: TreeRecord, why: 'hidden' | 'deleted' = 'hidden'): Promise<void> {
		if (this.gone && (await this.isGone(rec.path))) await this.gone.comesBack([rec]);
		await this.dropRecord(rec, why);
	}

	/**
	 * Files (ids) that the store refused to forget, or that are being forgotten now. At the next start it may know them again: until then one that was
	 * to leave this device stays on the list that says so (`TO_REMOVE`), or it would be a file that is missing, and be deleted for everyone.
	 */
	private readonly halfForgotten = new Set<string>();

	/** Takes out all that is known of a synced file here. */
	private async dropRecord(rec: TreeRecord, why: 'hidden' | 'deleted' = 'hidden'): Promise<void> {
		this.halfForgotten.add(rec.fileId);
		const left = this.tree.leftFile(rec.fileId);
		if (left) {
			await this.tree.forgetLeft(rec.fileId);
			// (What is there now is another file.)
			for (const path of [left.path, left.deletedHere!.place]) this.clearFailure(path);
		} else await this.tree.delete(rec.path);
		this.wordsCame.delete(rec.fileId);
		this.leftTries.delete(rec.fileId);
		await this.notes.drop(rec.fileId, why);
		await this.ports.store.delete(`text:${rec.fileId}`);
		await this.ports.store.delete(`base:${rec.fileId}`);
		this.halfForgotten.delete(rec.fileId);
	}

	/**
	 * Removes this device's copy of a synced file by the person's choice. Any change waiting goes up first; the
	 * file only goes when the disk then matches what the server has. Returns why it stayed, or null when removed. 'missing': there is
	 * nothing to remove, and why that is so is still to be seen (`notChosen`).
	 * → KEY: the file goes before its record. Ended in between, it's a missing one of those that were to leave (`TO_REMOVE`), and is only
	 *   forgotten. The other way round, it would be found as a file nobody knows.
	 * → KEY: only the file that was looked at goes, not one saved since: it doesn't go to the trash, so nothing else would have what was saved. That
	 *   goes up first, and the file leaves later.
	 * @param before - what was there a moment ago; undefined: that couldn't be told
	 */
	private async removeByChoice(path: string, before: Stat | null | undefined): Promise<StaysFor | 'missing' | null> {
		let rec = this.tree.get(path);
		if (!rec) return null;
		if (await this.staysWithGit(path)) {
			await this.forget(rec);
			return null;
		}
		if (before === undefined) return 'locked';
		// Only a file that may have changed is looked at (one request per file otherwise, thousands for photos).
		// → KEY: a file that's gone from an agent's folder is only forgotten here: `rm -rf` and then "not on this machine"
		//   must never delete it in the vault, past the brake that counts deletes.
		const forgotten = !before && !!this.ports.deleteBrake;
		if (!before && !forgotten) return this.ctx.held.has(rec.fileId) ? 'open' : this.movedAway(path) ? 'unsent' : 'missing';
		const isLooked = !!before && (!unchanged(rec, before) || this.progressOf.failed.has(path));
		if (isLooked) await this.look(path);
		// A note's edits travel through the live-note layer, a moment after `look`: wait for them to be sent, or a
		// change made just before the switch would be dropped with the note.
		await this.notes.idle();
		rec = this.tree.get(path);
		if (!rec) return null;
		if (this.ctx.held.has(rec.fileId)) return 'open';
		// (Words the server just refused count as sent, yet they are only here until `refusedNote` has put them aside.)
		if (rec.kind === 'note' && (this.notes.unsent(rec.fileId) || this.refusing.has(rec.fileId))) return 'unsent';
		if (this.progressOf.failed.has(path)) return 'unsent';
		const stat = isLooked ? await this.ports.fs.stat(path) : before;
		if (!stat && !forgotten) return 'missing';
		if (stat && this.owed.has(rec.fileId)) return 'unsent';
		if (stat && !unchanged(rec, stat)) {
			const same = rec.kind === 'note' ? (await textHash(await this.ports.fs.readText(path))) === rec.hash : await this.diskHashIs(path, rec.hash);
			if (!same) return 'unsent';
		}
		try {
			if (stat) {
				const now = await this.ports.fs.stat(path);
				if (!sameStat(now, stat)) return now ? 'unsent' : 'missing';
				await this.ports.fs.remove(path, false);
			} else {
				// (Moved out of there before it was dropped, it's still that file.)
				if (this.gone) await this.gone.comesBack([rec]);
				this.ctx.refused.delete(path);
				this.leaving.release(path);
			}
		} catch {
			// RECOVER: another program has it open. It stays as it is, for a later pass.
			return 'locked';
		}
		await this.dropRecord(rec);
		return null;
	}

	/**
	 * Files (paths) that a version before this one was removing as it ended (`REMOVING`), whose records it had taken out already. Until it's settled
	 * what each is (`settleLeftovers`) it's as if they weren't there. Taken for new ones, they would come back for everyone as they were then.
	 */
	private readonly leftovers = new Set<string>();
	/** What the server has those at that this device had by then and knows no more (their hashes). Null: it hasn't said so yet. */
	private hashesThere: Promise<ReadonlySet<string>> | null = null;

	/** Finds them, as the engine loads. (One that is known again since is as any other that is to leave.) */
	private async findLeftovers(): Promise<void> {
		this.leftovers.clear();
		this.hashesThere = null;
		const paths = await this.listed(REMOVING);
		if (!paths.length) return;
		await this.setToLeave([...this.toLeave, ...paths.flatMap((path) => this.tree.get(path)?.fileId ?? [])], true);
		for (const path of paths) if (!this.tree.get(path)) this.leftovers.add(path);
	}

	/**
	 * @description Removes those of them that hold nothing more than this device had synced, or than the server has. Any other was changed since, or is
	 *   another file. Which one can't be told for sure, so it isn't sent: it's kept in `.oxidian/unsaved/`, and the person is told.
	 * → NOTE: what can't be settled now, for want of a connection or as another program has it open, is by a later pass.
	 */
	private async settleLeftovers(): Promise<void> {
		if (!(await this.listed(REMOVING)).length) return;
		const fileIds = new Set([...this.toLeave].filter((fileId) => !this.recordOf(fileId)));
		for (const path of [...this.leftovers]) {
			try {
				const stat = await this.ports.fs.stat(path);
				if (stat && !(await this.staysWithGit(path))) {
					const { hash } = await this.ctx.transfers.hashFile(path);
					if (!(await this.holdsNoMoreThan(fileIds, path, stat, hash))) this.events.emit('kept-aside', { path, copy: await moveToUnsaved(this.ctx, path, hash, stat) });
					else if (sameStat(await this.ports.fs.stat(path), stat)) await this.ports.fs.remove(path, false);
					else continue;
				}
				this.leftovers.delete(path);
			} catch {
				// RECOVER: as above.
			}
		}
		// (Out of reach, it's asked again by the next pass, and not for each of them.)
		await this.hashesThere?.catch(() => (this.hashesThere = null));
		if (this.leftovers.size) await this.ports.store.set(REMOVING, [...this.leftovers]);
		else await this.ports.store.delete(REMOVING);
	}

	/** Whether a file is one of these (ids) as this device last had it, or its stand-in, or as the server has it. */
	private async holdsNoMoreThan(fileIds: ReadonlySet<string>, path: string, { size }: Stat, hash: string): Promise<boolean> {
		// (So is the stand-in of any file but a note. And in one with nothing in it nothing is lost.)
		if (!size) return true;
		const text = size <= BASE_TEXT_MAX ? await this.ports.fs.readText(path) : null;
		for (const fileId of text === null ? [] : fileIds) {
			const was = (await this.ports.store.get<string>(`text:${fileId}`)) ?? (await this.ports.store.get<string>(`base:${fileId}`));
			if (was !== undefined && (text === was || text === frontmatterBlock(was))) return true;
		}
		const is = [hash, ...(text === null ? [] : [await textHash(text)])];
		// → KEY: asked once for all of them, and not again. Each by itself, a large folder was thousands of requests, and one file that stays open in a
		//   program had them made again by every pass. (Changed there since, what it was then is as much the vault's.)
		const there = await (this.hashesThere ??= this.api.snapshot().then(({ files }) => new Set(files.filter((f) => fileIds.has(f.fileId)).map((f) => f.hash))));
		return is.some((hash) => there.has(hash));
	}

	/** What a pass does for this device's choices: removals and downloads still waiting. */
	private async catchUpDeviceModes(): Promise<void> {
		await this.settleLeftovers();
		if (this.toLeave.size) await this.removePending();
		if ((await this.toFetch()).length || (await this.listed(TAKE_BACK)).length) await this.fetchPending();
		if ((await this.listed(TO_DOWNLOAD)).length) await this.downloadPending();
		if ((await this.listed(STALE_HEADS)).length) await this.refreshHeads();
	}

	// ── On demand ──

	/** Files being downloaded right now: the remote side treats them as kept, not as placeholders. */
	private readonly fetching = new Set<string>();

	private clock() {
		return this.ports.clock ?? realClock;
	}

	private async listed(key: string): Promise<string[]> {
		return (await this.ports.store.get<string[]>(key)) ?? [];
	}

	/**
	 * Lists what is to come down anew (`TO_FETCH`): each file by where the vault has it, or a part this device keeps again.
	 * → KEY: the one way onto that list. Past it, nothing says that these aren't here until the server has been asked (`stillToCome`).
	 */
	private listToFetch(parts: readonly { path: string; fileId?: string }[], sure = false): Promise<void> {
		return this.addListed(TO_FETCH, parts.map(({ path }) => path), sure, () => {
			for (const { path, fileId } of parts) this.notAsked.set(path, fileId ?? null);
		});
	}

	/**
	 * Adds to one of the store's lists (file ids to `TO_DOWNLOAD` or `STALE_HEADS`, paths to `TO_FETCH`), one addition at a time: files applied
	 * together (`applyPage`) would otherwise each read the list, add their own, and keep only the last one's.
	 * @param listed - runs in the same turn, once they are on it
	 */
	private addListed(key: string, ids: string[], sure = false, listed?: () => void): Promise<void> {
		const run = this.listTurn.then(async () => {
			await this.ports.store.set(key, [...new Set([...(await this.listed(key)), ...ids])], sure);
			listed?.();
		});
		// Only the order is kept here: a failure reaches the caller through `run`.
		this.listTurn = run.catch(() => undefined);
		return run;
	}

	/** The last addition `addListed` was given: the next one starts after it. */
	private listTurn: Promise<void> = Promise.resolve();

	/**
	 * When each file on demand was last used, by file id: the copy every turn of `usingUsed` reads and changes, read
	 * from the store once (again at each clean-up, and after a turn that failed). A caller that changes it writes it.
	 */
	private async usedTimes(): Promise<Record<string, number>> {
		return (this.usedCache ??= (await this.ports.store.get<Record<string, number>>(USED)) ?? {});
	}

	/**
	 * `USED` as the last turn left it (null: read the store). Kept because a clean-up asks again for each idle file
	 * (`evictIdle`), and the map holds every file ever used here: read from the store each time, that grew with the
	 * square of the vault.
	 */
	private usedCache: Record<string, number> | null = null;

	/** The turn of the last task given `usingUsed`: the next one starts after it. */
	private usedTurn: Promise<void> = Promise.resolve();

	/**
	 * Runs `task` once every task given here before it is done, so what it reads of `USED` is still true when it writes
	 * or acts on it. Every write of `USED` goes through here: the map is read and written whole, so two writers at once
	 * keep only one's change (a mark made while a clean-up ran was lost, and the file cleared while in use).
	 * @returns what `task` returns; its failure is the caller's, and the next task runs all the same
	 */
	private usingUsed<T>(task: () => Promise<T>): Promise<T> {
		const run = this.usedTurn.then(task);
		// Only the order is kept here: the failure reaches the caller through `run`. A failed turn may have changed the
		// copy without writing it, so the next one reads the store.
		this.usedTurn = run.then(
			() => undefined,
			() => {
				this.usedCache = null;
			}
		);
		return run;
	}

	/** Whether the server gives notes' frontmatter (else notes can't be placeholders: they'd lose their properties). */
	private headsServed(): boolean {
		return !this.serverVersion || !olderVersion(this.serverVersion, NOTE_HEADS_SERVER);
	}

	/** Whether a path is a placeholder on this device, and the size of the file it stands for. */
	placeholderOf(path: string): { size: number } | null {
		path = this.spelledHere(path);
		const rec = this.tree.get(path);
		return rec?.placeholder ? { size: rec.placeholder.size } : null;
	}

	/**
	 * Whether `placeholderOf(path)` may still turn non-null through work queued now, so the record can't be
	 * trusted yet: a move to the path (a file or folder renamed in the vault: the record follows when the queue
	 * gets to it) or a pass clearing unused files. Otherwise the record is the answer, and nothing needs to wait
	 * behind the queue (uploads, downloads) to know it.
	 */
	placeholderMayChange(path: string): boolean {
		path = this.spelledHere(path);
		return this.evictions > 0 || amongMoves(this.movesTo, path);
	}

	private quietDays: number = LIMITS.demandDays;

	/** How many days unused before a file on demand goes back to a placeholder on this device (0: never). */
	demandDays(): number {
		return this.quietDays;
	}

	/** Sets the quiet period: a whole number of days from 1 to `LIMITS.demandDaysMax`, or 0 for never. */
	async setDemandDays(days: number): Promise<void> {
		if (!Number.isInteger(days) || days < 0 || days > LIMITS.demandDaysMax) throw new Error(`Choose 1 to ${LIMITS.demandDaysMax} days, or never.`);
		this.quietDays = days;
		await this.ports.store.set(DEMAND_DAYS, days);
	}

	/** Clears files on demand unused for the quiet period (see `evictIdle`); nothing when it's "never". */
	clearIdle(): Promise<number> {
		return this.quietDays > 0 ? this.evictIdle(this.quietDays * DAY_MS) : Promise.resolve(0);
	}

	/** Every placeholder on this device (for the cloud marks). */
	placeholders(): string[] {
		return this.standIns().map((r) => r.path);
	}

	/** The placeholders on this device under a path (for "Download now" on a folder). */
	placeholdersIn(path: string): string[] {
		return this.standIns().flatMap((r) => (within(r.path, path) ? [r.path] : []));
	}

	/** The stand-ins that are here: not those deleted here whose delete the server hasn't had. */
	private standIns(): TreeRecord[] {
		return this.tree.all().filter((r) => r.placeholder && !this.tree.leftFile(r.fileId));
	}

	/**
	 * The person used a file here (opened it, or opened a note embedding it): its quiet period starts again. Marks
	 * may be made at any time, several at once, and while a clean-up runs (`evictIdle`): none is lost. One made while
	 * a clean-up is deciding on that very file waits for it, so it lands after: a file cleared then comes down again
	 * when it's next needed.
	 */
	markUsed(path: string): Promise<void> {
		path = this.spelledHere(path);
		return this.usingUsed(async () => {
			const rec = this.tree.get(path);
			if (!rec) return;
			const used = await this.usedTimes();
			used[rec.fileId] = this.clock().now();
			await this.ports.store.set(USED, used);
		});
	}

	/**
	 * Downloads a placeholder, so the file is here whole and syncs again. Resolves false when it couldn't be
	 * (offline): it stays a placeholder, and opening it again tries again.
	 */
	downloadNow(path: string): Promise<boolean> {
		return new Promise((resolve) => {
			this.enqueue(async () => {
				path = this.spelledHere(path);
				const known = this.tree.get(path);
				try {
					const rec = known?.swap ? await this.settled(known) : known;
					if (!rec?.placeholder || this.unsettled(rec)) return resolve(!rec || !this.unsettled(rec));
					// The person asked for it: the mobile-data limits don't hold it back.
					await this.mobile.byPerson(() => this.downloadPlaceholder(rec, true));
					await this.markUsed(path);
					resolve(!this.tree.get(path)?.placeholder);
				} catch (e) {
					this.events.emit('error', { message: e instanceof Error ? e.message : String(e), path });
					resolve(false);
				}
			});
		});
	}

	/**
	 * A file this device doesn't have, in an on-demand part: a placeholder takes its place. False when it can't
	 * (another file sits at the path, or a note while the server gives no frontmatter): it's fetched as usual.
	 */
	private async newPlaceholder(file: FileMeta): Promise<boolean> {
		const there = await this.ports.fs.stat(file.path);
		if (there && this.tree.get(file.path)) return false;
		let head = '';
		if (file.kind === 'note') {
			if (!this.headsServed()) return false;
			let got = this.headsAhead.get(file.fileId);
			this.headsAhead.delete(file.fileId);
			got ??= (await this.api.noteHeads([file.fileId]))[0]?.head;
			if (got === undefined) return false;
			head = got;
		}
		// What is there may be this very stand-in: Obsidian ended before it was recorded, and it may not hold all its text
		// yet. An empty file (or a beginning of the same text) is taken for it whoever made it: nothing in it can be lost.
		const over = there && file.kind === 'note' ? await this.ports.fs.readText(file.path) : there;
		if (typeof over === 'string' ? !head.startsWith(over) : over && over.size > 0) return false;
		if (!(await this.writePlaceholder(file.path, file.fileId, file.kind, head, { version: file.version, hash: file.hash, size: file.size }, over))) return false;
		this.events.emit('remote-file', { path: file.path, deleted: false });
		return true;
	}

	/** Notes' frontmatter fetched ahead for the placeholders a page of changes is about to write (file id → head). */
	private readonly headsAhead = new Map<string, string>();

	/**
	 * Fetches, 200 at a time, the frontmatter of the notes among \`files\` that will arrive as placeholders, so a
	 * page of new notes costs a few requests rather than one each. A failure only means each asks for its own.
	 */
	private async fetchHeadsAhead(files: FileMeta[]): Promise<void> {
		if (!this.headsServed()) return;
		const ids = files
			.filter((f) => f.kind === 'note' && !f.deleted && !this.tree.byFile(f.fileId) && modeFor(f.path, this.modes) === 'demand')
			.map((f) => f.fileId);
		for (let i = 0; i < ids.length; i += 200) {
			try {
				for (const h of await this.api.noteHeads(ids.slice(i, i + 200))) this.headsAhead.set(h.fileId, h.head);
			} catch {
				return;
			}
		}
	}

	/**
	 * @description Writes a placeholder at a path (a note's frontmatter, or nothing) and its record. In a known file's
	 *   place, the record says so first (see `swap.ts`): Obsidian may end at any step of this.
	 * @param over - what the path holds, as last looked at: a note's text, any other file's size and time (null: nothing)
	 * @returns false when that has changed since: nothing was written, and the record is as it was
	 */
	private async writePlaceholder(path: string, fileId: string, kind: TreeRecord['kind'], head: string, server: StandsFor, over: string | Stat | null): Promise<boolean> {
		const swap = await standInOf(kind, head, server);
		const rec = this.tree.byFile(fileId);
		// Asked last, with nothing awaited before the mark: a note may be opened at any moment (`openNote` waits for no queue).
		if (this.ctx.held.has(fileId)) return false;
		if (rec) await this.tree.set({ ...rec, swap }, true);
		try {
			const put = kind === 'note' ? await this.ports.fs.replaceText(path, over as string | null, head) : await putEmpty(this.ctx, path, over as Stat | null);
			if (put) await swapped(this.ctx, rec ?? { path, fileId, kind, placeholder: server }, swap);
			else if (rec) await this.tree.set(rec);
			return put;
		} catch (e) {
			// What the failed write left there is put right now, if it can be. The failure is the caller's.
			if (rec) await this.settled({ ...rec, swap });
			throw e;
		}
	}

	/**
	 * Settles a file whose swap was cut short (see `swap.ts`).
	 * @returns its record then: still marked when it couldn't be settled (reported), and to be left alone until it is
	 */
	private async settled(rec: TreeRecord): Promise<TreeRecord | undefined> {
		try {
			await settleSwap(this.ctx, rec);
		} catch (e) {
			// REPORT: the mark stays, and each pass tries again.
			this.events.emit('error', { message: e instanceof Error ? e.message : String(e), path: rec.path });
		}
		return this.tree.byFile(rec.fileId);
	}

	/** Whether the disk may hold only part of a file, or nothing, by sync's own doing: not synced until that's put right. */
	private unsettled(rec: TreeRecord): boolean {
		return !!rec.swap || this.unlooked.has(rec.fileId);
	}

	/** Settles every file whose swap was cut short: Obsidian ended, or the disk refused. */
	private async settleSwaps(): Promise<void> {
		if (this.unlooked.size) await this.markFreed();
		for (const rec of this.tree.all())
			// (RECOVER: where the disk won't say, it's left as it is too. The mark stays, and the next pass asks again.)
			if (rec.swap && !(await this.staysWithGit(rec.path).catch(() => true))) {
				if (this.gone) await this.gone.cutShort(rec);
				await this.settled(rec);
			}
	}

	/**
	 * @description Once per device: finds the files an Oxidian from before `TreeRecord.swap` was freeing when Obsidian
	 *   ended, and marks them as it would have. The record says whole, and the disk holds nothing, or the stand-in:
	 *   - a file missing with its own unfinished one still beside it, empty: the old version put that in place next;
	 *   - an empty one that had not been used for a day or more before it was emptied, and for a text file whose text to
	 *     merge from is gone (dropped just before). A person who emptied it then gets it back, on demand;
	 *   - a note whose live state is gone (dropped just before) and whose text is a beginning of its own frontmatter.
	 *
	 *   And those it was opening. The record says stand-in, and the disk holds nothing, with the whole file still beside it
	 *   unfinished; or the whole file; or, of a note whose live state came down, the whole text or a beginning of it.
	 *
	 *   A file that can't be looked at is reported, left alone (`unlooked`), and looked at again at each pass and each start:
	 *   sync starts without it.
	 */
	private async markFreed(): Promise<void> {
		const { fs, store } = this.ports;
		// (A list: only those are left to look at.)
		const checked = await store.get<true | string[]>(FREED_CHECKED);
		if (checked === true) return;
		// RECOVER: a note that can't be read now (another program has it) is taken for one: marked, it isn't synced, and once
		// it can be read `settleSwap` sees what it is.
		const disk = (path: string) => fs.readText(path).catch(() => '');
		const used = await this.usedTimes();
		const opened = async (rec: TreeRecord): Promise<Swap | null> => {
			const stat = await fs.stat(rec.path);
			if (rec.kind !== 'note') {
				// (As long as the whole file: `settleSwap` sees whether it is that.)
				const there = stat ? stat.size === rec.placeholder!.size && !unchanged(rec, stat) : await fs.stat(rec.path + PART);
				return there ? { to: rec.placeholder!, text: '' } : null;
			}
			if (!stat || unchanged(rec, stat) || !(await this.notes.hasState(rec.fileId))) return null;
			const text = await this.notes.text(rec.fileId);
			return text.startsWith(await disk(rec.path)) ? { to: { version: rec.placeholder!.version, hash: await textHash(text), size: 0 }, text } : null;
		};
		const freed = async (rec: TreeRecord): Promise<string | null> => {
			const stat = await fs.stat(rec.path);
			if (rec.kind === 'note') {
				if (!stat || unchanged(rec, stat) || (await this.notes.hasState(rec.fileId))) return null;
				const head = frontmatterBlock((await store.get<string>(`text:${rec.fileId}`)) ?? '');
				return head.startsWith(await disk(rec.path)) ? head : null;
			}
			if (!stat) return (await fs.stat(rec.path + PART))?.size === 0 ? '' : null;
			const idle = stat.mtime - (used[rec.fileId] ?? Infinity) >= DAY_MS;
			const kept = isText(classify(this.ctx, rec.path), rec.path) && rec.size <= BASE_TEXT_MAX && (await store.get<string>(`base:${rec.fileId}`)) !== undefined;
			return stat.size === 0 && rec.size > 0 && idle && !kept ? '' : null;
		};
		const left = new Set<string>();
		for (const rec of this.tree.all()) {
			if (rec.swap || this.tree.leftFile(rec.fileId) || (checked && !checked.includes(rec.fileId)) || (!rec.placeholder && modeFor(rec.path, this.modes) !== 'demand')) continue;
			try {
				const head = rec.placeholder ? null : await freed(rec);
				const swap = rec.placeholder ? await opened(rec) : head === null ? null : await standInOf(rec.kind, head, { version: rec.version, hash: rec.hash, size: rec.size });
				if (swap) await this.tree.set({ ...rec, swap }, true);
			} catch (e) {
				// REPORT: one file must not keep all of sync from starting.
				left.add(rec.fileId);
				this.events.emit('error', { message: e instanceof Error ? e.message : String(e), path: rec.path });
			}
		}
		this.unlooked = left;
		await store.set(FREED_CHECKED, left.size ? [...left] : true);
	}

	/** The server changed, moved or deleted a file this device holds as a placeholder: the placeholder follows. */
	private async followPlaceholder(rec: TreeRecord, file: FileMeta, noteEdited: boolean): Promise<void> {
		const ph = rec.placeholder!;
		if (file.deleted) {
			const same = await this.placeholderIntact(rec);
			// The file first: were Obsidian to end in between, a stand-in no record knows would go up as a new, empty file.
			if (same) await this.ports.fs.remove(rec.path, false);
			await this.tree.delete(rec.path);
			await this.ports.store.delete(`text:${rec.fileId}`);
			// Written into here while deleted there: what was written stays, as a new file.
			if (!same) this.ctx.again(rec.path);
			return;
		}
		let next: TreeRecord = rec;
		if (rec.path !== file.path) {
			const caseOnly = rec.path.toLowerCase() === file.path.toLowerCase();
			if ((caseOnly || !(await this.ports.fs.stat(file.path))) && (await this.ports.fs.stat(rec.path))) {
				await this.ports.fs.rename(rec.path, file.path);
				next = { ...next, path: file.path };
			}
		}
		// A note's text changes without a new version (the log says `note`): its frontmatter may have changed.
		if (file.version > ph.version || noteEdited) {
			next = { ...next, placeholder: { ...ph, version: file.version, hash: file.hash, size: file.size } };
			if (rec.kind === 'note') await this.addListed(STALE_HEADS, [rec.fileId]);
		}
		if (next !== rec) await this.tree.set(next);
		if (next.path !== rec.path) await this.wantWholeIfKept(next);
	}

	/** Whether a placeholder on disk is still exactly as written (nothing has written into it). */
	private async placeholderIntact(rec: TreeRecord): Promise<boolean> {
		const stat = await this.ports.fs.stat(rec.path);
		if (!stat) return false;
		if (unchanged(rec, stat)) return true;
		return rec.kind === 'note' ? (await textHash(await this.ports.fs.readText(rec.path))) === rec.hash : stat.size === 0;
	}

	/**
	 * Looks at a placeholder on disk. True when it stays a placeholder (unchanged: nothing to do). Otherwise it
	 * becomes an ordinary file first and the caller syncs it as usual:
	 * - deleted here: a real delete of the file, sent like any other;
	 * - a note written into (a property changed in Bases): the whole note comes down and the change merges into it;
	 * - a text that programs write (`standsForText`): the whole file comes down, and what was written is kept on this device, unless it's an edit
	 *   of the whole file;
	 * - another file written into: the new content is an edit, and goes up.
	 */
	private async placeholderStays(rec: TreeRecord): Promise<boolean> {
		const ph = rec.placeholder!;
		const stat = await this.ports.fs.stat(rec.path);
		if (stat && (await this.placeholderIntact(rec))) {
			// Re-recorded with what's on disk, so later passes see it unchanged without reading it again.
			if (!unchanged(rec, stat)) await this.tree.set({ ...rec, size: stat.size, mtime: stat.mtime });
			return true;
		}
		if (!stat || (rec.kind !== 'note' && !standsForText(this.ctx, rec.path))) {
			await this.tree.set({ ...rec, version: ph.version, hash: ph.hash, placeholder: undefined });
			return false;
		}
		// Not to go yet: left as it is, before the note's body is put under what was written.
		if (this.api.forAgent && !(await this.leaving.mayGo(rec.path, stat, await textHash(await this.ports.fs.readText(rec.path))))) return true;
		if (rec.kind === 'note') await this.downloadPlaceholder(rec);
		else {
			await this.downloadPlaceholder(rec);
			// (Else it would be cleared again right away, and the program's next line land in a stand-in once more.)
			if (!this.tree.byFile(rec.fileId)?.placeholder) await this.markUsed(rec.path);
		}
		return true;
	}

	/** Stand-ins (ids) that the disk kept as they are when the whole file was to take their place: until when they are left alone, for how long that was, and why. */
	private readonly standInsKept = new Map<string, { until: number; wait: number; why: string }>();

	/**
	 * Brings a placeholder's file down whole. A note: its document is fetched and written over the placeholder; when
	 * the placeholder was written into, that change merges in (the placeholder is the note's agreed text). Another
	 * file: downloaded over the placeholder; what was written into that is kept apart (`Arrival` in blob-sync.ts).
	 * → KEY: refused by the disk (on Windows, while a program has the stand-in open), another file is tried again after a while, longer each time, and
	 *   stays a stand-in until then. Else each line that the program writes, and each pass, would have the whole file fetched, and an error told.
	 * @param asked - a person opened it: tried at once
	 */
	private async downloadPlaceholder(given: TreeRecord, asked = false): Promise<void> {
		// A move of it waiting to go up goes first, so the server and this device agree where it is; the record is read
		// again after, since that may have moved it back (refused).
		if (await this.moveWaiting(given.fileId)) await this.resendPlaceholderMoves();
		const rec = this.tree.byFile(given.fileId);
		if (!rec?.placeholder) return;
		const now = this.clock().now();
		const kept = this.standInsKept.get(rec.fileId);
		if (kept && now < kept.until && !asked) return this.problem(rec.path, kept.why);
		// Git put something else in the stand-in's place.
		if ((await this.staysWithGit(rec.path)) && !(await this.placeholderIntact(rec))) return;
		// Named while it comes down (`current`, `file`), so a view waiting for it can tell its download from other work.
		// A file's chunks replace `file` with their own count (`Transfers.download`); a note counts no bytes.
		const named = this.progressOf.current;
		const file = { path: rec.path, bytesDone: 0, bytesTotal: rec.placeholder.size };
		this.progressOf.current = rec.path;
		this.progressOf.file = file;
		this.fetching.add(rec.fileId);
		try {
			const remote = await this.api.file(rec.fileId);
			if (rec.kind === 'note') {
				// The server's segments are taken as they are: this device holds none of the note, so there is
				// nothing to move onto them (adopting from an empty document would read as a clash).
				await this.notes.setLayout(rec.fileId, await this.api.noteLayout(rec.fileId));
				await this.notes.sync(rec.fileId);
				await this.bodyUnderWrittenPlaceholder(rec);
				// Missing: she asked for it, or for its folder, after it went. (One of only properties, or empty, has no more in it than
				// its stand-in had: left out, it would be told as deleted once this is over.)
				await writeNote(this.ctx, rec.fileId, remote, { wanted: true });
				await this.ports.store.delete(`spliced:${rec.fileId}`);
			} else {
				await syncBlob(this.ctx, rec.path, remote);
				this.standInsKept.delete(rec.fileId);
			}
		} catch (e) {
			// PROPAGATE: only the disk's own refusal has the next try wait.
			if (rec.kind !== 'note' && !(e instanceof SyncError || e instanceof WaitingForWifi)) {
				const wait = kept ? Math.min(kept.wait * 2, STAND_IN_KEPT_MAX_MS) : STAND_IN_KEPT_MS;
				this.standInsKept.set(rec.fileId, { until: now + wait, wait, why: e instanceof Error ? e.message : String(e) });
			}
			throw e;
		} finally {
			this.fetching.delete(rec.fileId);
			this.progressOf.current = named;
			if (this.progressOf.file === file) this.progressOf.file = null;
		}
	}

	/**
	 * A note placeholder written into before it came down: a property changed in Bases, or a line added by a capture
	 * plugin. The server's body is put back between what is now the frontmatter and what was added after it, and the
	 * agreed text becomes the placeholder plus that body, so the merge in \`writeNote\` sees only the person's change
	 * (without this, any line added below the frontmatter clashed with the whole body and made a conflict copy).
	 */
	private async bodyUnderWrittenPlaceholder(rec: TreeRecord, tries = 5): Promise<void> {
		if (!(await this.ports.fs.stat(rec.path))) return;
		const disk = await this.ports.fs.readText(rec.path);
		if ((await textHash(disk)) === rec.hash) return;
		// An earlier try that stopped part-way (the app closed, a write failed) wrote down what it was doing. If the
		// disk is still as it found it, it starts over from the same placeholder; otherwise the body is already back
		// (and perhaps written into since), so only the agreed text is made sure of: never a second body.
		const key = `spliced:${rec.fileId}`;
		const earlier = await this.ports.store.get<{ placed: string; before: string; base: string }>(key);
		const diskHash = await textHash(disk);
		if (earlier && diskHash !== earlier.before) {
			await this.ports.store.set(`text:${rec.fileId}`, earlier.base);
			return;
		}
		const server = joinTexts(await this.notes.texts(rec.fileId));
		// The whole note is there already (put back from a backup, say): nothing was added to a stand-in.
		if (disk === server) return this.ports.store.set(`text:${rec.fileId}`, disk);
		const placed = earlier?.placed ?? (await this.ports.store.get<string>(`text:${rec.fileId}`)) ?? '';
		// The head as the placeholder holds it: a release finding frontmatter by other rules may have cut it elsewhere
		// than frontmatterBlock does now. While both texts still start with it, it is where they split. An empty one
		// (a note with no frontmatter, or none recorded) holds no head: what was written into it is read for one.
		const held = placed !== '' && disk.startsWith(placed) && server.startsWith(placed);
		const body = server.slice(held ? placed.length : frontmatterBlock(server).length);
		const head = held ? placed : frontmatterBlock(disk);
		const added = disk.slice(head.length);
		// A line added after a body without a final line break starts a line of its own, not glued onto the last
		// (the agreed text keeps the server's body as it is, so the merge reads the break as the person's).
		const joint = added && body && !body.endsWith('\n') ? '\n' : '';
		await this.ports.store.set(key, { placed, before: diskHash, base: placed + body });
		// Changed again in this moment: from the start, with that in it. (A program that never stops: merged as it is.)
		if (!(await replaceNote(this.ctx, rec, rec.version, disk, head + body + joint + added))) return tries > 1 ? this.bodyUnderWrittenPlaceholder(rec, tries - 1) : undefined;
		await this.tree.set(rec);
		await this.ports.store.set(`text:${rec.fileId}`, placed + body);
	}

	/** Downloads the placeholders waiting for it (their part is kept again), as far as it can. Returns their paths. */
	private async downloadPending(): Promise<string[]> {
		const done: string[] = [];
		const left: string[] = [];
		const listed = await this.listed(TO_DOWNLOAD);
		const count = new PullCount();
		for (const fileId of listed) {
			const ph = this.tree.byFile(fileId)?.placeholder;
			if (ph) count.expect(fileId, ph.size);
		}
		await this.counting(count, async () => {
			for (const fileId of listed) {
				await this.takeCodeTurns();
				// (Not to be waited for: a new Oxidian starts right after, on the same files.)
				if (!this.started) return;
				const rec = this.tree.byFile(fileId);
				if (!rec?.placeholder) {
					count.applied(fileId);
					continue;
				}
				// Decided here, from the placeholder's own size: one that may not travel yet costs no request (this runs
				// after every read of the log, and the list can be long on roaming data). Notes are never limited.
				const why = rec.kind === 'note' ? null : await this.mobile.waitsFor(rec.placeholder.size);
				if (why) {
					this.mobile.hold(rec.path, why);
					left.push(fileId);
					count.applied(fileId);
					continue;
				}
				try {
					await this.downloadPlaceholder(rec);
				} catch {
					left.push(fileId);
					continue;
				} finally {
					count.applied(fileId);
				}
				if (this.tree.byFile(fileId)?.placeholder) left.push(fileId);
				else done.push(this.tree.byFile(fileId)!.path);
			}
		});
		// (Stopped, the list stays as it is: the engine started next goes on with it, and passes over what is here by then.)
		if (this.started) await this.ports.store.set(TO_DOWNLOAD, left);
		this.standInsToCome = new Set(left);
		return done;
	}

	/**
	 * Rewrites placeholder notes whose frontmatter changed elsewhere, so their properties here stay current. Those that can't be looked at
	 * now stay on the list, and keep nothing else from being done.
	 */
	private async refreshHeads(): Promise<void> {
		const left = new Set(await this.listed(STALE_HEADS));
		const ids = [...left].filter((id) => !this.outOfSight(this.tree.byFile(id)?.path ?? ''));
		if (!ids.length) return;
		for (let i = 0; i < ids.length; i += 200) {
			let heads: { fileId: string; version: number; head: string }[];
			try {
				heads = await this.api.noteHeads(ids.slice(i, i + 200));
			} catch {
				return;
			}
			// (Asked for and not answered: gone or hidden, which the log says on its own.)
			for (const id of ids.slice(i, i + 200)) left.delete(id);
			for (const h of heads) {
				const rec = this.tree.byFile(h.fileId);
				if (!rec?.placeholder) continue;
				try {
					await this.refreshHead(rec, rec.placeholder, h);
				} catch (e) {
					// REPORT: the next pass tries again. (One that can't even be looked at lies in a part that the status names.)
					left.add(h.fileId);
					if (!(await this.mayBeGone(rec.path))) this.events.emit('error', { message: e instanceof Error ? e.message : String(e), path: rec.path });
				}
			}
		}
		await this.ports.store.set(STALE_HEADS, [...left]);
	}

	/** One of `refreshHeads`: a placeholder note gets the frontmatter its note has now, unless somebody wrote into it. */
	private async refreshHead(rec: TreeRecord, stands: StandsFor, { head, version }: { head: string; version: number }): Promise<void> {
		if ((await this.staysWithGit(rec.path)) || !(await this.placeholderIntact(rec)) || rec.hash === (await textHash(head))) return;
		const over = await this.ports.fs.readText(rec.path);
		// Written into in this moment: its own look brings the note down.
		if ((await textHash(over)) !== rec.hash) return;
		await this.writePlaceholder(rec.path, rec.fileId, 'note', head, { ...stands, version: Math.max(stands.version, version) }, over);
	}

	/**
	 * Turns files on demand that haven't been used here for `idleMs` back into placeholders, to free space. Only a
	 * file whose disk copy is exactly the server's: an edit not sent yet, or a note open in an editor, keeps it.
	 * Returns how many were cleared. Runs in the engine's queue.
	 */
	evictIdle(idleMs: number): Promise<number> {
		this.evictions++;
		return new Promise((resolve) => {
			this.enqueue(async () => {
				let cleared = 0;
				try {
					await this.ready;
					if (this.progressOf.paused || !this.headsReady()) return resolve(0);
					// Read once to find what may be idle; each file found is read again, and cleared, in its own turn of
					// `usingUsed`, so a mark made since (`markUsed`) keeps it.
					const seen = await this.usingUsed(async () => {
						// Read afresh once per clean-up.
						this.usedCache = null;
						return { ...(await this.usedTimes()) };
					});
					const now = this.clock().now();
					const started: string[] = [];
					for (const rec of this.tree.all()) {
						if (rec.placeholder || this.tree.leftFile(rec.fileId) || modeFor(rec.path, this.modes) !== 'demand') continue;
						const last = seen[rec.fileId];
						// Never seen used since it went on demand (a record from before): its clock starts now.
						if (last === undefined) {
							started.push(rec.fileId);
							continue;
						}
						if (now - last < idleMs || this.outOfSight(rec.path)) continue;
						const done = await this.usingUsed(async () => {
							// Any other time than the one read above is a mark made since: kept, whatever the clock says
							// (`evictIdle(0)` would otherwise clear a file marked in the same millisecond).
							if ((await this.usedTimes())[rec.fileId] !== last) return false;
							return this.clearToPlaceholder(rec);
						});
						if (done) cleared++;
					}
					if (started.length)
						await this.usingUsed(async () => {
							const used = await this.usedTimes();
							// A mark made meanwhile is the newer word.
							for (const id of started) used[id] ??= now;
							await this.ports.store.set(USED, used);
						});
				} catch (e) {
					this.events.emit('error', { message: e instanceof Error ? e.message : String(e) });
				} finally {
					this.evictions--;
				}
				resolve(cleared);
			});
		});
	}

	/** Notes can only be cleared while the server is known to give frontmatter back (connected at least once). */
	private headsReady(): boolean {
		return this.serverVersion !== null && this.headsServed();
	}

	private async clearToPlaceholder(rec: TreeRecord): Promise<boolean> {
		// (Let go of: its last text still has to reach the file.)
		if (this.unsettled(rec) || this.ctx.held.has(rec.fileId) || this.ctx.letGo.has(rec.fileId) || this.progressOf.failed.has(rec.path)) return false;
		if (rec.kind === 'note' && this.notes.unsent(rec.fileId)) return false;
		const stat = await this.ports.fs.stat(rec.path);
		if (!stat || (await this.staysWithGit(rec.path))) return false;
		let text = '';
		if (rec.kind === 'note') {
			text = await this.ports.fs.readText(rec.path);
			if ((await textHash(text)) !== rec.hash) return false;
		} else if (!unchanged(rec, stat) && !(await this.diskHashIs(rec.path, rec.hash))) return false;
		const over = rec.kind === 'note' ? text : stat;
		return this.writePlaceholder(rec.path, rec.fileId, rec.kind, frontmatterBlock(text), { version: rec.version, hash: rec.hash, size: rec.size }, over);
	}

	/** Whether a file on disk holds exactly the content with this hash. */
	private async diskHashIs(path: string, hash: string): Promise<boolean> {
		const disk = await diskState(this.ctx, path, undefined);
		return disk.exists && disk.hash === hash;
	}

	/**
	 * Whether sync sends this path to the server (it will register it, if it hasn't yet): false for a file in a
	 * git repository, a per-device file, an excluded one, and this device's own files. Asked by what must know
	 * whether another device can ever have the file (the comments build gate).
	 */
	willSync(path: string): boolean {
		return willSync(this.ctx, path);
	}

	/** The server's id for a synced file on this device, or null. */
	fileIdOf(path: string): string | null {
		path = this.spelledHere(path);
		return this.movedAway(path) ? null : (this.tree.get(path)?.fileId ?? null);
	}

	/** Whether a synced file is a note (live text) or a file kept whole (a very large .md is one too). */
	kindOf(path: string): 'note' | 'blob' | null {
		path = this.spelledHere(path);
		return this.tree.get(path)?.kind ?? null;
	}

	/**
	 * Brings back an earlier version of a file (not a note): its content is written to the disk from chunks the
	 * server still has, then sent as the newest version, so every device gets it and the history keeps both. A
	 * change here not sent yet goes first, so it's in the history too. A deleted file comes back as a new file at
	 * its old path (or beside it, if that's taken). Resolves with the path it's at.
	 */
	restoreVersion(fileId: string, version: number): Promise<string> {
		return new Promise((resolve, reject) =>
			// The person asked for it: the mobile-data limits hold back neither the old version's download nor its upload.
			this.enqueue(() => this.mobile.byPerson(async () => {
				try {
					let rec = this.tree.byFile(fileId);
					if (rec && rec.kind !== 'blob') throw new SyncError('not-found');
					if (rec) {
						await this.syncPath(rec.path);
						rec = this.tree.byFile(fileId);
					}
					const info = await this.api.versions(fileId);
					const v = info.versions.find((x) => x.version === version);
					if (!v || (!rec && !info.deleted)) throw new SyncError('not-found');
					let path = rec?.path ?? info.path;
					if (!rec && ((await this.ports.fs.stat(path)) || this.tree.get(path))) path = await freePath(this.ctx, path);
					if (!v.current || !rec) {
						const old: FileMeta = { fileId, path, kind: 'blob', scope: 'vault', owner: '', version, hash: v.hash, size: v.size, mtime: v.mtime, deleted: false, level: 'edit', chunks: v.chunks };
						// The file as just synced is in the history too, so it may be replaced. One saved (or made)
						// while the old version comes down isn't: the old one goes beside it.
						const before = await this.ports.fs.stat(path);
						const synced = this.tree.get(path);
						const file = path;
						let landed = false;
						try {
							const at = await this.ctx.transfers.download(old, file, async () => {
								const now = await this.ports.fs.stat(file);
								if (now && !sameStat(now, before)) return { path: await freePath(this.ctx, file), over: null };
								// The file is away for a moment as it's replaced. If the app closes then, it must be read as one to bring
								// down, not as one deleted here (for everyone): so it's recorded as older than the server's.
								// (A stand-in's record is marked instead: it has the server's version apart.)
								if (synced?.placeholder) await this.tree.set({ ...synced, swap: { to: synced.placeholder, text: '' } }, true);
								// → GOTCHA: with a time no file has. A file on its way out while another program has it open is listed as
								//   it was, and taken for unchanged by its time and size it would be recorded as the newest again: once
								//   that program lets go it's gone, deleted here (for everyone). Read, it says so.
								else if (synced) await this.tree.set({ ...synced, version: 0, mtime: -1 });
								return { path: file, over: now };
							});
							path = at ?? file;
							landed = true;
						} finally {
							// Failed, the file may be on its way out though the disk still lists it (Windows, while another program
							// has it open): it stays recorded as older, and the look decides.
							// (In a stand-in's place it's an edit of the whole file, not something that was written into the stand-in.)
							const stands = path === file && synced?.placeholder;
							if (synced && landed && (await this.ports.fs.stat(file))) await this.tree.set(stands ? { ...synced, version: stands.version, hash: stands.hash, placeholder: undefined } : synced);
							else if (synced) this.ctx.again(file);
						}
						if (rec) await this.syncPath(path);
						else await this.markedAgain.isBack(path, fileId, () => this.syncPath(path));
					}
					resolve(path);
				} catch (e) {
					reject(e);
				}
			}))
		);
	}

	/**
	 * Brings back a deleted note from its newest kept text: written at its old path (or beside it, if that's
	 * taken) and synced as a new note. Resolves with the path it's at.
	 * @param n - the number of an earlier text to bring back instead
	 */
	restoreDeletedNote(fileId: string, n?: number): Promise<string> {
		return new Promise((resolve, reject) =>
			this.enqueue(async () => {
				try {
					const { path: old, versions } = await this.api.noteVersions(fileId);
					if (!versions.length) throw new SyncError('not-found');
					const { text } = await this.api.noteVersion(fileId, n ?? versions[0].n);
					let path = old;
					if ((await this.ports.fs.stat(path)) || this.tree.get(path)) path = await freePath(this.ctx, path);
					await this.ports.fs.writeText(path, text);
					await this.markedAgain.isBack(path, fileId, () => this.syncPath(path));
					resolve(path);
				} catch (e) {
					reject(e);
				}
			})
		);
	}

	/**
	 * After the person was asked: each file that was waiting may make one more conflict copy past the day's or the
	 * vault's cap, and they're looked at again.
	 */
	allowConflicts(): void {
		for (const path of this.progressOf.conflictCap?.paths ?? []) this.ctx.conflictAllowed.add(path);
		this.progressOf.conflictCap = null;
		this.queuePass();
	}

	/** A conflict copy went past a cap: the file waits, and the person is asked (once per cap and file). */
	private conflictCapped(e: ConflictCapError): void {
		if (e.kind === 'pass') return;
		const cap = this.progressOf.conflictCap;
		if (cap?.paths.includes(e.path)) return;
		this.progressOf.conflictCap = { kind: cap?.kind === 'vault' ? 'vault' : e.kind, paths: [...(cap?.paths ?? []), e.path].slice(-1000) };
		this.events.emit('conflict-cap', { path: e.path, kind: e.kind });
	}

	/** Tells the person (an event each), then tells the server this device has shown them. */
	private showNotices(notices: PersonNotice[]): void {
		for (const n of notices) this.events.emit('notice', n);
		const last = Math.max(...notices.map((n) => n.id));
		void this.api.seeNotices(last).catch(() => {});
	}

	/** The files (ids) that the question named when it was last told. More may be held by now, and they hear of it only with the next scan. */
	private askedOf: ReadonlySet<string> = new Set();

	/**
	 * The person's yes: the files they were asked about are deleted in the vault. What went missing since is counted anew: a yes to 40
	 * files is none to the 5,000 of a drive that went away meanwhile. Asked about nothing any more, it allows nothing.
	 * → KEY: it's a yes to the files that the question named, not to all that are held. Without a connection no scan tells of more.
	 */
	confirmDeletes(): void {
		this.answered = new Set([...this.askedOf].filter((fileId) => this.heldDeletes.has(fileId)));
		// (What went before this answer isn't counted with what goes after it.)
		if (this.answered.size) this.goneLately.clear();
		this.progressOf.paused = false;
		this.queuePass();
	}

	/**
	 * @description The person's other answer: the files they were asked about, and whatever else is missing by now with nothing that said
	 *   so, come down again from the vault, each as this device keeps it. Out of reach, they come once the server isn't, and one renamed
	 *   here before it was gone, once the server knows its new name. Those that don't sync here now can't come: they stay asked about, for
	 *   when they do.
	 * @returns how many stay in the vault alone, as they were in a folder that isn't kept on this device
	 */
	bringBack(): Promise<{ notKept: number }> {
		this.answered = new Set();
		this.deletesAllowed = false;
		return new Promise((resolve, reject) =>
			this.enqueue(async () => {
				try {
					// (PROPAGATE: where the disk won't say, all of them stay asked about. So do those in a part of it that can't be seen now.)
					const entries = await this.listDisk();
					this.ctx.gitRepos = this.ports.fs.gitRepos();
					const onDisk = new Set(entries.map((e) => e.path));
					const placeOf = this.places();
					const kept = this.keptRecords().filter((r) => !this.outOfSight(placeOf(r)));
					// (Not what she deleted in Obsidian beside the question, which only waits for its turn or for the server. What another program
					// deleted meanwhile comes too: it's what she means by "them".)
					const missing = kept.filter((r) => this.missingOn(onDisk, r, placeOf(r)) && !this.unsettled(r) && !this.isHerDelete(r));
					// (One that may be another that was moved comes too: then it's there twice, and none is lost.)
					const { sure: moved } = await this.elsewhereFor(missing, entries, placeOf);
					const come = missing.filter((r) => !moved.has(placeOf(r)));
					const notKept = come.filter((r) => modeFor(placeOf(r), this.modes) === 'skip').length;
					const syncHere = new Set(kept.map((r) => r.fileId));
					const notNow = new Set([...this.heldDeletes].filter((fileId) => this.recordOf(fileId) && !syncHere.has(fileId)));
					const gone: TreeRecord[] = [];
					for (const rec of come) if (!(await this.notTakenAway(rec, placeOf(rec)))) gone.push(rec);
					// Answered: while they come down, the status says that, and doesn't ask any more.
					this.progressOf.paused = false;
					this.progressOf.comingBack = gone.length > 0;
					this.status();
					await this.listToComeAgain(gone.map((r) => r.fileId));
					for (const { fileId } of gone) {
						this.waitsNoMore(fileId);
						this.judged.delete(fileId);
					}
					this.goneLately.clear();
					await this.fetchPending();
					await this.setHeld(notNow);
					this.queuePass();
					resolve({ notKept });
				} catch (e) {
					this.progressOf.paused = this.heldDeletes.size > 0;
					this.status();
					reject(e);
				} finally {
					this.progressOf.comingBack = false;
				}
			})
		);
	}

	/**
	 * Whether a missing file was deleted by this person: in Obsidian, or as one of a few that may go. Not one that is asked about, that
	 * another program deleted, or that nothing is known of yet (it may be moved, or have gone with all of the vault).
	 */
	private isHerDelete({ fileId }: TreeRecord): boolean {
		const by = this.judged.get(fileId) ?? this.toldGone.get(fileId)?.by;
		return !this.heldDeletes.has(fileId) && by !== 'another' && (!!by || this.judged.has(fileId) || !!this.tree.leftFile(fileId));
	}

	/** Whatever the next pass finds missing is deleted, however much it is. */
	private allowDeletes(): void {
		this.deletesAllowed = true;
		this.progressOf.paused = false;
		this.queuePass();
	}

	/**
	 * @description Before a note's first editor binds: its document gets the server's state if it has none here, and
	 *   whatever is on disk now (a save or another app's change not yet read). From then on the editor owns the file,
	 *   and the document is written back over it on close.
	 * @returns what was read; null when the note mustn't open now (no state to be had, or it waits past a conflict cap)
	 */
	private async readInForOpening(path: string, fileId: string): Promise<string | null> {
		// A note with a record but no Yjs state here (imported from the setup program's list, kept through a folder
		// reset, or taken from a shared store) would open EMPTY until the server answers, and an editor bound to that
		// writes the empty text back over the note. Its state comes first; when it can't be had (offline), the note
		// isn't opened, and disk edits meanwhile go up through the scan.
		if (!(await this.notes.hasState(fileId))) {
			try {
				await this.notes.sync(fileId);
			} catch (e) {
				// RECOVER: not opened is "not synced yet" to the binding. Offline (or the server's limits) is expected
				// and not reported; anything else is.
				if (!transient(e)) this.events.emit('error', { message: e instanceof Error ? e.message : String(e), path });
				return null;
			}
		}
		let last = '';
		const read = await this.takenIn(path, async () => {
			await syncNoteLocal(this.ctx, path, true);
			last = await lastRead(this.ctx, path);
			return true;
		});
		return read ? last : null;
	}

	/** Reads a note's file in for its opening. False when that can't be now (`read` may say so too): the note isn't opened. */
	private async takenIn(path: string, read: () => Promise<boolean>): Promise<boolean> {
		try {
			try {
				return await read();
			} catch (e) {
				if (!(e instanceof ConflictCapError && e.kind === 'pass')) throw e;
				// This pass already made its copies, but the person opening one file can't be a loop: its copy is made now.
				const made = this.ctx.conflicts;
				this.ctx.conflicts = 0;
				try {
					return await read();
				} finally {
					this.ctx.conflicts = made + this.ctx.conflicts;
				}
			}
		} catch (e) {
			// Waiting past a conflict cap: its disk text is the version that waits, so no editor is bound to the
			// document (it would be written over the file on close). It opens as an ordinary file.
			if (e instanceof ConflictCapError && e.kind !== 'pass') {
				this.conflictCapped(e);
				return false;
			}
			// Not opened: the document would be written over a disk edit it never read in. The binding tries again.
			this.events.emit('error', { message: e instanceof Error ? e.message : String(e), path });
			return false;
		}
	}

	/**
	 * Opens a file's presence alone (`LivePresence`): who else has it open and where they are, for a file that isn't
	 * a note (a PDF). Nothing is read, downloaded or written, and the file isn't held: sync goes on syncing it.
	 * Null for a file sync doesn't know (not synced yet).
	 */
	async openPresence(path: string): Promise<LivePresence | null> {
		await this.ready;
		path = this.spelledHere(path);
		const rec = this.tree.get(path);
		if (!rec) return null;
		return this.notes.openPresence(rec.fileId);
	}

	/**
	 * The person left a note: the editor tab that showed it closed, and none still shows it (a tab switched to another
	 * note hasn't left it). A new note's typing hold ends then (see `NoteDocs.left`). Nothing once stopped.
	 * @param fileId - the note, as its `LiveNote.fileId`
	 */
	noteLeft(fileId: string): void {
		if (this.started) this.notes.left(fileId);
	}

	/** Opens a note for live editing. The editor then owns the disk file until `close()`. */
	async openNote(path: string): Promise<LiveNote | null> {
		// Only the tree must be loaded: waiting for the queue (uploads, the network) would hold up the editor.
		await this.ready;
		path = this.spelledHere(path);
		if (!this.noticed) return null;
		// Another file by now than the one known by the name: not synced yet, as any new note.
		if (this.movedAway(path)) return null;
		// A placeholder is downloaded first: opening is what "on demand" waits for.
		if (this.tree.get(path)?.placeholder) await this.downloadNow(path);
		path = this.spelledHere(path);
		const rec = this.tree.get(path);
		// (Being written, or freed, in this moment: the binding tries again. Nor one that is to come again: what is there is something else.)
		if (!rec || rec.kind !== 'note' || rec.placeholder || this.unsettled(rec) || this.comesAgain(path)) return null;
		// (What is there may be another file, which the server hasn't said yet.)
		if (this.ctx.inQuestion.has(rec.fileId)) return null;
		// Git's, or the disk won't say: an editor of its own, as for any file that doesn't sync.
		if (await this.staysWithGit(path).catch(() => true)) return null;
		const fileId = rec.fileId;
		// → KEY: a note an editor already holds is never read in from the disk again: the document is ahead of the
		//   file (typing reaches the file only through the editor's saves), so the disk can only be older. A second
		//   pane gets the document as it is.
		const last = this.ctx.held.has(fileId) ? '' : await this.readInForOpening(path, fileId);
		if (last === null) return null;
		// Its disk edit is held (`OutgoingGate`): not in the document, which an editor would write over the file.
		if (this.leaving.list().some((held) => held.path === path && held.kind !== 'forbidden')) return null;
		// Freed while it was read in, or another file now.
		const now = this.tree.get(path);
		if (now?.fileId !== fileId || now.placeholder || this.unsettled(now)) return null;
		this.ctx.held.add(fileId);
		const opening: Opening = this.opens.get(fileId) ?? { panes: 0, last };
		opening.panes++;
		this.opens.set(fileId, opening);
		const live = await this.notes.open(fileId);
		const close = live.close.bind(live);
		const release = live.release.bind(live);
		const leave = (bound: boolean, saved?: () => string | undefined, own?: (text: string) => boolean) => {
			const editor = bound && live.ready?.() !== false ? joinTexts(live.segments()) : undefined;
			(bound ? close : release)();
			// Two panes on one note: closing one leaves it held by the other.
			if (--opening.panes > 0) return;
			this.opens.delete(fileId);
			this.ctx.held.delete(fileId);
			// An editor bound to the document that left it: the document is the truth, written to the disk, and the
			// editor's last, possibly older, save isn't read back in (`editor`). One still on the note: the file may hold a
			// save made since (queued behind this), so it's merged as any save, never written over. So is what another
			// program saved, before the close or since; against `saved`, what Obsidian last saved from the editor, when it
			// was bound (see `LiveNote.close`, `release`). Either way a file missing now was
			// deleted or moved meanwhile, and isn't written back; nor is it looked at here: its own delete or rename
			// event does that (a look here would take a rename for a delete, and the rename for a new note).
			this.ctx.letGo.set(fileId, () => ({ leaving: true, letsGo: true, base: saved?.(), editor, own }));
			this.enqueue(async () => {
				const at = this.tree.byFile(fileId)?.path;
				// (Its folder became a repository while it was open: the file is as the editor left it.)
				if (at !== undefined && (await this.staysWithGit(at))) this.ctx.letGo.delete(fileId);
				else if (this.ctx.letGo.has(fileId)) await writeNote(this.ctx, fileId);
				// Chosen "Not on this device" while it was open: it leaves now that it's closed.
				if (this.toLeave.has(fileId)) await this.removePending();
			});
		};
		live.close = (saved, own) => leave(true, saved, own);
		live.release = (base?: string, own?: (text: string) => boolean) => leave(false, () => base, own);

		// → KEY: that waited for the server, up to seconds. What was saved into the file meanwhile (a mark drawn at once) is in
		//   no document, and whoever gets the note takes the document for the truth: it would be taken out again, for everyone.
		opening.read ??= this.takenIn(path, () => readSaved(this.ctx, fileId, opening.last));
		if ((await opening.read) && !this.ctx.inQuestion.has(fileId)) return live;
		live.release();
		return null;
	}

	/**
	 * @description Another program changed the file of a note that is open live. Every view that shows one asks this before it takes that in,
	 *   as whatever a view of a live note takes in is with everybody a moment later.
	 * → KEY: only what is known here is asked, so an edit goes on at once, with or without a connection. And whether this is still the folder
	 *   that sync started in: in another one, the file is somebody else's.
	 * @param text - what the file holds now
	 * @param had - what it held before, as the view last read or saved it
	 * @returns true: an edit like any other. False: another file may have been put over this one. Every view of the note was let go of by
	 *   then (`LiveNote.onClosed`, `PUT_OVER`), and shows the file as one that isn't live; the server is asked (`putOver`).
	 */
	async mayTakeIn(fileId: string, text: string, had?: string): Promise<boolean> {
		// (RECOVER: whoever stops sync for that was told of it. Where the disk gave no answer, the next look at the file asks again.)
		if (!(await this.ownFolder().then(() => true, () => false))) {
			this.notes.letGo(fileId, PUT_OVER);
			return false;
		}
		const rec = this.tree.byFile(fileId);
		// (A plugin may have written it, here in Obsidian. The view may ask before anything told of the change: `fileChanged`.)
		if (rec) this.madeHere.wrote(this.placeOf(rec), this.ports.madeBy?.(this.placeOf(rec)) === 'here');
		const another = rec && this.ctx.held.has(fileId) ? await this.mayBeAnother(rec, text) : null;
		if (another && this.ctx.held.has(fileId)) {
			this.ctx.inQuestion.set(fileId, { text, had, ...another });
			this.notes.letGo(fileId, PUT_OVER);
		}
		const isEdit = !this.ctx.inQuestion.has(fileId);
		// (Whether the server hears of that at once is nothing the edit waits for.)
		if (rec && isEdit) this.ctx.mayBe.textReplaced(rec, text, had).catch((e: unknown) => this.fileFailed(rec.path, e));
		return isEdit;
	}

	/**
	 * What another program wrote into the file of a note that is open live goes into the note (`takeIntoOpen`), once that may be (`mayTakeIn`).
	 * @returns false: it couldn't, and the view takes it in itself
	 */
	async takeIn(fileId: string, text: string, had: string): Promise<boolean> {
		try {
			return await takeIntoOpen(this.ctx, fileId, text, had);
		} catch (e) {
			// REPORT, then RECOVER: no more conflict copies may be made now, say.
			this.events.emit('error', { message: `Couldn't merge what changed: ${e instanceof Error ? e.message : String(e)}`, path: this.pathOfFile(fileId) ?? undefined });
			return false;
		}
	}

	/** A view of a note that is open live saved it: the file held `before`, and holds `text` now. */
	savedLive(fileId: string, before: string, text: string): void {
		this.ctx.justWritten.wrote(fileId, before, text);
		this.ctx.savedOpen.set(fileId, text);
	}

	/** A view that takes in by itself what changes in its file (a sheet, a drawing) saved it, open live or not: it held `before`, and holds `text` now. */
	viewSaved(fileId: string, before: string, text: string): void {
		this.ctx.justWritten.wrote(fileId, before, text);
	}

	/**
	 * What another program wrote into the file of such a view, as if it had read what that held last (`JustWritten.ofLast`). As it is, where another file may
	 * have been put there (`isAnother`): that has read nothing of this one, and nothing of this one goes into it.
	 * @param now - what the file holds
	 * @param last - what it held, as the view last read or saved it
	 */
	async ofLast(fileId: string, now: string, last: string, merge: MergeRecords): Promise<string> {
		// (Nor where the folder is another one by now: that file is somebody else's. Whoever stops sync for that was told of it.)
		if (!(await this.ownFolder().then(() => true, () => false))) return now;
		const rec = this.tree.byFile(fileId);
		if (rec && (await this.isAnother(rec, now, last))) return now;
		const older = await this.ctx.olderThan(rec?.path ?? '', fileId, now, last);
		return this.ctx.justWritten.ofLast(fileId, { older, now, last }, merge);
	}

	/**
	 * Whether another file may have been put over one that a view shows, open live or not.
	 * → KEY: what the view then saves there, with what was made in it and not saved yet, is no file that is known. So what was put there counts, until the
	 *   server has said what becomes of it (`Ctx.inQuestion`): taken for an edit of the one that was open, all of it would go to those who have that.
	 */
	private async isAnother(rec: TreeRecord, now: string, had: string): Promise<boolean> {
		const { inQuestion } = this.ctx;
		if (inQuestion.has(rec.fileId)) return true;
		const another = await this.mayBeAnother(rec, now);
		if (!another) return false;
		inQuestion.set(rec.fileId, { text: now, had, ...another });
		this.notes.letGo(rec.fileId, PUT_OVER);
		return true;
	}

	/** Whether `text` is what another file held: since when it's there, for whoever asks once more (`Ctx.inQuestion`). Null: it's none that is known. */
	private async mayBeAnother(rec: TreeRecord, text: string): Promise<{ putAt?: number } | null> {
		this.ctx.mayBe.changed();
		try {
			const putAt = (await this.ports.fs.stat(this.placeOf(rec)))?.mtime;
			return (await this.ctx.mayBe.elsewhere(rec, { hash: await textHash(text), size: text.length, text })).length ? { putAt } : null;
		} catch (e) {
			// RECOVER: it may be, then. The file goes its own way, which asks again.
			this.events.emit('error', { message: `Couldn't look at what changed: ${e instanceof Error ? e.message : String(e)}`, path: rec.path });
			return {};
		}
	}

	// ── Inside ──

	/** Queues `task`, after what a burst of vault events has gathered so far (see `vaultEvent`). `reads`, `anyOrder`: see `queueTask`. */
	private enqueue(task: () => Promise<void>, reads = false, anyOrder = reads): void {
		this.flushBurst();
		this.queueTask(task, reads, anyOrder);
	}

	/** Queues a read of the log, counted as one (`readsQueued`). */
	private enqueueRead(read: () => Promise<void>): void {
		this.readsQueued++;
		const counted = () =>
			read().finally(() => {
				this.readsQueued--;
				this.readsEnded++;
			});
		this.enqueue(counted, true);
	}

	/**
	 * @param reads - `task` reads the log itself where that is due, before anything that it sends (`lookAll`, `sendNewFiles`), or does nothing else
	 * @param anyOrder - a file told of from now on may be looked at before it, with a burst that is queued already (`flushBurst`): it moves and deletes nothing that was told of
	 */
	private queueTask(task: () => Promise<void>, reads = false, anyOrder = reads): void {
		if (!anyOrder) this.burstQueued = null;
		this.queued++;
		this.queue = this.queue
			.then(() => {
				for (const answer of [...this.reportsDue]) answer();
				// (What a pass put off and couldn't read at its end goes before each thing that is queued ahead of the next read.)
				return this.newsPutOff && !reads ? this.pullBetween().then(task) : task();
			})
			.catch((e: unknown) => {
				// Signed out for good: said once (`signed-out`), not again by everything that was still queued.
				if (this.signedOut && e instanceof SyncError) return;
				this.events.emit('error', { message: e instanceof Error ? e.message : String(e) });
			})
			.finally(() => {
				this.queued--;
				if (!this.queued) this.drainAgain();
				if (!this.queued) this.placeLate();
				this.status();
			});
	}

	/**
	 * Queues a move from `from` to `to` (a folder's both end in `/`). Listed as pending at `to` until it has run
	 * (`placeholderMayChange`), and at `from` until it starts (`Ctx.movingFrom`): work ahead of it in the queue (a
	 * read of the server's log, a pass) finds the file gone from `from`, and must neither delete it nor write it back
	 * there. The move's own change, read back from the server's log, writes the note's document where it now is.
	 * @param task - true: files that came late are to be moved here by the log (`wentAlong`), before the move after this one has its turn
	 */
	private enqueueMove(from: string, to: string, task: (move: (typeof this.moving)[number]) => Promise<boolean | void>): void {
		const count = (moves: Map<string, number>, key: string, by: number) => {
			const n = (moves.get(key) ?? 0) + by;
			if (n > 0) moves.set(key, n);
			else moves.delete(key);
		};
		count(this.movesTo, to, 1);
		count(this.movesFrom, from, 1);
		count(this.movesAhead, to, 1);
		const read = this.positionKnown ? this.position : undefined;
		const move: (typeof this.moving)[number] = from.endsWith('/') ? { from: from.slice(0, -1), to: to.slice(0, -1), read } : { from, to, file: true, read };
		// (Obsidian tells of a folder's files one by one too, thousands maybe: that is nothing new.)
		const wentAlong = !!move.file && this.foldersTold.some((folder) => movedBy([folder], from) === to);
		if (!move.file) this.foldersTold.push(move);
		// (An agent's machine finds by itself what was moved while nothing looked.)
		if (this.started && !this.api.forAgent && !wentAlong) {
			this.namesTaken(move);
			move.key = `${MOVE_COMING}${String(this.movesTold++).padStart(9, '0')}-${this.clock().now()}`;
		}
		const kept = move.key
			? this.ports.store.set(move.key, { from: move.from, to: move.to, file: move.file, read: move.read }).catch((e: unknown) => {
					// REPORT: it's of use only should Obsidian end before the move has its turn.
					this.events.emit('error', { message: `Couldn't write down a move: ${e instanceof Error ? e.message : String(e)}`, path: move.to });
				})
			: null;
		if (!wentAlong) this.moving.push(move);
		let recorded!: () => void;
		this.lastMove = new Promise((resolve) => (recorded = resolve));
		this.enqueue(async () => {
			// Not pending at `from` from here on: the move's own look at `from` (a note renamed to `.txt`) is a delete.
			// → NOTE: kept until the end, that delete would only wait for the next pass's scan; no test tells the two apart.
			count(this.movesFrom, from, -1);
			count(this.movesAhead, to, -1);
			move.begun = true;
			let late: boolean | void;
			try {
				// (Its turn came before the start got that far: nothing was read since either.)
				move.read ??= (await this.ports.store.get<number>('position')) ?? 0;
				late = await task(move);
			} finally {
				count(this.movesTo, to, -1);
				if (!wentAlong) this.moving.splice(this.moving.indexOf(move), 1);
				if (!move.file) this.foldersTold.splice(this.foldersTold.indexOf(move), 1);
				this.movesWent();
				recorded();
				// (Written down for the server by now, or done.)
				if (kept) await kept.then(() => this.ports.store.delete(move.key!));
			}
			if (late) await this.pullNow();
		});
	}

	/** Moves told of since the start, for their order in the store (`MOVE_COMING`). */
	private movesTold = 0;
	/** The folders whose moves were told of, until each is done. */
	private readonly foldersTold: OwedRename[] = [];

	/** Settles once the last move queued so far has run (see `movesRecorded`). */
	private lastMove: Promise<void> = Promise.resolve();

	/**
	 * Waits until every move of a file or folder queued so far (renamed in the vault, told to sync) has run. A
	 * placeholder's record (`placeholderOf`, `placeholders`, `fileIdOf`) is then at its moved path, offline too, unless
	 * it was renamed to another kind of file (a note to `.txt`): that one is downloaded first, which needs the server. A
	 * whole file's record moves only once the server has the rename: offline it stays at the old path, and
	 * `fileIdOf(newPath)` is null until a later pass sends it. Moves queued after the call
	 * aren't waited for. Waits behind whatever the queue holds before the last move, not after it: uploads or
	 * downloads queued later don't hold it up. A move that failed counts as run (its file is looked at again).
	 * → GOTCHA: a rename sync hasn't been told of yet (its vault event not delivered to sync) isn't queued, so this
	 *   resolves without it.
	 */
	movesRecorded(): Promise<void> {
		return this.lastMove;
	}

	private drainAgain(): void {
		const paths = [...this.again];
		this.again.clear();
		// (A plugin's file whose look fails is noted as failed: the others of its plugin go on waiting for it.)
		const isCode = (p: string) => pluginCodeDir(p, this.ctx.configDir) !== null;
		for (const p of paths) this.enqueue(async () => void (await (isCode(p) ? this.look(p) : this.syncPath(p))));
	}

	/**
	 * Plugin files were staged by a look of their own, outside a pass and a read of the log, which put them in place: they were missing here, say.
	 * → KEY: a read of the log does it, not a call to put them in place. The vault may have a newer version by now, whose other files only the log names:
	 *   put in by themselves, these would lie among files of another version.
	 */
	private placeLate(): void {
		if (this.ctx.staging!.takeNew() && this.started && !this.signedOut) this.pull();
	}

	/** Queues a full pass, unless one is already waiting to start (a long first upload isn't followed by a pile). */
	private queuePass(): void {
		if (this.passQueued) return;
		this.passQueued = true;
		this.enqueue(() => {
			this.passQueued = false;
			return this.fullPass();
		}, true);
	}

	private busy(): boolean {
		return this.queued > 0 || this.burst.size > 0 || !!this.goneTimer || this.waitsForWave() || !!this.pulling || this.notes.pending();
	}

	private async fullPass(): Promise<void> {
		this.lastPass = { n: this.lastPass.n + 1, whole: false, stopped: null };
		this.passing = true;
		try {
			await this.wholePass();
			this.progressOf.lookFailed = null;
			const { notTried, pullFailed } = this.progressOf;
			const looked = this.started && !this.signedOut && this.scanFinished && notTried === 0;
			this.lastPass.whole = looked && pullFailed === null;
			this.lastPass.butForRead = looked && pullFailed !== null;
			if (this.lastPass.whole) this.notes.caughtUp();
		} catch (e) {
			// PROPAGATE: reported by the queue as ever; only what stopped the pass is kept, for `flush` and the status.
			this.cutBy(e);
			if (!(e instanceof SyncError)) this.progressOf.lookFailed = e instanceof Error ? e.message : String(e);
			throw e;
		} finally {
			this.passing = false;
		}
	}

	/** An error ended the pass, or something `flush` waited for: the network's, the server's limits', or anything else (`local`). */
	private cutBy(e: unknown): void {
		if (e instanceof SyncError) this.stoppedBy(e.code);
		if (this.lastPass.stopped === null || !(e instanceof SyncError)) Object.assign(this.lastPass, { stopped: 'local', error: e });
	}

	/** What kept something from the server just now, as `FlushReport` tells it. */
	private stoppedBy(code: string): void {
		if (code === 'rate-limited') this.lastPass.stopped = 'limited';
		else if (code === 'network' || code === 'server-error') this.lastPass.stopped ??= 'offline';
	}

	private async wholePass(): Promise<void> {
		this.scanFinished = false;
		if (!(await this.loaded()) || this.signedOut) return;
		await this.ownFolder();
		await this.countFirst(true);
		await this.noticeEmptied();
		this.ctx.conflicts = 0;
		// Made exact while this device was off, a folder's files are never merged: known before anything of them is read. (Out of
		// reach, so is the log.)
		if (!this.foldersKnown) await this.readFolders();
		this.ctx.ownCodeThere = null;
		await this.pullNow(true);
		await this.catchUpDeviceModes();
		await this.markAgain(() => this.markedAgain.look());
		await this.retryFailedRemote();
		await this.resumeWaiting();
		await this.fetchLeftStaged();
		await this.placeStagedPlugins();
		await this.resendPlaceholderMoves();
		await this.sendOwed();
		await this.scan();
		// What was told of while the pass went over files that it had nothing to send of (`lookAll`). Once, and before what is queued behind the pass: a move or
		// a new file mustn't go up with that unread. (Should this read fail, or the pass end before it: `queueTask`.)
		if (this.pullWanted) this.newsPutOff = true;
		await this.pullBetween();
		// A clash the scan found over a plugin's code goes in now, not at the next pass.
		await this.placeStagedPlugins();
		await this.takeUnignored();
		// The vault has them under their new names now: the old ones go.
		if (this.goesAfter.some((path) => this.tree.get(path))) this.queuePass();
		this.notes.retryParked();
		await this.notes.flush();
		// The first pass of a device that joined that read the whole log and looked at every file: from now on its
		// settings sync like any other files (a plugin installed here later goes to everyone). A file that failed
		// elsewhere doesn't keep it on: that would move settings made later out of the way.
		// Settings files still waiting (the vault's version not fetched yet) keep it on, so they're still replaced
		// rather than made into conflict copies; only files that were here at the switch are ever moved aside.
		const configWaiting = [...this.progressOf.failed.keys()].some((p) => this.ctx.adoptPaths.has(p));
		const throughAll = this.progressOf.pullFailed === null && this.progressOf.notTried === 0 && !this.progressOf.paused && !configWaiting;
		if (this.started && this.scanFinished && throughAll && !this.retryRemote.size) await forgetSettled(this.ctx);
		if (this.ctx.adoptConfig && this.started && this.scanFinished && throughAll) {
			this.ctx.adoptConfig = false;
			await this.ports.store.set('config-settled', true);
			if (this.ctx.configAdopted.length) this.events.emit('config-adopted', { files: [...new Set(this.ctx.configAdopted.splice(0))], backup: CONFIG_BACKUP });
		}
	}

	/** Has files marked Private again (`MarkedAgain`). An agent's machine marks nothing. */
	private async markAgain(look: () => Promise<void>): Promise<void> {
		if (this.api.forAgent) return;
		try {
			await look();
		} catch (e) {
			// RECOVER: they are looked at with the next pass, and nobody else gets them until then. Said, unless the server is only out of reach.
			if (!transient(e)) this.events.emit('error', { message: `Couldn't look whether a new file was Private before: ${e instanceof Error ? e.message : String(e)}` });
		}
	}

	/**
	 * Pulls the log from this device's position. Concurrent calls fold into one. A scan already running reads it
	 * between two of its files (`pullBetween`), so the read waits for one file, not the whole pass; the queued read
	 * then finds nothing wanted and costs nothing.
	 */
	private pull(): void {
		this.pullWanted = true;
		if (this.pulling) {
			this.pullAgain = true;
			return;
		}
		this.pulling = (async () => {
			do {
				this.pullAgain = false;
				await new Promise<void>((resolve) => this.enqueueRead(() => (this.pullWanted ? this.pullNow() : Promise.resolve()).finally(resolve)));
			} while (this.pullAgain);
		})().finally(() => (this.pulling = null));
	}

	/**
	 * Inside a long piece of queued work (a scan), between two files: the read of the log a push asked for, if any,
	 * runs now. It runs alone (the caller's pool is empty), as it would have between two queued tasks.
	 * → NOTE: what the scan listed before this read may be out of date after it; each file is looked at afresh
	 *   (`syncPath` stats and reads it again), which it must already survive, as an edit can land at any moment.
	 */
	private async pullBetween(): Promise<void> {
		try {
			if (this.pullWanted && this.started) await this.pullNow();
		} catch (e) {
			// RECOVER: the read queued by `pull` tries again after the scan; this one only went first.
			if (!transient(e)) this.events.emit('error', { message: e instanceof Error ? e.message : String(e) });
			this.pullWanted = true;
		}
		// (Put off before, it was due by now at the latest.)
		this.newsUnread = this.newsPutOff;
	}

	/**
	 * Reads the server's log from this device's position. A network failure or the server's limits stop the read
	 * (it's tried again from the same place); a single file that fails otherwise is set aside and retried each
	 * pass, so it can't hold up everything after it.
	 * @param noticed - what was taken away here was looked for just now (`noticeEmptied`)
	 */
	private async pullNow(noticed = false): Promise<void> {
		// A read the server stopped (its limits, the network) goes on, next time, with the whole list's count it had.
		const count = this.wholeCount ?? new PullCount();
		// The limits as they are now, for this read's files and, in a pass, the scan after it.
		await this.readMobileLimits();
		// → KEY: a read begins by sending the moves that wait (`resendFolderMoves`), and is none without them. So they go now, whatever wasn't read before.
		this.newsUnread = false;
		try {
			await this.counting(count, () => this.readLog(count, noticed));
			// (Stopped, it broke off.)
			if (this.started) this.newsPutOff = false;
			this.readFailed = null;
		} catch (e) {
			// PROPAGATE: kept for whoever asks why nothing is sent.
			this.readFailed = e;
			throw e;
		} finally {
			// (Else whatever is queued next tries it once more before its own turn, see `queueTask`: `readLog` took it for read when it began.)
			this.newsUnread = this.newsPutOff;
			this.pullWanted ||= this.newsPutOff;
		}
		if (!this.started) return;
		// (A pass begins with a read, and goes over everything after it.)
		if (noticed) this.refusedUnread = false;
		else if (this.refusedUnread) this.passForRefused();
		const pass = this.lastPass;
		if (!pass.butForRead || this.signedOut || this.progressOf.pullFailed !== null) return;
		pass.butForRead = false;
		pass.whole = true;
		this.notes.caughtUp();
	}

	/** What was refused while the news couldn't be read has its look now that it's read, not only at the next pass that comes by itself. */
	private passForRefused(): void {
		if (this.refusedTimer) return;
		const now = this.clock().now();
		const wait = this.refusedPassAt + REFUSED_PASS_MS - now;
		if (wait <= 0) {
			this.refusedPassAt = now;
			return this.queuePass();
		}
		this.refusedTimer = this.clock().after(wait, () => {
			this.refusedTimer = null;
			if (this.started && this.refusedUnread) this.passForRefused();
		});
	}

	/** What a file is refused with while the news is unread. For all else it's as without a connection: the next look, or the next start, finds it again. */
	private unreadError(): SyncError {
		const { readFailed: why } = this;
		const error = new SyncError('network');
		error.message = `What is new in the vault couldn't be read, so this waits.${why === null ? '' : ` ${why instanceof Error ? why.message : String(why)}`}`;
		return error;
	}

	/** Reads the person's mobile-data limits again (`Ports.mobileData`). Never throws. */
	private async readMobileLimits(): Promise<void> {
		try {
			await this.mobile.refresh();
		} catch (e) {
			// REPORT: the limits read before stay in force (the defaults, until a read works), so nothing goes that
			// the person's last known limits refuse.
			this.events.emit('error', { message: `Couldn't read the mobile-data limits: ${e instanceof Error ? e.message : String(e)}` });
		}
	}

	/**
	 * The count of a first sync's read made from the server's whole list, kept until the read reaches the end of the
	 * log, so a read retried within this session (after a failure) neither loses its total nor asks for the list
	 * again: the list is the heaviest request there is. A new session (a restart) asks for it once more.
	 */
	private wholeCount: PullCount | null = null;
	/** Whether this session asked for the whole list already (once per session, whatever the answer). */
	private wholeListAsked = false;

	/**
	 * Whether a read from `from` is a first sync's, worth the server's whole list to count: from the log's start
	 * before any read reached its end (a first device reading back its own uploads has nothing to fetch), or one
	 * a restart cut short.
	 */
	private async firstSyncRead(from: number): Promise<boolean> {
		if (from === 0) return !(await this.ports.store.get<boolean>(READ_THROUGH));
		return !!(await this.ports.store.get<boolean>(READING_ALL));
	}

	/** Whether `settleOwnCode` is done on this start, and since the person last had a build put here. */
	private ownCodeSettled = false;
	private settlingOwnCode: Promise<void> | null = null;

	/**
	 * Decides whose the build of Oxidian is that is here (`OwnUpdates.settle`): before the log is read, and before anything it says
	 * of Oxidian's own code is acted on, or a change of that is sent.
	 * @throws when the server gives no answer: it's still to be decided then, and what waited for it is tried again
	 */
	private async settleOwnCode(): Promise<void> {
		if (this.ownCodeSettled) return;
		this.settlingOwnCode ??= this.decideOwnCode().finally(() => (this.settlingOwnCode = null));
		await this.settlingOwnCode;
	}

	private async decideOwnCode(): Promise<void> {
		try {
			await this.ctx.ownUpdates!.settle(() => this.lookAgainAtOwnCode(ownCodeDir(this.ctx)));
		} catch (e) {
			// PROPAGATE: the server gives no answer, so its log can't be read now either.
			if (transient(e)) throw e;
			// REPORT: a file of Oxidian's that can't be read holds up nothing else. The next start decides; until then the
			// vault's build wins, as over any change nobody marked.
			this.events.emit('error', { message: `Couldn't tell where this device's Oxidian came from: ${e instanceof Error ? e.message : String(e)}` });
		}
		this.ownCodeSettled = true;
	}

	/**
	 * Whether the server's `oneAudience` counts: once what the log said with it is done here. Until then a folder that was taken from
	 * the workspace may still have its files here, and those the word isn't true of.
	 */
	private audienceKnown = false;

	/** `pullNow`'s read, counting what it brings down into `count`. */
	private async readLog(count: PullCount, noticed: boolean): Promise<void> {
		// This read takes in everything logged so far, whatever asked for it.
		this.pullWanted = false;
		this.codeOpen = this.codeLeft;
		this.codeLeft = false;
		try {
			await this.settleOwnCode();
			await this.resendFolderMoves();
			for (let first = true, asked = 0; ; first = false) {
				if (!this.started) return;
				const from = this.position;
				this.trace('pull', { from });
				const fromEnd = from === 0 && asked < END_ASKED_MAX && (await this.hasNothing());
				const page = await this.api.changes(from, fromEnd);
				// (The server looks through its log first, a part of it with each question: asked again until it's done, and nothing is kept of that.)
				if (fromEnd && page.more && page.next === 0) {
					asked++;
					continue;
				}
				this.countRenames(page.entries);
				// More than a page to read on a first sync (or one a restart cut short): the whole list says how much.
				// (Not on an agent's machine: it keeps next to nothing of it, and shows no count.)
				if (first && page.more && !this.api.forAgent && !this.wholeListAsked && (await this.firstSyncRead(from))) {
					this.wholeListAsked = true;
					if (from === 0) await this.ports.store.set(READING_ALL, true);
					if (await this.expectWholeList(count)) this.wholeCount = count;
				}
				count.more = page.more && count !== this.wholeCount;
				for (const entry of page.entries) {
					if (entry.action === 'hidden') continue;
					const bytes = this.arriving(entry.file);
					if (bytes !== null) count.expect(entry.file.fileId, bytes);
				}
				this.headsAhead.clear();
				await this.fetchHeadsAhead(page.entries.flatMap((e) => (e.action === 'hidden' ? [] : [e.file])));
				if (page.entries.length || page.rescope) this.pollSooner();
				// (Read again: what it said of them was from before they moved.)
				if (await this.movesFirst(page.entries)) continue;
				if (!noticed || this.toldGone.size) await this.noticeBefore(page.entries.flatMap((e) => (e.action === 'hidden' || e.file.deleted ? [] : [e.file])));
				// (Stopped within it: the place kept is where the next start goes on.)
				if (!(await this.applyPage(page.entries, count))) return;
				if (page.rescope) await this.ports.store.set(RESCOPE, true);
				await this.saveIgnoredChanges();
				// (What it may see may have changed since it signed in, which the lines left out would have said. Asked once the place is known: what comes
				// after that is read. And before it's kept: cut off in between, it begins anew. A server that doesn't know the question gave the first page.)
				if (fromEnd && page.end && !page.entries.length && !page.more) await this.ports.rescoped?.();
				await this.readTo(page.next);
				if (!page.more) break;
			}
			if (this.api.forAgent && (await this.ports.store.get<boolean>(RESCOPE))) {
				await this.rescope(count);
				await this.ports.store.delete(RESCOPE);
			}
			this.audienceKnown = this.api.oneAudience;
			this.wholeCount = null;
			// The network is back after reads that failed, and the socket still down: tried now, not at the end of its
			// backoff. Once per return, and the backoff isn't started over: a socket blocked where HTTP gets through (a
			// proxy) still backs off rather than asking for a ticket at every read.
			if (!this.logReachable && !this.conn.connected) this.conn.nudge(false);
			this.logReachable = true;
			// Placeholders whose notes' properties changed are rewritten now (one request for up to 200), and those moved
			// into a part this device keeps whole come down now, not at the next pass.
			if ((await this.listed(STALE_HEADS)).length) await this.refreshHeads();
			if ((await this.listed(TO_DOWNLOAD)).length) await this.downloadPending();
			if (await this.ports.store.get<boolean>(READING_ALL)) await this.ports.store.delete(READING_ALL);
			if (!(await this.ports.store.get<boolean>(READ_THROUGH))) await this.ports.store.set(READ_THROUGH, true);
			this.progressOf.first = false;
			this.progressOf.pullFailed = null;
			this.progressOf.pullCode = null;
			await this.placeStagedPlugins();
		} catch (e) {
			this.progressOf.pullFailed = e instanceof Error ? e.message : String(e);
			this.progressOf.pullCode = e instanceof SyncError ? e.code : null;
			if (transient(e)) this.logReachable = false;
			throw e;
		}
	}

	/**
	 * @description Whether this is an agent's machine that just joined and has nothing: no place in the log, no record of a file, nothing kept, and an
	 *   empty folder. The whole log would tell it nothing then: what it keeps later comes by a list of the server's, taken after its place in the log.
	 * → KEY: in any doubt it has something, and reads the log from the start.
	 */
	private async hasNothing(): Promise<boolean> {
		const { store, joinedEmpty, formerDevice } = this.ports;
		// (Those that were deleted here, and that the server still has, are among them.)
		if (!joinedEmpty || formerDevice || this.tree.all().length) return false;
		// (Only an agent's machine can keep nothing at all. A folder that was empty by the list it was kept by may have got a file since.)
		if (modeFor('', this.modes) !== 'skip' || this.modes.some(({ mode }) => mode !== 'skip')) return false;
		return (await store.get('position')) === undefined && joinedEmpty();
	}

	/** The log is read up to and including the entry `seq`, also after a restart: what came before it isn't read again. */
	private async readTo(seq: number): Promise<void> {
		// (Stopped, this engine may be ending beside a new one that got further: a reload waits for nobody.)
		if (!this.started && ((await this.ports.store.get<number>('position')) ?? 0) > seq) return;
		this.position = seq;
		this.progressOf.position = seq;
		await this.ports.store.set('position', seq);
	}

	/**
	 * @description What this agent's machine may see changed other than by a file moving (its workspace's folders, a file made
	 *   Private): what it has is compared with the server's list. A file no longer listed goes, its unsent edits kept
	 *   aside, as when access to one is lost (`lostAccess`); one that's new there and kept here comes down.
	 * → KEY: a file is gone by the whole list alone: one that isn't where it was may have been moved elsewhere. So it's asked for what is kept here and for
	 *   the files that are here beside that. Where all of them are in that list, it says all there is to know; else nothing goes by it.
	 * @throws a transient failure: it's owed still (`RESCOPE`), and the next read of the log does it
	 */
	private async rescope(count: PullCount): Promise<void> {
		await this.ports.rescoped?.();
		const kept = modeFor('', this.modes) === 'skip' ? this.modes.filter(({ mode }) => mode !== 'skip').map(({ path }) => path) : [''];
		const beside = this.tree.all().flatMap((r) => (kept.some((path) => within(r.path, path)) ? [] : [r.path]));
		let list = await this.api.snapshot([...kept, ...beside]);
		if (list.below) {
			const isThere = new Set(list.files.map((f) => f.fileId));
			if (this.tree.all().some((r) => !isThere.has(r.fileId))) list = await this.api.snapshot();
		}
		const { files } = list;
		// What was refused may be allowed now, in the pass this is part of or in one of its own.
		if ((this.ctx.refused.size || !this.owed.empty) && !this.passing) this.queuePass();
		this.ctx.refused.clear();
		const listed = new Set(files.map((f) => f.fileId));
		const gone = this.tree.all().filter((r) => !listed.has(r.fileId));
		await this.applyEntries(gone.map((r) => ({ seq: 0, action: 'hidden', fileId: r.fileId, path: r.path }) as LogEntry), count);
		for (const file of files) if (this.tree.byFile(file.fileId)) await this.learnLevel(file.fileId, file.level);
		const fresh = files.filter((f) => !this.tree.byFile(f.fileId) && modeFor(f.path, this.modes) !== 'skip' && (this.leftAlone(f.path) || syncs(classify(this.ctx, f.path))));
		this.headsAhead.clear();
		await this.fetchHeadsAhead(fresh);
		await this.applyEntries(fresh.map((file) => ({ seq: 0, action: file.kind === 'note' ? 'note' : 'put', file }) as LogEntry), count);
	}

	/**
	 * Remembers a server change to a file that is left alone for now, for when it no longer is: on an agent's machine (`leftAlone`), or as it's at the
	 * place of one that an earlier version left behind (`leftovers`).
	 */
	private leaveIgnored(file: FileMeta): void {
		if (!this.leftovers.has(file.path) && !(this.ports.ignored && this.leftAlone(file.path))) return;
		const here = this.tree.byFile(file.fileId);
		if (!here && (file.deleted || modeFor(file.path, this.modes) === 'skip')) return;
		if (this.ignoredChanges.get(file.fileId) === file.path) return;
		this.ignoredChanges.set(file.fileId, file.path);
		this.ignoredChanged = true;
	}

	/** Before the position moves past them, and kept: nothing tells of it again (`movedThere`). */
	private async isMovedOut(fileId: string, is: boolean): Promise<void> {
		if (is === this.movedOut.has(fileId)) return;
		if (is) this.movedOut.add(fileId);
		else this.movedOut.delete(fileId);
		await this.ports.store.set(MOVED_OUT, [...this.movedOut].filter((id) => this.tree.byFile(id)));
	}

	/** Before the position moves past them: a restart still knows which files it left alone. */
	private async saveIgnoredChanges(): Promise<void> {
		if (!this.ignoredChanged) return;
		this.ignoredChanged = false;
		await this.ports.store.set(IGNORED_CHANGES, [...this.ignoredChanges]);
	}

	/**
	 * @description After a scan: a synced file that went missing while this agent's machine left it alone was never deleted from the
	 *   vault (`rm -rf dist` cleans a build, a repository's files come and go with its branches). Once nothing leaves it alone any
	 *   more, its record is forgotten, and it's listed to come down again (`takeUnignored`).
	 * → NOTE: only machines with `Ports.ignored`. On a person's device a folder deleted with its repository is deleted, as ever.
	 */
	private async forgetLeftAlone(onDisk: ReadonlySet<string>): Promise<void> {
		if (!this.ports.ignored) return;
		const alone = new Set<string>();
		const missing: TreeRecord[] = [];
		for (const rec of this.tree.all()) {
			if (this.leftAlone(rec.path)) alone.add(rec.fileId);
			else if (!onDisk.has(rec.path) && (this.leftAloneIds.has(rec.fileId) || this.ignoredChanges.has(rec.fileId))) {
				// An edit of it that hasn't gone up is in its document alone: that goes first, and it's forgotten at a later scan.
				if (rec.kind === 'note' && this.notes.unsent(rec.fileId)) alone.add(rec.fileId);
				else missing.push(rec);
			}
		}
		// Listed before the records go: a crash in between forgets none of them.
		for (const { fileId, path } of missing) this.ignoredChanges.set(fileId, path);
		this.ignoredChanged ||= missing.length > 0;
		await this.saveIgnoredChanges();
		for (const rec of missing) await this.forget(rec);
		const same = alone.size === this.leftAloneIds.size && [...alone].every((id) => this.leftAloneIds.has(id));
		this.leftAloneIds = alone;
		if (!same) await this.ports.store.set(LEFT_ALONE, [...alone]);
	}

	/**
	 * Brings the server's changes to files that aren't left alone any more, as the server has each file now. After the scan,
	 * which has just looked at what is ignored now and settled the ones that are missing here (`forgetLeftAlone`).
	 */
	private async takeUnignored(): Promise<void> {
		for (const [fileId, path] of [...this.ignoredChanges]) {
			if (!this.started) break;
			if (this.leftovers.has(path) || this.leftAlone(path) || this.leftAloneIds.has(fileId)) continue;
			try {
				// (Null: gone from the vault, or from what this workspace may see. The log told of that.)
				const file = await this.fileById(fileId);
				if (file) await this.applyEntry({ seq: 0, action: file.kind === 'note' ? 'note' : 'put', file } as LogEntry, new PullCount());
			} catch (e) {
				if (!(e instanceof SyncError)) throw e;
				// RECOVER: it stays listed for the next pass, and so do the rest when the server is out of reach.
				this.stoppedBy(e.code);
				if (transient(e)) break;
				continue;
			}
			this.ignoredChanges.delete(fileId);
			this.ignoredChanged = true;
		}
		await this.saveIgnoredChanges();
	}

	/**
	 * Applies one page of the log, several files at once (`KeyedPool`). An entry that moves or removes a file here (a
	 * rename, a delete, lost access, or any entry whose file is now at another path than this device has it) is a
	 * barrier: everything before it finishes, it runs alone, then the rest go on. So no file is written at a path
	 * another entry is still moving it from or to, and a folder's files never race its moves.
	 * → KEY: the place in the log moves on within the page too (`placeKept`).
	 * @returns whether all of it was: false when the engine stopped meanwhile
	 * @throws the first failure worth retrying the whole read for (`transient`): the rest of the page isn't started,
	 *   what was started finishes, and the log is read again from there
	 */
	private async applyPage(entries: LogEntry[], count: PullCount): Promise<boolean> {
		const staged: Staged[] = [];
		try {
			// Inside the try: a failure part-way through staging puts back what it had moved aside.
			await this.stageCrossingMoves(entries, staged);
			return await this.applyEntries(entries, count, this.placeKept());
		} finally {
			await this.unstage(staged);
		}
	}

	/**
	 * @description Moves out of the way, to a free name beside them, the files of a page that another of the page's
	 *   moves needs the path of, while their own entry moves them elsewhere: a swap (a↔b through a temporary name),
	 *   or a chain (x→y, then z→x). Each entry carries its file as it is when the page is read, so applied one by
	 *   one the first would find its new path still held by the other and make a conflict copy. Staged first, every
	 *   move of the page finds its path free, in whatever order the page runs them.
	 * @param staged - each file staged, with where it was, added as it's moved (for `unstage`)
	 */
	private async stageCrossingMoves(entries: LogEntry[], staged: Staged[]): Promise<void> {
		// Where the page leaves each file: its last entry's path (null: deleted or hidden there).
		const target = new Map<string, string | null>();
		for (const entry of entries) {
			if (entry.action === 'hidden') target.set(entry.fileId, null);
			else target.set(entry.file.fileId, entry.file.deleted ? null : entry.file.path);
		}
		// Files this page moves from where this device has them, as `apply` would (not a move of this device's own
		// still to go up, which wins).
		const movers = new Map<string, TreeRecord>();
		for (const [fileId, to] of target) {
			const rec = this.tree.byFile(fileId);
			if (!rec || to === null || rec.path === to || rec.path.toLowerCase() === to.toLowerCase()) continue;
			// Never moved: see `apply`.
			if (runsOxidian(this.ctx, rec.path) || (await this.staysWithGit(rec.path))) continue;
			if (this.owed.has(fileId) || (await this.moveWaiting(fileId))) continue;
			movers.set(fileId, rec);
		}
		for (const [fileId, rec] of movers) {
			// Staged only when another mover needs its path.
			const needed = [...movers.keys()].some((other) => other !== fileId && target.get(other)?.toLowerCase() === rec.path.toLowerCase());
			// (One that can't be looked at isn't in the way: its own entry says so, and the rest of the page comes.)
			if (!needed || (await this.mayBeGone(rec.path))) continue;
			const at = await freePath(this.ctx, stagingName(rec.path, fileId));
			await this.ports.fs.rename(rec.path, at);
			await this.tree.set({ ...rec, path: at });
			staged.push({ fileId, from: rec.path, at });
		}
	}

	/**
	 * Puts back a staged file its entry didn't move after all (`stageCrossingMoves`): at its old path when that's
	 * still free, else beside it, looked at again.
	 */
	private async unstage(staged: Staged[]): Promise<void> {
		for (const { fileId, from, at } of staged) {
			const rec = this.tree.byFile(fileId);
			if (rec?.path !== at || !(await this.ports.fs.stat(at))) continue;
			const back = (await this.ports.fs.stat(from)) || this.tree.get(from) ? await freePath(this.ctx, from) : from;
			await this.ports.fs.rename(at, back);
			await this.tree.set({ ...rec, path: back });
			if (back !== from) this.ctx.again(back);
		}
	}

	/**
	 * The page's entries, several at once (see `applyPage`). Plugins' code goes in place as soon as the page's last
	 * code file is here, before the rest of the page.
	 * → NOTE: it used to wait for the end of the whole log, up to 500 files a page and any number of pages: minutes on a
	 *   phone that hadn't synced for a while, which is often longer than Obsidian stays open there. A device's plugin
	 *   update is one commit, so its files follow each other in the log (over a page's end at worst: `codeOpen`).
	 * @param through - told, as they are done, up to which entry all of them are; `last`: nothing more is done after it
	 * @returns whether all of them were given their turn: false when the engine stopped meanwhile, which only happens with `through`
	 */
	private async applyEntries(entries: LogEntry[], count: PullCount, through?: (entry: LogEntry, last?: true) => Promise<void>): Promise<boolean> {
		const pool = new KeyedPool(this.pool.size, this.pool.budget);
		let stopped: unknown = null;
		this.missingNow = null;
		const isCode = (entry: LogEntry) => pluginCodeDir(entry.action === 'hidden' ? entry.path : entry.file.path, this.ctx.configDir) !== null;
		const lastCode = entries.map(isCode).lastIndexOf(true);
		let toPlace = this.codeOpen || lastCode >= 0;
		const done = new Set<number>();
		let reached = 0;
		const isDone = async (i: number) => {
			done.add(i);
			const from = reached;
			while (done.delete(reached)) reached++;
			if (through && reached > from) await through(entries[reached - 1]);
		};
		let whole = true;
		// → GOTCHA: a page is applied whole even if the engine stops meanwhile, unless `through` keeps the place within it: the
		//   position moves past all of it once it's done, so an entry skipped here would never be read again.
		for (const [i, entry] of entries.entries()) {
			if (this.codeAsked) {
				await pool.idle();
				await this.takeCodeTurns();
			}
			// (Not to be waited for: a new Oxidian starts right after, on the same files.)
			if (through && !this.started) {
				whole = false;
				break;
			}
			if (toPlace && i > lastCode) {
				await pool.idle();
				// Before it: a file of theirs that failed for want of the network is read again, with this page.
				if (stopped !== null) break;
				toPlace = false;
				await this.placeStagedPlugins();
			}
			if (stopped !== null) break;
			const fileId = entry.action === 'hidden' ? entry.fileId : entry.file.fileId;
			const path = entry.action === 'hidden' ? entry.path : entry.file.path;
			const here = this.tree.byFile(fileId)?.path;
			const keys = [path, `id:${fileId}`, ...(here && here !== path ? [here] : [])];
			const run = async (alone = false) => {
				try {
					await this.applyEntry(entry, count, alone);
					await isDone(i);
				} catch (e) {
					stopped ??= e;
				}
			};
			// (Alone too when it's missing on an agent's machine: `findMoved` moves its record.)
			if (this.movesHere(entry, here) || (this.api.forAgent && here !== undefined && (await this.isGone(here)))) {
				await pool.idle();
				if (stopped !== null) break;
				await run(true);
				continue;
			}
			await pool.vacancy();
			const bytes = entry.action === 'hidden' ? 0 : Math.min(entry.file.size, this.pool.chunk);
			void pool.run(keys, bytes, run);
		}
		await pool.idle();
		this.codeOpen = toPlace;
		if (through && reached && (!whole || stopped !== null)) await through(entries[reached - 1], true);
		if (stopped !== null) throw stopped;
		return whole;
	}

	/**
	 * Keeps the place in the log while a page is applied, at most once in `PLACE_EVERY_MS`: up to where everything is done.
	 * → WHY: a page can hold 500 files, a request or more for each: minutes on a phone. Obsidian isn't always open for as long
	 *   there, and what was kept only at the end of a page began it anew at every start: a first sync that never got past its
	 *   first page, and as nothing is sent before the log is read, nothing of that phone's went anywhere (2026-12-26).
	 * → NOTE: not on an agent's machine, where a page also says what no single entry does (`rescope`).
	 */
	private placeKept(): ((entry: LogEntry, last?: true) => Promise<void>) | undefined {
		if (this.api.forAgent) return undefined;
		let at = this.clock().now();
		return async ({ seq }, last) => {
			const now = this.clock().now();
			if (now - at < PLACE_EVERY_MS && !last) return;
			at = now;
			// RECOVER: kept at the end of the page as well. A store that takes nothing says so there.
			await this.readTo(seq).catch(() => {});
		};
	}

	/** Whether applying `entry` moves or removes a file on this device (`here`: where it is now), not just writes it. */
	private movesHere(entry: LogEntry, here: string | undefined): boolean {
		if (entry.action !== 'put' && entry.action !== 'note') return true;
		return entry.file.deleted || (here !== undefined && here !== entry.file.path);
	}

	/**
	 * Applies one entry of the log; a failure other than a transient one is set aside for the next pass.
	 * @param alone - no other entry is being applied: its file may be looked for where it was moved to (`findMoved`)
	 * @throws a transient failure (`transient`), for the read to stop on
	 */
	private async applyEntry(entry: LogEntry, count: PullCount, alone = false): Promise<void> {
		// (An agent's machine isn't told where a file it may no longer see was: it knows where it has it.)
		const path = entry.action === 'hidden' ? entry.path || (this.tree.byFile(entry.fileId)?.path ?? '') : entry.file.path;
		// (The person may have had a build put here since this read began.)
		if (isOwnCode(this.ctx, path)) await this.settleOwnCode();
		// → KEY: written to its old place, it would be back there, and what was moved a file of its own.
		// (Of this device's own move there's nothing to write: the file has that place here already. Set aside, it would count as changed elsewhere, and come back.)
		if (this.isAway(entry.action === 'hidden' ? entry.fileId : entry.file.fileId) && !this.isMovedHere(entry)) {
			if (entry.action !== 'hidden') count.applied(entry.file.fileId);
			return this.triedLater(entry, path);
		}
		this.progressOf.current = path;
		// A note this device has comes down only if the log's change isn't already here (its own upload
		// is logged too, with nothing to tell it apart): it's counted once its sync says it changed it.
		if (entry.action !== 'hidden') this.progressOf.notesChanged.delete(entry.file.fileId);
		try {
			const rec = this.gone && entry.action !== 'hidden' && this.tree.byFile(entry.file.fileId);
			if (rec) await this.gone!.look(rec);
			if (rec && entry.file.deleted) await this.gone!.taken(rec, false);
			if (alone) await this.findMoved(entry.action === 'hidden' ? entry.fileId : entry.file.fileId, entry.action === 'hidden' || entry.file.deleted);
			const fileId = entry.action === 'hidden' ? entry.fileId : entry.file.fileId;
			this.notThrough.delete(fileId);
			await this.apply(entry);
			this.trace('applied', { seq: entry.seq, action: entry.action, path });
			if (!this.notThrough.has(fileId) && this.retryRemote.delete(fileId)) {
				this.progressOf.failed.delete(path);
				await this.saveRetries();
			}
			// An earlier version of it, too large for mobile data, is awaited no more: a plugin would wait with it.
			if (this.wifiPaths.has(fileId)) {
				await this.waitForWifi({}, new Set([fileId]));
				this.mobile.passed(path);
			}
		} catch (e) {
			if (transient(e)) throw e;
			await this.notApplied(entry, path, e);
		} finally {
			if (this.progressOf.current === path) this.progressOf.current = null;
			if (entry.action !== 'hidden') {
				if (this.progressOf.notesChanged.delete(entry.file.fileId)) count.expect(entry.file.fileId, 0);
				count.applied(entry.file.fileId);
			}
		}
	}

	/**
	 * One file from the vault couldn't be written, or removed, here: it's said for that file, and tried again at each pass
	 * (`retryFailedRemote`), also after a restart. Nothing else waits for it.
	 */
	private async notApplied(entry: LogEntry, path: string, e: unknown): Promise<void> {
		// Over the mobile-data limits: not a failure. Saved before the position moves past it, so it waits across a
		// restart too, and goes when it may (`resumeWaiting`).
		if (e instanceof WaitingForWifi && entry.action !== 'hidden') return this.waitForWifi({ [entry.file.fileId]: { size: entry.file.size, path: entry.file.path } });
		// A removal that failed here (the file is locked by another program, say) waits on this device
		// like any other failure; the server already stopped sending it, so nothing else is held up.
		await this.triedLater(entry, path);
		const why = e instanceof Error ? e.message : String(e);
		if (e instanceof ConflictCapError) this.conflictCapped(e);
		this.progressOf.failed.set(path, entry.action === 'hidden' ? `Couldn't remove it from this device: ${why}` : why);
		this.events.emit('error', { message: why, path });
	}

	/** Whether an entry only tells of a move that is done here, of a file that isn't found under another one's name. */
	private isMovedHere(entry: LogEntry): boolean {
		if (entry.action !== 'rename' || this.isUnderOther(entry.file.fileId)) return false;
		return this.tree.byFile(entry.file.fileId)?.path === entry.file.path;
	}

	/** Each pass tries this entry again, also after a restart (`retryFailedRemote`). */
	private async triedLater(entry: LogEntry, path: string): Promise<void> {
		this.retryRemote.set(entry.action === 'hidden' ? entry.fileId : entry.file.fileId, entry.action === 'hidden' ? `hidden:${path}` : path);
		// Saved before the position moves past it, so a restart still retries it.
		await this.saveRetries();
	}

	/**
	 * Runs a download run with `count` as the one `progress.pull` shows, and the one before it shown again after
	 * (a run inside another hands back to the outer one).
	 */
	private async counting<T>(count: PullCount, run: () => Promise<T>): Promise<T> {
		const before = this.progressOf.pull;
		this.progressOf.pull = count;
		try {
			return await run();
		} finally {
			if (this.progressOf.pull === count) this.progressOf.pull = before;
		}
	}

	/**
	 * Counts, from the server's whole list of files, every one this read will write here. Notes this device has
	 * already are left to the pages (the list can't say whether one changed). Files waiting for a retry are too:
	 * the retry, not this read, brings them unless the log names them again. Returns false when the list
	 * couldn't be had: then the pages count as they're read, which is all a read could ever say without it.
	 */
	private async expectWholeList(count: PullCount): Promise<boolean> {
		let files: FileMeta[];
		try {
			files = (await this.api.snapshot()).files;
		} catch {
			// Recovered, not reported: only the count is lost (the pages count instead). The read itself goes on,
			// and a server out of reach fails it, and is reported, on the very next request.
			return false;
		}
		for (const file of files) {
			if (this.retryRemote.has(file.fileId)) continue;
			const bytes = this.arriving(file);
			if (bytes !== null) count.expect(file.fileId, bytes);
		}
		return true;
	}

	/**
	 * Whether applying the server's `file` writes it here: its bytes counted, or null when nothing comes down
	 * (deleted, not kept here, only followed by a placeholder, or the same content). A placeholder counts 0 bytes
	 * (its content isn't fetched), and so does a note: the server's list doesn't carry a note's size. A note this
	 * device has is never expected here: nothing in the list or the log says whether its change is already here
	 * (this device's own uploads are logged too), so `readLog` counts it only once it has really come down.
	 * Mirrors `apply`'s choices; a miss only skews the count, never what's synced.
	 */
	private arriving(file: FileMeta): number | null {
		if (file.deleted || !syncs(classify(this.ctx, file.path))) return null;
		const rec = this.tree.byFile(file.fileId);
		if (!rec) {
			const mode = modeFor(file.path, this.modes);
			if (mode === 'skip') return null;
			const placeholder = mode === 'demand' && !this.fetching.has(file.fileId) && (file.kind !== 'note' || this.headsServed());
			return placeholder || file.kind === 'note' ? 0 : file.size;
		}
		if (rec.placeholder) return null;
		if (file.kind === 'note') return null;
		return file.hash === rec.hash ? null : file.size;
	}

	/** Puts plugins' staged code files in place, each plugin's together, once none of its code still waits. */
	private async placeStagedPlugins(): Promise<void> {
		// Stopped, by the person uninstalling Oxidian, say: nothing is written back into its folder. What is staged stays
		// so for the next start.
		if (!this.started) return;
		try {
			// (Of files that are missing together, the first may be staged while the next one's look is still to come. So may one be that was
			// saved here just as its new version was to be fetched: it's looked at once more.)
			const toLookAt = [...this.lookedAtNow, ...this.again].filter((p) => !this.ctx.staging!.has(p));
			await this.ctx.staging!.flush((dir) => [...this.waitingPaths(), ...this.comingAnew(dir), ...toLookAt].filter((p) => pluginCodeDir(p, this.ctx.configDir) === dir));
		} catch (e) {
			this.events.emit('error', { message: e instanceof Error ? e.message : String(e) });
		}
	}

	/**
	 * Fetches the plugin files their plugins wait for (`PluginStaging.takeLeft`): the log has moved past them, so nothing
	 * else brings them. One that fails is tried again at the next pass.
	 */
	private async fetchLeftStaged(): Promise<void> {
		let listed: Map<string, FileMeta> | null = null;
		for (const { path, remote } of this.ctx.staging!.takeLeft()) {
			if (!this.started) return;
			// Still over the mobile-data limits, by the size it had: no request for it.
			const why = remote && (await this.mobile.waitsFor(remote.size));
			if (why) {
				this.mobile.hold(path, why);
				continue;
			}
			let file: FileMeta | null = null;
			try {
				const fileId = remote?.fileId ?? this.tree.get(path)?.fileId;
				if (fileId) file = await this.fileById(fileId);
				else {
					// Staged by an older Oxidian, which kept only the path, and no record here says whose it is (a plugin new to
					// this device, or a clash): the server's list does.
					listed ??= new Map((await this.api.snapshot()).files.map((f) => [f.path, f]));
					file = listed.get(path) ?? null;
				}
				if (file) await this.apply({ seq: 0, action: 'put', file } as LogEntry);
			} catch (e) {
				if (!(e instanceof WaitingForWifi) || !file) {
					const message = e instanceof Error ? e.message : String(e);
					this.progressOf.failed.set(path, message);
					this.events.emit('error', { message, path });
					continue;
				}
				await this.waitForWifi({ [file.fileId]: { size: file.size, path: file.path } });
			}
			await this.ctx.staging!.settled(path);
			this.clearFailure(path);
		}
	}

	/** The server's file with this id, or null when it is gone (or out of this person's reach). */
	private async fileById(fileId: string): Promise<FileMeta | null> {
		try {
			return await this.api.file(fileId);
		} catch (e) {
			if (e instanceof SyncError && e.code === 'not-found') return null;
			throw e;
		}
	}

	/** Each with whether a copy of it waits (`copiesLeft`), which is over with it. */
	private async saveRetries(): Promise<void> {
		for (const fileId of this.copiesLeft) if (!this.retryRemote.has(fileId)) this.copiesLeft.delete(fileId);
		// (First, as a note that waits without that counts as one with nothing new.)
		await this.ports.store.set('new-words', [...this.ctx.newWords].filter((fileId) => this.retryRemote.has(fileId)));
		await this.ports.store.set('retry-remote', [...this.retryRemote].map(([fileId, key]) => (this.copiesLeft.has(fileId) ? [fileId, key, true] : [fileId, key])));
	}

	private async retryFailedRemote(): Promise<void> {
		this.missingNow = null;
		await this.movesFirst([...this.retryRemote.keys()].map((fileId) => ({ seq: 0, action: 'hidden', fileId, path: '' }) as LogEntry));
		for (const [fileId, key] of [...this.retryRemote]) {
			if (!this.started) return;
			if (this.isAway(fileId)) continue;
			if (key.startsWith('hidden:')) {
				const path = key.slice('hidden:'.length);
				try {
					await this.findMoved(fileId, true);
					await this.lostAccess(fileId);
					this.retryRemote.delete(fileId);
					await this.saveRetries();
					this.progressOf.failed.delete(path);
				} catch (e) {
					this.progressOf.failed.set(path, `Couldn't remove it from this device: ${e instanceof Error ? e.message : String(e)}`);
				}
				continue;
			}
			const path = key;
			let file: FileMeta | null;
			try {
				file = await this.api.file(fileId);
			} catch (e) {
				if (!(e instanceof SyncError && e.code === 'not-found')) continue;
				file = null;
			}
			try {
				if (file || this.copiesLeft.has(fileId)) await this.findMoved(fileId, !file || file.deleted);
				this.notThrough.delete(fileId);
				if (file) await this.apply({ seq: 0, action: file.kind === 'note' ? 'note' : 'put', file } as LogEntry);
				if (this.notThrough.has(fileId)) continue;
				this.retryRemote.delete(fileId);
				await this.saveRetries();
				this.progressOf.failed.delete(path);
			} catch (e) {
				if (!(e instanceof WaitingForWifi)) {
					this.progressOf.failed.set(path, e instanceof Error ? e.message : String(e));
					continue;
				}
				// Over the mobile-data limits now: waiting, not failing. It moves to the waiting list, which decides by
				// its size without asking the server (here each pass would ask again).
				this.retryRemote.delete(fileId);
				await this.saveRetries();
				this.progressOf.failed.delete(path);
				if (file) await this.waitForWifi({ [fileId]: { size: file.size, path: file.path } });
			}
		}
	}

	/**
	 * Applies again the server's changes that waited for Wi-Fi (`WAITING_WIFI`), as the server has each file now. One
	 * that still may not travel keeps waiting; one that fails otherwise goes to the retries, which report it.
	 */
	private async resumeWaiting(): Promise<void> {
		const waiting = await this.waitingRemote();
		const done = new Set<string>();
		const sizes: Record<string, WaitingRemote> = {};
		for (const [fileId, last] of Object.entries(waiting)) {
			if (!this.started) break;
			// Decided here, from the size the server last gave: a file that still may not travel costs no request
			// (a long list on roaming data must not cost the server's daily requests at every pass).
			const why = await this.mobile.waitsFor(last.size);
			if (why) {
				this.mobile.hold(this.tree.byFile(fileId)?.path ?? last.path, why);
				continue;
			}
			let file: FileMeta;
			try {
				file = await this.api.file(fileId);
			} catch (e) {
				// Gone from the server (or from this person's reach): nothing waits any more. Offline: it waits on.
				if (e instanceof SyncError && e.code === 'not-found') done.add(fileId);
				continue;
			}
			try {
				await this.apply({ seq: 0, action: file.kind === 'note' ? 'note' : 'put', file } as LogEntry);
				done.add(fileId);
			} catch (e) {
				if (e instanceof WaitingForWifi) sizes[fileId] = { size: file.size, path: file.path };
				if (e instanceof WaitingForWifi || transient(e)) continue;
				done.add(fileId);
				this.retryRemote.set(fileId, file.path);
				await this.saveRetries();
				this.progressOf.failed.set(file.path, e instanceof Error ? e.message : String(e));
			}
		}
		if (done.size || Object.keys(sizes).length) await this.waitForWifi(sizes, done);
	}

	/** The server changes waiting for Wi-Fi (`WAITING_WIFI`), with the size and path each was last refused at. */
	private async waitingRemote(): Promise<Record<string, WaitingRemote>> {
		return (await this.ports.store.get<Record<string, WaitingRemote>>(WAITING_WIFI)) ?? {};
	}

	/**
	 * Adds (or updates the size of) server changes waiting for Wi-Fi, and drops `done` ones, one change to the list at a
	 * time (as `addListed`), so a read of the log adding one while a pass resumes others loses neither.
	 */
	private waitForWifi(sizes: Record<string, WaitingRemote>, done: ReadonlySet<string> = new Set()): Promise<void> {
		const run = this.listTurn.then(async () => {
			const next = { ...(await this.waitingRemote()), ...sizes };
			for (const fileId of done) delete next[fileId];
			await this.ports.store.set(WAITING_WIFI, next);
			this.rememberWifiPaths(next);
		});
		this.listTurn = run.catch(() => undefined);
		return run;
	}

	private rememberWifiPaths(waiting: Record<string, WaitingRemote>): void {
		this.wifiPaths = new Map(Object.entries(waiting).map(([fileId, { path }]) => [fileId, path]));
	}

	/** @param here - `entry` has the file's path here already, in place of the vault's: its move hasn't gone up yet */
	private async apply(entry: LogEntry, here = false): Promise<void> {
		if (entry.action === 'hidden') {
			await this.ctx.staging!.follow(entry.fileId, null);
			return this.lostAccess(entry.fileId);
		}
		const file = this.inLettersHere(entry.file);
		if (file !== entry.file) entry = { ...entry, file } as LogEntry;
		const left = await this.stillLeft(file.fileId);
		if (left) return this.toldOfLeft(left, file, entry.action === 'note');
		await this.ctx.staging!.follow(file.fileId, file.deleted ? null : file);
		const was = this.tree.byFile(file.fileId);
		if (!was && !file.deleted) this.tree.fromElsewhere(file.fileId);
		if (!was && !file.deleted && !this.ctx.counted) this.cameDown.set(file.fileId, this.clock().now());
		if (was && this.byAnother.files.has(file.fileId) && (await this.mayBeGone(this.placeOf(was)))) this.broughtBack.add(file.fileId);
		await this.madeAnew(was);
		// → KEY: before anything of it is looked at or written here. A repository met by this is one `classify` knows.
		const had = this.tree.byFile(file.fileId);
		// (Not of one that is neither here nor comes: its place may have a name this disk can't hold.)
		const comes = !file.deleted && modeFor(file.path, this.modes) !== 'skip';
		const withGit = (had || comes) && (await this.inRepository(had?.path ?? file.path, !!had));
		if (had && had.path !== file.path) await this.inRepository(file.path);
		// Given back, or moved back: it's the vault's file again that is there.
		if (!file.deleted && this.leftWithGit.get(file.path)?.fileId === file.fileId) await this.notLeftWithGit(file.path);
		if (file.deleted) await this.deletedSince(file.fileId);
		else if (comes) await this.makeRoomFor(file);
		if (had && withGit && !this.api.forAgent && file.deleted) return this.leaveWithGit(had, 'deleted');
		const isOut = !syncs(classify(this.ctx, file.path));
		await this.isMovedOut(file.fileId, isOut && !!had && !file.deleted && had.path !== file.path);
		if (isOut) return this.leaveIgnored(file);
		// Moved out of the repository's folder elsewhere: Git's copy stays, and the vault's comes down where it is now.
		if (had && withGit && !this.api.forAgent) await this.leaveWithGit(had, 'moved');
		if (!file.deleted) await this.learnLevel(file.fileId, file.level);
		// "Not on this device": a file this device doesn't have isn't fetched there. One it has stays synced,
		// wherever it moves (see device-modes.ts).
		if (!this.tree.byFile(file.fileId) && modeFor(file.path, this.modes) === 'skip') return;
		// On demand: a placeholder follows the server's file without fetching it; a file this device doesn't have
		// arrives as a placeholder. Unless it's being downloaded right now (`fetching`).
		// Moved here and not sent yet: this device's move wins, and goes up at the next pass.
		let mine = this.tree.byFile(file.fileId);
		if (mine?.swap) mine = await this.settled(mine);
		if (mine && this.unsettled(mine)) throw new Error("What sync was writing here couldn't be finished yet; tried again at each pass.");
		if (!here && mine && !file.deleted && file.version >= mine.version) await this.owed.update([{ fileId: file.fileId, from: file.path }]);
		if (mine && !file.deleted && mine.path !== file.path && (this.owed.has(file.fileId) || (await this.moveWaiting(file.fileId)))) return this.apply({ ...entry, file: { ...file, path: mine.path } } as LogEntry, true);
		if (!this.fetching.has(file.fileId)) {
			const held = this.tree.byFile(file.fileId);
			if (held?.placeholder) return this.followPlaceholder(held, file, entry.action === 'note');
			if (!held && !file.deleted && modeFor(file.path, this.modes) === 'demand' && (await this.newPlaceholder(file))) return;
		}
		// A page of the log can name a file several times, each with the file as it was when the page was read.
		// After this device has already sent a newer version (an earlier entry's pass did), the rest are out of
		// date: acting on them would look like both sides changed and make a conflict copy.
		const known = this.tree.byFile(file.fileId);
		if (known && file.version < known.version) return;
		// (What is there now would be read in for it, or written over.)
		// (Or of one whose move the server fails over: here it has another name, and none for the server.)
		const isMoved = known && !file.deleted && this.movedAway(known.path);
		if (isMoved && (this.isStuck(known) || (await this.ports.fs.stat(known.path)))) throw new Error('Waits until the server has a move that was made here.');
		// → KEY: a file that was deleted, and that this device has nothing of. One it has at that path is another: changed here
		//   before the deletion was heard of, and sent as a new file. Taken away for the old one, to come down again, it was
		//   gone for good when the disk refused that once: tried again later, nothing brought it back.
		if (!known && file.deleted) return;
		if (known && file.deleted) await this.keepWanted(known);
		if (file.kind === 'note') return syncNoteRemote(this.ctx, file, here || this.owed.has(file.fileId));
		const rec = this.tree.byFile(file.fileId);
		// On mobile data, a new file of the person's own over the limits arrives as a placeholder (the person sees it,
		// and may open it), which downloads whole once it may (`TO_DOWNLOAD`, each pass). Any other waits in
		// `WAITING_WIFI` (`applyEntry`), refused by the download itself, and nothing is written meanwhile.
		// → GOTCHA: never a placeholder for the settings folder or a plugin's files (`ownFile`): an empty one is read as
		//   empty settings, skips the plugin's staging, and a write into it later replaces the vault's version.
		const waits = !rec && !file.deleted && ownFile(classify(this.ctx, file.path)) ? await this.mobile.waitsFor(file.size) : null;
		if (waits && (await this.newPlaceholder(file))) {
			await this.addListed(TO_DOWNLOAD, [file.fileId]);
			this.mobile.hold(file.path, waits);
			return;
		}
		if (rec && !file.deleted && rec.path !== file.path) {
			// Renamed on the server: move the disk file along when the new path is free.
			// A change of letter case only is the same file on Windows and macOS: never "occupied".
			const caseOnly = rec.path.toLowerCase() === file.path.toLowerCase();
			// What Oxidian runs from stays where it is, whatever another device moved: the file comes down at its new path
			// as well, and this one is this device's own again.
			// On an agent's machine a file goes along as a note does, and what has its new path makes way: left where it was, it would
			// be sent as a new file there, where its owner took it away from.
			if (this.api.forAgent && !caseOnly && (await this.ports.fs.stat(rec.path))) await moveAside(this.ctx, file.path);
			if (runsOxidian(this.ctx, rec.path) && !caseOnly) await this.tree.delete(rec.path);
			else if ((caseOnly || !(await this.ports.fs.stat(file.path))) && (await this.ports.fs.stat(rec.path))) {
				await this.ports.fs.rename(rec.path, file.path);
				// Its own recorded time (see movedRecord): an edit made here meanwhile is then read as one. And the number it has there
				// (only its own content's): deleted from here on, it was seen at its new place, and not before the move.
				await this.tree.set({ ...rec, path: file.path, version: file.hash === rec.hash ? file.version : rec.version });
				// (As in `moveHere`.)
				await this.gone?.others(file.path);
				this.events.emit('remote-file', { path: rec.path, deleted: true });
				this.events.emit('remote-file', { path: file.path, deleted: false });
			} else {
				// (Missing here, it comes down again at its new path: what waits as it may be this one still does.)
				if (this.gone && (await this.isGone(rec.path))) {
					this.ctx.cameBack(rec);
					await this.gone.comesBack([rec]);
				}
				await this.tree.delete(rec.path);
				this.ctx.again(rec.path);
			}
		}
		await syncBlob(this.ctx, this.tree.byFile(file.fileId)?.path ?? file.path, file);
	}

	/**
	 * @description The log tells of a file that was deleted here (`TreeRecord.deletedHere`): nothing at its name is touched for it. Changed by others
	 *   since, it isn't deleted, and comes down again; their moves of it and their words are newer than the delete.
	 * @param words - it's told of as a note that was written into
	 */
	private async toldOfLeft(rec: TreeRecord, file: FileMeta, words: boolean): Promise<void> {
		if (file.deleted) {
			await this.madeWhereItWas(rec);
			return this.forget(rec, 'deleted');
		}
		const was = rec.placeholder ?? rec;
		if (file.version < was.version) return;
		// (This device's own move, read back: the number it got with that is the one its delete has to name.)
		const moved = file.version !== was.version && this.onlyMovedHere(rec, file);
		// (Of a note whose text here can't tell, nothing says whose words those are: somebody else's, as far as is known.)
		const changed = (file.version !== was.version && !moved) || (words && (await this.wordsSince(rec, () => Promise.resolve(new Set([rec.fileId])))));
		if (changed) return this.comesAgainHere(rec, file);
		if (moved) await this.tree.set(rec.placeholder ? { ...rec, placeholder: { ...rec.placeholder, version: file.version } } : { ...rec, version: file.version });
	}

	/** Access was taken away: the file goes without passing through the trash, and its offline copy goes too. */
	private async lostAccess(fileId: string): Promise<void> {
		// (Deleted here already. What is at its name is another file.)
		const left = await this.stillLeft(fileId);
		if (left) {
			await this.forget(left);
			if (this.readOnly.delete(fileId)) await this.ports.store.delete(READ_ONLY + fileId);
			return;
		}
		if (this.ignoredChanges.delete(fileId)) this.ignoredChanged = true;
		// Git's copy of one that was moved out of its folder before this: it's no new file of theirs either.
		await this.closedSince(fileId);
		const rec = this.tree.byFile(fileId);
		// What Oxidian runs from stays, whatever became of it on the server: without it this device never syncs again.
		if (!rec || runsOxidian(this.ctx, rec.path)) return;
		// What this person changed in a repository of theirs stays there. The rest goes from it, as from any folder.
		if ((await this.staysWithGit(rec.path)) && !(await this.stillAsSynced(rec))) {
			await this.leaveWithGit(rec, 'closed');
			await this.listWithGit(rec.path, (await this.asTheirs(rec.path, this.leftWithGit.get(rec.path)!, true))!);
			if (this.readOnly.delete(fileId)) await this.ports.store.delete(READ_ONLY + fileId);
			return;
		}
		if (this.gone) await this.gone.taken(rec, true);
		await this.keepWanted(rec);
		await this.keepUnsaved(rec);
		await this.ports.fs.remove(rec.path, false);
		await this.tree.delete(rec.path);
		await this.notes.drop(fileId, 'hidden');
		// (Hygiene: a path no record holds is never read-only, so a hidden file's level only takes room.)
		if (this.readOnly.delete(fileId)) await this.ports.store.delete(READ_ONLY + fileId);
		await this.ports.store.delete(`text:${fileId}`);
		await this.ports.store.delete(`base:${fileId}`);
		this.events.emit('file-removed', { path: rec.path, reason: 'hidden' });
	}

	/**
	 * Edits this device made that the server never took (the file became hidden first) are kept in
	 * `.oxidian/unsaved/`, which never syncs, rather than deleted with the file.
	 */
	private async keepUnsaved(rec: TreeRecord): Promise<void> {
		const stat = await this.ports.fs.stat(rec.path);
		// An edit of a note already read in is in its record too.
		const inDocument = rec.kind === 'note' && this.ctx.notTaken(rec.fileId);
		if (!stat) {
			// Moved with its move not known here yet, or gone with all of the vault: what is in the document alone is nowhere else.
			if (inDocument && !this.api.forAgent && !this.isHerDelete(rec)) await this.keepTyped(rec);
			return;
		}
		if (!inDocument && stat.mtime === rec.mtime && stat.size === rec.size) return;
		if (rec.kind === 'note') {
			const text = await this.ports.fs.readText(rec.path);
			// → GOTCHA: a person's tab saves what all have too, and its record hears of that only as it closes. What was typed last is in
			//   the document alone, and what isn't sent is told by that (`isOnlyHere`), not by the file.
			const typed = this.api.forAgent ? text : await this.notes.text(rec.fileId);
			const isEdited = (await textHash(text)) !== rec.hash && (this.api.forAgent || (text !== typed && !this.ctx.held.has(rec.fileId)));
			if (inDocument) await this.keepTyped(rec, typed);
			if (isEdited) await this.saveUnsaved(rec.path, text);
		} else {
			const { hash } = await this.ctx.transfers.hashFile(rec.path);
			if (hash === rec.hash) return;
			await putAside(this.ctx, rec.path, hash, stat);
		}
	}

	/**
	 * Keeps what a note's document has aside, which the server never took. Not where they were given up already, and Obsidian ended before the
	 * lists said so: the document is the server's by then.
	 * → GOTCHA: a document that is as the note was last recorded can have such words all the same: read in without a connection, they're in its record.
	 */
	private async keepTyped(rec: TreeRecord, typed?: string): Promise<void> {
		typed ??= await this.notes.text(rec.fileId);
		if (rec.mtime === GIVES_WAY && (await textHash(typed)) === rec.givesWayTo) return;
		await this.saveUnsaved(rec.path, typed);
	}

	/**
	 * A note that was asked for again (`takeBack`) and isn't on the disk yet goes from the vault, or from what this workspace may see.
	 * An edit of it that the server never took is in its document alone, and would go with that.
	 */
	private async keepWanted(rec: TreeRecord): Promise<void> {
		if (rec.kind !== 'note' || !this.isWanted(rec) || !this.ctx.notTaken(rec.fileId) || !(await this.isGone(rec.path))) return;
		await this.saveUnsaved(rec.path, await this.notes.text(rec.fileId));
	}

	/**
	 * Writes a note's text that the server never took to `.oxidian/unsaved/`, and says so. Kept there already (a retry while the
	 * file is locked), it isn't announced again; `flush` still tells of it.
	 * @param as - the path it's kept under, when not its own
	 * @returns the copy's path, and whether it was `there` before
	 */
	private async saveUnsaved(path: string, text: string, as = path): Promise<{ copy: string; there: boolean }> {
		const kept = await unsavedCopy(this.ctx, as, async (at) => (await this.ports.fs.readText(at)) === text);
		this.movedAside.set(path, kept.copy);
		if (kept.there) return kept;
		await this.writeUnsaved(kept.copy, text);
		this.events.emit('unsaved', { path, copy: kept.copy });
		return kept;
	}

	/** Writes a copy of the app's own in `.oxidian/unsaved/`. On a full disk nothing is left of it: each later try would begin one more. */
	private async writeUnsaved(copy: string, text: string): Promise<void> {
		try {
			await this.ports.fs.writeText(copy, text);
		} catch (e) {
			// PROPAGATE. (RECOVER: one that can't be removed either stays, begun as it is.)
			await this.ports.fs.remove(copy, false).catch(() => undefined);
			throw e;
		}
	}

	/**
	 * The server refused this device's edits to a note: read-only for this person, or (`too-large`) a paste that
	 * would make one part of it larger than the server keeps. The edited text is kept in `.oxidian/unsaved/`, which
	 * never syncs (a conflict copy would be ours, outside the owner's rules), and the note goes back to the
	 * server's text, so no device is left with a copy the others never get.
	 */
	private async refusedNote(fileId: string, code = 'forbidden'): Promise<void> {
		if (this.tree.leftFile(fileId)) {
			// Deleted here: what was refused went with it. (Kept, it would be sent and refused again at each pass. Whether others wrote is asked
			// first: with their text taken, nothing says any more that it's new.)
			if ((await this.writtenSince()).has(fileId)) this.wordsCame.add(fileId);
			return this.notes.reset(fileId);
		}
		// Deleted, or closed to this person: the log says which, and that decides what becomes of what was written here.
		if (code === 'not-found' && !this.api.forAgent) {
			await this.pullNow();
			// (Not done with it yet, the file being locked say: tried again at each pass.)
			if (this.retryRemote.has(fileId)) return;
			// (Nor is it here any more, Obsidian having ended as that was settled: nothing of it is kept.)
			if (!this.tree.byFile(fileId)) return this.notes.drop(fileId);
		}
		const rec = this.tree.byFile(fileId);
		if (!rec) return;
		const stat = await this.ports.fs.stat(rec.path);
		// (Deleted by her, it went with what was in it. One that is missing without that may be moved, or have gone with all of the vault. On an
		// agent's machine, only what was asked for again.)
		const isKept = () => !!stat || (this.api.forAgent ? this.isWanted(rec) : !this.isHerDelete(rec));
		// The note's own text here, taken before the server's replaces it: in an open editor it can be ahead of the disk.
		let text: string | null = null;
		let aside: { copy: string; there: boolean } | undefined;
		const keep = async (mine: string, theirs: string | null): Promise<void> => {
			text = mine;
			if (this.api.forAgent || mine === theirs || !isKept()) return;
			// Typed on while its copy was written: that copy is a moment old, and gets the rest.
			if (aside && !aside.there) return this.writeUnsaved(aside.copy, mine);
			aside = await this.saveUnsaved(rec.path, mine);
			// Should Obsidian end before the server's text is in the file, the next look puts it there. So it does where Git keeps the file just now,
			// once the folder is no repository any more.
			if (stat && !rec.placeholder) await this.tree.set({ ...rec, mtime: GIVES_WAY, givesWayTo: await textHash(theirs ?? '') });
		};
		let failed: unknown;
		try {
			await this.notes.reset(fileId, keep);
		} catch (e) {
			// PROPAGATE, on an agent's machine below: the server's copy can't be had (this workspace may not see the note any more, or
			// the network is gone), and this device's is thrown away all the same. What was refused is kept first.
			if (!this.api.forAgent) throw e;
			failed = e;
		}
		const theirs = failed === undefined ? await this.notes.text(fileId).catch(() => null) : null;
		const disk = stat ? await this.ports.fs.readText(rec.path) : null;
		// A save not read in yet (held, or made since) isn't in the document, unless an editor owns the file or is letting go of it; and
		// words typed last may be in the document alone. Both are kept, but for what had reached the server anyway.
		const later = disk !== null && !this.ctx.held.has(fileId) && !this.ctx.letGo.has(fileId) && (await textHash(disk)) !== rec.hash;
		const mine = new Set([later ? disk : null, text === null || this.api.forAgent ? (text ?? disk) : null]);
		for (const kept of mine) {
			if (!isKept() || kept === null || kept === theirs) continue;
			const copy = await this.saveUnsaved(rec.path, kept);
			// (What another program saved meanwhile isn't what was refused.)
			if (kept === text || !aside) aside = copy;
		}
		this.events.emit('refused', { path: rec.path, code, ...(aside ? { copy: aside.copy } : {}) });
		if (failed !== undefined) {
			// The file still has the refused text: a time no file has makes the next look put the server's there.
			await this.tree.set({ ...rec, mtime: -1 });
			throw failed;
		}
		if (await this.staysWithGit(rec.path)) return;
		// A file missing now was deleted meanwhile: that goes through its own look.
		await writeNote(this.ctx, fileId, undefined, { docWins: true, leaving: true });
	}

	/**
	 * Syncs one path from what the disk holds now, asking the server about a file kept whole as `plan` needs.
	 * `skipUnchanged`: the caller knows nothing from the server waits for this path (the scan, right after files
	 * came down), so a file whose disk copy is as last synced is only recorded again (`sameAsSynced`): a request
	 * saved per file just downloaded.
	 * → GOTCHA: never for a look put off from applying the log (`Ctx.again`), a retry, or anything else that may
	 *   stand for a server change already read past: the record is then older than the server, the disk agrees with
	 *   the record, and skipping would lose that change for good.
	 */
	private async syncPath(path: string, skipUnchanged = false): Promise<void> {
		const cls = classify(this.ctx, path);
		// (Not looked at yet: the pass that comes first compares every file.)
		if (!syncs(cls) || !this.noticed) return;
		// (Its record may have got its letters since this look was asked for.)
		const here = this.spelledHere(path);
		if (here !== path) return this.syncPath(here, skipUnchanged);
		let stand = this.tree.get(path);
		if (await this.madeAnew(stand)) stand = undefined;
		if (await this.inRepository(path)) return;
		// (Of a file that has moved on, the record may still be here.)
		const lives = await this.livesOn(path);
		// (Else the look comes again once the moves are gone: by its name it would be taken for another.)
		if (lives === 'waits') return void this.afterMoves.set(path, () => this.look(path));
		if (lives) {
			await this.resendPlaceholderMoves();
			const rec = this.knownAt(path);
			// (As it was last synced: there is nothing to tell the server, which may be out of reach.)
			if (rec && sameStat(await this.ports.fs.stat(path), rec)) return;
		}
		const left = this.tree.left(path);
		// (Not where a stand-in was moved here, which has that name as well before the server hears of it: with its move that one goes first, see
		// `freeNames`. Without a connection it isn't waited for here: the stand-in may be gone too.)
		if (left && !stand && !(await this.isAnothers(path, left))) return;
		stand = this.tree.get(path);
		if (this.waitsForMove(path, path, () => this.look(path))) return;
		if (stand && !this.deletesGoing.has(path) && !(await this.notChosen([stand])).length) return;
		if (!stand && !(await this.settleLeft(path))) return;
		if (stand?.swap) stand = await this.settled(stand);
		if (stand && this.unsettled(stand)) return;
		if (stand?.placeholder && !this.fetching.has(stand.fileId)) {
			if (!(await this.ports.fs.stat(path))) {
				if (!this.deletesGoing.has(path) && !this.isCounted(stand)) return;
				// Missing from disk: a delete only once a move is ruled out (see sortOutPlaceholders): in a moment.
				const told = this.told.get(path) ?? { fileId: stand.fileId, at: this.clock().now() };
				const was = this.scanGone.get(path) ?? told.was;
				if (!this.scanGone.delete(path)) return this.checkPlaceholdersSoon({ path, told }, null);
				if (this.mayLeave(stand)) return this.standInGone(stand, was);
			}
			if (await this.placeholderStays(stand)) return;
		}
		// Moved here, with the move still queued behind this look (a pass that was asked for just before it). Sent now it
		// would be a new file, and the move would find its new path taken: with it went whatever else had just come in for
		// the file. The move looks here once it has run.
		if (!stand && amongMoves(this.movesAhead, path)) return;
		if (!stand && (await this.mayBeMovedPlaceholder(path))) return this.checkPlaceholdersSoon(null, path);
		if (cls === 'note') {
			const rec = this.tree.get(path);
			// An open note belongs to its editor; its saves aren't read back in while it's open. A delete still is.
			if (rec && this.ctx.held.has(rec.fileId) && (await this.ports.fs.stat(path))) return;
			if (rec && rec.kind !== 'note') return skipUnchanged && (await sameAsSynced(this.ctx, path)) ? undefined : syncBlob(this.ctx, path, undefined);
			// A note too large for live editing syncs as a whole file, and so does one made in an exact folder.
			const stat = rec ? null : await this.ports.fs.stat(path);
			if (stat && (stat.size > LIMITS.noteLiveMax || this.ctx.isExact(path))) return syncBlob(this.ctx, path, undefined);
			return syncNoteLocal(this.ctx, path);
		}
		const rec = this.tree.get(path);
		if (rec?.kind === 'note') return;
		if (skipUnchanged && (await sameAsSynced(this.ctx, path))) return;
		await syncBlob(this.ctx, path, undefined);
	}

	/**
	 * @description A stand-in was deleted here, with a move ruled out. Its delete goes by its id.
	 * → KEY: its record stays a stand-in's until the server has had that. Said to be a whole file, it isn't known again when it's put back: as empty as
	 *   it is, it was then sent for everyone; and a note seemed written into elsewhere, as its text is another than none.
	 */
	private async standInGone(rec: TreeRecord, was: ToldGone['was']): Promise<void> {
		// (Moved, with that move still to come: that decides.)
		if (this.ctx.movingFrom(rec.path)) return;
		this.leave(rec, was);
		try {
			const left = this.tree.leftFile(rec.fileId)!;
			const now = await this.deleteLeft(left, false);
			// (Not theirs to delete: missing here alone, as ever.)
			if (typeof now === 'object' && !now.refused) await this.comesAgainHere(left, now.file);
		} finally {
			// (One the server has been told of is known no more.)
			await this.tree.keepLeft(rec.fileId);
		}
	}

	/**
	 * @description Whether a file that was deleted at `place` here is there again, as it was (out of the trash, say). From here on it's known like any
	 *   other then, with the moves it made before, and nobody deleted it.
	 * → NOTE: anything else there is a new file, whose it was before that name. Whether others get it is for the server to say (left-closed.ts there).
	 * @returns 'waits': it is, and can't be told by its name yet (`goesOn`)
	 */
	private async livesOn(place: string): Promise<boolean | 'waits'> {
		const left = this.tree.leftAt(place);
		if (!left.length || this.knownAt(place) || (await this.isGone(place))) return false;
		for (const rec of left) if (await this.isItself(rec, place)) return this.goesOn(rec);
		return false;
	}

	/** The file with this id, when it was deleted here and isn't there again: asked where the server tells of it, before its place was looked at maybe. */
	private async stillLeft(fileId: string): Promise<TreeRecord | undefined> {
		const left = this.tree.leftFile(fileId);
		if (left) await this.livesOn(left.deletedHere!.place);
		return this.tree.leftFile(fileId);
	}

	/**
	 * Makes a file that was deleted here one like any other again, where it was. One at a time, as each changes the same lists.
	 * @param isUnseen - something else had moved it there (`OwedRename.unseen`)
	 */
	private goesOn(left: TreeRecord, isUnseen = false): Promise<boolean | 'waits'> {
		const done = this.goingOn.then(() => this.goesOnNow(left, isUnseen));
		this.goingOn = done.catch(() => undefined);
		return done;
	}

	private goingOn: Promise<unknown> = Promise.resolve();

	/**
	 * → KEY: the moves that wait go by names. Where they would bring its record elsewhere, as another file had its name since and moved on, its record
	 *   gets a name that none of them has, and one more move at their end brings it from there to where it is. (A stand-in goes there at
	 *   once, and what those moves have taken on from there goes along: `movePlaceholdersHere`.)
	 */
	private async goesOnNow(left: TreeRecord, isUnseen: boolean): Promise<boolean | 'waits'> {
		const { place } = left.deletedHere!;
		if (!this.tree.leftFile(left.fileId) || this.knownAt(place)) return false;
		// (Told of, and still to have its turn: that one is written down after those.)
		if (movedBy(this.moving.filter((m) => !m.begun), place) !== place) return 'waits';
		// (Of a file kept whole the record stays behind until the server has its moves, unless a stand-in has that path here by now, or the server has it
		// at another name than those moves say: then it goes along at once, as stand-ins do. See `movePlaceholdersHere`.)
		const seenAt = (path: string) => (left.placeholder ? path : movedBy(this.moving, movedBy(this.owedNow, path)));
		let aside = asideOf(left.path);
		while (this.tree.get(aside) || this.owedNow.some((m) => m.file && (m.from === aside || m.to === aside))) aside = asideOf(aside);
		const at = [left.path, place].find((path) => !this.tree.get(path) && seenAt(path) === place) ?? aside;
		// (What brought it here may not wait any more: then nothing is known of that.)
		const waiting = await this.placeholderMoves();
		const made = isUnseen ? { unseen: true as const } : allMade([...this.madeBy(left.path), ...waiting.filter((m) => m.fileId === left.fileId)]);
		// (Written down before its record is: ended in between, it's still known as deleted.)
		if (at !== left.path) await this.keepPlaceholderMoves([...waiting.filter((m) => m.fileId !== left.fileId), { fileId: left.fileId, from: left.path, ...asMade(made) }]);
		if (at === aside && !left.placeholder) await this.oweRename(movedBy(this.owedNow, aside), place, undefined, made);
		await this.tree.back(left.fileId, at);
		if (at === aside && left.placeholder) await this.movePlaceholderHere(this.tree.byFile(left.fileId)!, place, made);
		// (Nor is anybody asked about it any more, unless it's still missing: `hold`.)
		if (this.heldDeletes.has(left.fileId) && !(await this.isGone(place))) await this.setHeld(new Set([...this.heldDeletes].filter((id) => id !== left.fileId)));
		for (const path of [place, left.path]) this.clearFailure(path);
		return true;
	}

	/**
	 * @description Before a look at the name of a file that was deleted here (`TreeRecord.deletedHere`): its delete goes first, by its id.
	 * @returns whether what is there now may be looked at, as a file of its own
	 */
	private async isAnothers(path: string, left: TreeRecord): Promise<boolean> {
		const { place } = left.deletedHere!;
		const lives = place !== path && (await this.livesOn(place));
		if (lives === 'waits') {
			this.afterMoves.set(path, () => this.look(path));
			return false;
		}
		// (It goes on where it was, by a name of its own. That one is looked at too, and this one again by what it is then.)
		if (lives && !this.tree.leftFile(left.fileId)) {
			await this.resendFolderMoves();
			await this.resendPlaceholderMoves();
			await this.syncPath(place);
			return true;
		}
		const there = !(await this.isGone(path));
		if (there && this.putHere(path)) {
			// That move's turn sees to both. (Spelled otherwise it's looked at by the name it was given.)
			if (this.putHere(path, true)) this.afterMoves.set(path, () => this.look(path));
			return false;
		}
		const scanned = this.deletesGoing.has(left.path);
		// (Told of just now, it was deleted as it was: nothing from elsewhere is asked for first.)
		const known = scanned || this.told.has(place);
		const now = await this.deleteLeft(left, there, known ? undefined : () => this.writtenSince());
		if (now === 'waits') return false;
		if (now === 'gone') return there && !scanned;
		// Not theirs to delete: missing here alone, as ever, unless something else needs its name.
		if (there || !now.refused) await this.comesAgainHere(left, now.file);
		return false;
	}

	/**
	 * Every path on disk or in the tree, compared with the last synced state. On a vault's first sync that's every
	 * file: new ones in batches, the rest several at once; stopping part-way loses nothing, as each finished file is
	 * in the tree and isn't looked at again.
	 */
	private async scan(): Promise<void> {
		this.scanFinished = false;
		this.carried.clear();
		await this.countFirst(true);
		// (First: what lies beside a half-freed file says what became of it, and is cleared away after.)
		await this.settleSwaps();
		const [before, last] = [this.lookedAt, this.lastLook];
		this.lookedAt = this.clock().now();
		const listed = await this.listDisk();
		await this.respell(listed);
		const entries = await mendWrites(this.ctx, listed);
		this.progressOf.unseen = this.unseenParts();
		await this.ctx.staging!.dropStale(entries);
		await clearOwnCopies(this.ctx, entries);
		this.ctx.gitRepos = this.ports.fs.gitRepos();
		const onDisk = new Set(entries.map((e) => e.path));
		await this.settleLeftWithGit(entries);
		this.leaving.begin(onDisk);
		this.ctx.deletesHeld = false;
		this.deletesTimer?.();
		this.deletesTimer = null;
		await this.forgetLeftAlone(onDisk);
		for (const fileId of this.keptThere) if (onDisk.has(this.tree.byFile(fileId)?.path ?? '')) this.keptThere.delete(fileId);
		this.areBack(onDisk, this.places());
		// (Held while the server was out of reach: only now it's known to be an older one.)
		const placeNow = this.places();
		const went = new Set(this.heldDeletes.size ? await this.movedInOldLanes([...this.heldDeletes].flatMap((fileId) => this.recordOf(fileId) ?? []), entries, placeNow) : []);
		if (went.size) await this.setHeld(new Set([...this.heldDeletes].filter((fileId) => ((rec) => !rec || !went.has(placeNow(rec)))(this.recordOf(fileId)))));
		// (What went since this pass began. What comes again is fetched by one that begins with it.)
		if ((await this.noticeEmptied({ entries })) && this.takingBack.size) this.queuePass();
		// (Put back while nothing told of it: nobody deleted those, and nobody is asked about them.)
		// (Nor about those that go on in what is there. The moves are gone by now that go by names.)
		let lives = false;
		for (const place of new Set(this.tree.allLeft().map((rec) => rec.deletedHere!.place))) if (onDisk.has(place)) lives = !!(await this.livesOn(place)) || lives;
		if (lives) await this.resendPlaceholderMoves();
		const nowAt = this.places();
		this.absentThen = new Set(this.keptRecords().flatMap((r) => (onDisk.has(nowAt(r)) ? [] : [r.fileId])));
		await this.sendUnseenMoves(entries, last);
		const placeOf = this.places();
		let gone = await this.settleMissingPlaceholders(
			// (Not one that waits for its wave, or is being deleted right now.)
			this.keptRecords().filter((r) => this.missingOn(onDisk, r, placeOf(r)) && !this.unsettled(r) && !this.toldGone.has(r.fileId) && !this.goesNow(placeOf(r))),
			entries
		);
		// Which file a name is stays so once it was missing: after its delete, the name must not become another one's.
		const missing = new Set(gone.map((r) => r.path));
		for (const name of [...this.named.values()].flat()) name.is ??= name.readings.find((path) => missing.has(path)) ?? null;
		if (this.api.forAgent) {
			for (const e of entries) {
				const rec = this.tree.get(e.path);
				if (rec && !unchanged(rec, e)) this.gone!.tell(rec);
			}
			await this.gone!.heard();
			const left = await this.sendMissedMoves(gone, entries, true);
			await this.gone!.settle(onDisk);
			this.missingKnown = true;
			// Not one that a change from elsewhere still has to be written for (`retryFailedRemote`): that puts it back. Moved, it was found above.
			gone = (await this.endMoves(left)).filter((r) => !this.retryRemote.has(r.fileId));
			// They come down at a pass of their own. (One that couldn't be settled waits for the next one that comes.)
			if (left.some((r) => !this.tree.byFile(r.fileId))) this.queuePass();
		}
		const wanted = gone.filter((r) => this.isWanted(r));
		gone = gone.filter((r) => !wanted.includes(r));
		if (!this.api.forAgent) {
			const fresh = entries.filter((e) => !this.tree.get(e.path)).map((e) => e.path);
			const changed = entries.flatMap((e) => ((rec) => (rec && !unchanged(rec, e) ? [rec] : []))(this.tree.get(e.path)));
			// (Those too that have a new one in their place, and whose delete is on its way.)
			const waiting = [...this.toldGone.keys()].flatMap((fileId) => this.recordOf(fileId) ?? []);
			await this.ctx.mayBe.missing([...new Set([...gone, ...waiting, ...this.tree.allLeft()])], fresh, changed);
			const sizeAndTime = ({ size, mtime }: Stat) => `${size} ${mtime}`;
			const news = new Set(entries.flatMap((e) => (this.tree.get(e.path) ? [] : [sizeAndTime(e)])));
			for (const e of entries) {
				const rec = this.tree.get(e.path);
				if (rec && news.has(sizeAndTime(rec)) && !sameStat(e, rec)) this.ctx.mayBe.leaves(rec);
			}
		}
		// (What was to leave this device, and has: that is no delete, and nobody is asked about it.)
		gone = await this.notChosen(gone, entries);
		// Whatever was waiting for a check of its own: this scan has just done it.
		const told = new Map(this.placeholdersGone);
		this.placeholdersGone.clear();
		this.maybeMoved.clear();
		// An agent's machine may keep one folder, or one file, and delete it: there the brake decides (`Ports.deleteBrake`), and nothing
		// comes down again by itself. But a folder gone with its own id was taken away whole, however few files it had: that is always
		// asked about. (Not when its only file is a note that was closed here with its file gone: that one was deleted.)
		// (Those still to come again after it was emptied before are missing too.)
		const missingNow = gone.length + wanted.length;
		const emptied = !!this.ports.deleteBrake && missingNow === this.keptRecords().length && gone.some((r) => missingNow > 1 || !this.ctx.goneAtClose.has(r.fileId));
		this.ctx.goneAtClose.clear();
		const taken = emptied && !(await this.ports.fs.stat(FOLDER_ID_FILE));
		this.scanGone = new Map(gone.filter((r) => r.placeholder).map((r) => [r.path, told.get(r.path)?.was]));
		// On a person's device some go whatever is asked: what is somewhere else in the vault now, moved outside Obsidian (it goes, and is new
		// there), and the few that were counted already, unless they're many together by now, with those that still wait for their wave.
		const others = this.ctx.counted ? [] : gone.filter((r) => !this.heldDeletes.has(r.fileId));
		const at = this.places();
		const untilOver = this.waitingFiles();
		const isMany = (moved: ReadonlySet<string>) => this.trips([...others.filter((r) => !moved.has(at(r))), ...untilOver]);
		// (Known now and not in a while: the new files go up with this scan.)
		const moved = await this.elsewhereFor(others, entries, at);
		const few = !isMany(moved.some);
		// (Once he is asked about any, only one that was moved for sure goes: taken for another, that one would be deleted unasked.)
		const wentElsewhere = few && others.length === gone.length ? moved.some : moved.sure;
		const oldLanes = others.some((r) => laneFolders(at(r)).length > 0) && !(await this.hasNewLanes());
		// (Somewhere else is also the one before that a program keeps, until it has written the new one: `nameWaits`. Or one that Obsidian tells of any moment.)
		const later = new Set(this.nameWaits.values());
		const isLater = (r: TreeRecord) => later.has(r.fileId) || this.toldGone.has(r.fileId) || (!!last && !last.absent.has(r.fileId));
		const isFree = (r: TreeRecord) => (wentElsewhere.has(at(r)) && !isLater(r)) || (few && this.judged.has(r.fileId)) || (oldLanes && laneFolders(at(r)).length > 0);
		const free = new Set(others.filter(isFree));
		// (What Oxidian runs from is no part of the question: it's never deleted for anybody, its look brings it back. Held with the others it would wait
		// for the answer, and Obsidian closed before that doesn't start Oxidian again. That it's gone too says as much about the others as any file, though.)
		const notFree = gone.filter((r) => !free.has(r));
		const counted = notFree.filter((r) => !runsOxidian(this.ctx, r.path));
		const tripped = taken || (counted.length > 0 && this.trips([...notFree, ...untilOver]));
		// (By name: only now that what was moved has been found, which is no delete.)
		const heldNow = new Set(tripped || this.named.size ? this.heldBack(counted) : []);
		// One whose delete waits for a new file isn't among them; by a pass without names it would go unasked, once that file is sent or gone.
		const heldThen = this.named.size ? this.heldBack(this.waitsWithIt) : [];
		// → KEY: what a scan is the first to find missing is no more a delete than what Obsidian tells of: it goes with its wave, once that is
		//   over. Halfway through a folder that another program empties, the few that it met would go before the others were gone.
		const notCounted = new Set(this.deletesAllowed ? [] : others.filter((r) => !free.has(r) && !heldNow.has(r)));
		// (Not again those that he was asked about before.)
		if (!this.ctx.counted) this.countLately(others.filter((r) => !moved.some.has(at(r)) && !notCounted.has(r) && !this.goneLately.has(r.fileId)));
		this.deletesAllowed = false;
		this.answered = new Set();
		// (Allowed ones too: what this pass doesn't get to, cut short, is asked about again.)
		await this.holdDeletes([...(tripped ? counted.filter((r) => !notCounted.has(r)) : heldNow), ...heldThen], onDisk);
		gone = gone.filter((r) => !heldNow.has(r) && !notCounted.has(r));
		await this.gatherUnseen([...notCounted], before);
		const askedAbout = [...heldNow].map(this.places());
		for (const { fileId } of heldNow) this.judged.delete(fileId);
		// The pile of new files waiting for Wi-Fi is judged again from what this scan finds.
		for (const [path, why] of this.mobile.waiting) if (why === 'files') this.mobile.waiting.delete(path);
		const waiting = new Set([...this.retryRemote.values()].map((k) => k.replace(/^hidden:/, '')));
		const changed = this.newFilesMayGo(
			entries.filter((e) => {
				const rec = this.tree.get(e.path);
				// (One that is as it was, put back without a connection say, may only have failed to ask the server: else that is said of it for ever.)
				const asks = this.progressOf.failed.has(e.path) && !waiting.has(e.path);
				return (asks || !unchanged(rec, e)) && syncs(classify(this.ctx, e.path)) && !this.outOfSight(e.path);
			})
		);
		// A failed file that's gone from the disk and was never synced has nothing left to try. And of a part that can't be seen the status
		// tells once, not for each file in it that was looked for.
		for (const path of this.progressOf.failed.keys()) {
			if (((!onDisk.has(path) && !this.tree.get(path)) || this.outOfSight(path)) && !waiting.has(path)) this.progressOf.failed.delete(path);
		}
		const scan = {
			done: 0,
			total: changed.length + gone.length,
			bytesDone: 0,
			bytesTotal: changed.reduce((n, e) => n + e.size, 0)
		};
		this.progressOf.scan = scan;
		this.progressOf.notTried = 0;
		// Over the server's request limit, the rest of the pass would only use up more of it: stop, count what's
		// left, and let the next pass (a minute on) try again.
		const limited = (r: { code?: string }) => {
			if (r.code !== 'rate-limited') return false;
			this.stoppedBy('rate-limited');
			this.progressOf.notTried = scan.total - scan.done;
			return true;
		};
		try {
			this.progressOf.paused = heldNow.size > 0 && !this.asksLater();
			const known = [...heldNow].every((r) => this.askedOf.has(r.fileId));
			this.askedOf = new Set(this.progressOf.paused ? [...heldNow].map((r) => r.fileId) : []);
			if (this.progressOf.paused) {
				const own = askedAbout.filter((path) => !staysBehind(path));
				this.progressOf.missing = { files: askedAbout.length, folder: folderOfAll(own.length ? own : askedAbout) };
				this.events.emit('paused', { reason: 'delete-brake', deletes: heldNow.size, ...(known ? { known } : {}) });
			}
			// (One that the vault refuses to delete, as it changed there, comes back.)
			if (this.gone) await this.gone.comesBack(gone);
			this.deletesGoing = new Set(gone.map((r) => r.path));
			if (this.ctx.counted) this.ctx.counted = this.deletesGoing;
			const deleted = await this.lookAll(
				gone.map((r) => ({ path: r.path, size: 0 })),
				(result) => {
					scan.done++;
					return limited(result);
				}
			);
			if (!deleted) return;
			// A plugin's code files that changed here go in one commit, so no device gets half of an install or update.
			const together = new Set<string>();
			const groups = new Map<string, string[]>();
			for (const e of changed) {
				const dir = pluginCodeDir(e.path, this.ctx.configDir);
				if (dir) groups.set(dir, [...(groups.get(dir) ?? []), e.path]);
			}
			const held = new Set<string>();
			for (const paths of groups.values()) {
				if (paths.length < 2 || !this.started) continue;
				// One of them over the mobile-data limits: all wait, or its small manifest.json would go up without its main.js.
				// (Not Oxidian's own code of someone who can't send it: an update of theirs stays here, so it waits for nothing.)
				const why = this.onlyReads(paths) ? null : await this.holdTogether(paths);
				if (why) {
					for (const p of paths) held.add(p);
					continue;
				}
				try {
					const left = new Set(await uploadTogether(this.ctx, paths));
					for (const p of paths) if (!left.has(p)) together.add(p);
				} catch {
					// Looked at one by one below, where a failure is reported as usual.
				}
			}
			for (const e of changed) {
				if (!together.has(e.path) && !held.has(e.path)) continue;
				scan.done++;
				scan.bytesDone += e.size;
			}
			// New files go up in batches (a request or two for many files), the rest one by one, several at once.
			const sizes = new Map(changed.map((e) => [e.path, e.size]));
			const { sent, limited: stoppedAt } = await this.sendNewFiles(
				changed.filter((e) => !together.has(e.path) && !held.has(e.path)),
				(paths) => {
					for (const path of paths) {
						scan.done++;
						scan.bytesDone += sizes.get(path) ?? 0;
					}
				}
			);
			if (stoppedAt) {
				// As a look stopped by the limit: that file failed, and the rest are left for the next pass.
				this.events.emit('error', { message: stoppedAt.error.message, path: stoppedAt.path });
				this.progressOf.failed.set(stoppedAt.path, stoppedAt.error.message);
				scan.done++;
				limited({ code: 'rate-limited' });
				return;
			}
			if (!this.started) return;
			const finished = await this.lookAll(
				changed.filter((e) => !together.has(e.path) && !held.has(e.path) && !sent.has(e.path)),
				(result, e) => {
					scan.done++;
					scan.bytesDone += e.size;
					return limited(result);
				},
				// Changed on disk since recorded, or recorded within seconds (`unchanged`): the server's side of each
				// comes through the log, which this pass read first; anything put off from it is in `again`.
				true
			);
			if (!finished) return;
			this.scanFinished = !heldNow.size;
			this.wentThroughAll = true;
			this.lookedFor.clear();
		} finally {
			this.progressOf.scan = null;
			this.deletesGoing = new Set();
			if (this.ctx.counted) this.ctx.counted = new Set();
			await this.keepTold();
		}
	}

	/**
	 * Remembers which files' deletes the brake holds (`HELD_DELETES`): these, and those it held before that are still missing, also when
	 * this scan has nothing to say of them (asked for again, or in a folder that is left alone now).
	 * → KEY: a question ends with its answer, or when the files are back. Never because the vault grew meanwhile, or Obsidian was closed.
	 */
	private async holdDeletes(now: readonly TreeRecord[], onDisk: ReadonlySet<string>): Promise<void> {
		const held = new Set(now.map((r) => r.fileId));
		const placeOf = this.places();
		for (const fileId of this.heldDeletes) {
			const rec = this.recordOf(fileId);
			if (rec && this.missingOn(onDisk, rec, placeOf(rec)) && !this.keptThere.has(fileId)) held.add(fileId);
		}
		await this.setHeld(held);
	}

	/** The file at a path whose delete is held (`HELD_DELETES`), be it allowed by now. */
	private askedStill(path: string): TreeRecord | undefined {
		return this.heldDeletes.size ? [this.tree.get(path), this.tree.left(path)].find((rec) => rec && this.heldDeletes.has(rec.fileId)) : undefined;
	}

	/** A file that is back is asked about no more, before the next scan too: deleted again after, that is another delete. */
	private async endIfBack(path: string): Promise<void> {
		const rec = this.askedStill(path)!;
		const at = this.tree.leftFile(rec.fileId)?.deletedHere!.place;
		// (RECOVER: where the disk won't say, it isn't known to be back.)
		const back = !(await this.mayBeGone(at ?? this.placeOf(rec))) && (at === undefined || !this.knownAt(at));
		if (!back) return;
		await this.setHeld(new Set([...this.heldDeletes].filter((id) => id !== rec.fileId)));
		// (The last one: the question is over now, not at the next look at everything.)
		if (!this.heldDeletes.size && this.progressOf.paused) this.queuePass();
	}

	/** @param sure - see `LocalStore.set` */
	private async setHeld(held: Set<string>, sure = false): Promise<void> {
		const same = held.size === this.heldDeletes.size && [...held].every((id) => this.heldDeletes.has(id));
		if (!same) await this.ports.store.set(HELD_DELETES, [...held], sure);
		this.heldDeletes = held;
		if (!held.size) this.askWaits = false;
	}

	/** Whether `paths`, changed here, may not all travel over mobile data now: then each of them is held for that reason. */
	private async holdTogether(paths: string[]): Promise<WaitReason | null> {
		const sizes: number[] = [];
		for (const path of paths) sizes.push((await this.ports.fs.stat(path))?.size ?? 0);
		const why = await this.mobile.waitsForAll(sizes);
		if (why) for (const path of paths) this.mobile.hold(path, why);
		return why;
	}

	/**
	 * What a scan or a burst of vault events found changed. Not what is no new file at all (`leftWithGit`), or what is looked at later (`nameWaits`). Nor the new files (no
	 * record, the person's own: `ownFile`) when they and the pile already waiting are more than the mobile-data limits let go at
	 * once (`waitAboveFiles`): then all of them wait for Wi-Fi together, so a pile of pictures dropped in never trickles out over
	 * mobile data. Notes go.
	 * → NOTE: a burst is judged with the pile waiting, not with new files an earlier burst already sent: a pile that
	 *   arrives slower than a burst gathers (`BURST_MAX_MS`) can send its first files before it is a pile. Each scan
	 *   judges every new file on disk at once (it forgets the pile first).
	 */
	private newFilesMayGo<T extends { path: string }>(found: T[]): T[] {
		const waits = ({ path }: T) => this.nameWaits.has(path) || (!this.tree.get(path) && this.leftWithGit.has(path) && !this.leftWithGit.get(path)!.goes);
		const changed = found.filter((e) => !waits(e));
		const fresh = changed.filter((e) => !this.tree.get(e.path) && ownFile(classify(this.ctx, e.path)));
		const paths = new Set(fresh.map((e) => e.path));
		const piled = [...this.mobile.waiting].filter(([path, why]) => why === 'files' && !paths.has(path)).length;
		if (!fresh.length || !this.mobile.newFilesWait(fresh.length + piled)) return changed;
		for (const e of fresh) this.mobile.hold(e.path, 'files');
		return changed.filter((e) => !paths.has(e.path));
	}

	/**
	 * The new files among `changed` that may go up in batches (`uploadNewFiles`): a pass with many new files then
	 * costs a request or two per batch rather than two or three per file. A single new file goes the usual way.
	 * @returns `sent`: the paths sent and recorded (the rest are left for `look`); `limited`: the server's request
	 *   limit stopped it, at that file (see `uploadNewFiles`)
	 */
	private async sendNewFiles(
		changed: { path: string; size: number; mtime: number }[],
		progress: (sent: string[]) => void
	): Promise<{ sent: Set<string>; limited: { path: string; error: SyncError } | null }> {
		const fresh: typeof changed = [];
		for (const e of changed) if (batchable(this.ctx, e) && !amongMoves(this.movesAhead, e.path) && !this.owedNow.some((m) => putAt(m, e.path)) && !(await this.mayBeMovedPlaceholder(e.path))) fresh.push(e);
		if (fresh.length < 2) return { sent: new Set(), limited: null };
		const pool = new KeyedPool(this.pool.size, this.pool.budget);
		const { left, limited } = await uploadNewFiles(this.ctx, fresh, pool, {
			wanted: (reads) => (reads && this.pullWanted) || this.codeAsked,
			run: async (reads) => {
				await this.takeCodeTurns();
				if (reads) await this.pullBetween();
			},
			putOff: () => void (this.newsPutOff = true),
			going: () => this.started,
			// One handed back is counted when `look` gets to it.
			done: progress
		});
		const notSent = new Set(left);
		const sent = new Set(fresh.filter((e) => !notSent.has(e.path)).map((e) => e.path));
		// Synced now: a failure remembered from an earlier try is over, as after a look that succeeds.
		for (const path of sent) this.progressOf.failed.delete(path);
		return { sent, limited };
	}

	/**
	 * Looks at each file, several at once (`KeyedPool`: never two on one path). Between files, a read of the log a push
	 * asked for runs first (`pullBetween`), with nothing else running; but not for a file that nothing is sent of
	 * (`sendsNothing`): where others write all the time a read is always asked for, and each of many hundred files took as long as one.
	 * `after` hears each result and says whether to stop (the server's request limit): no further file is started, and those running finish. `skipUnchanged`:
	 * see `syncPath`.
	 * @returns false when it stopped early (`after` said so, or the engine stopped)
	 */
	private async lookAll<T extends { path: string; size: number }>(
		files: T[],
		after: (result: { code?: string }, file: T) => boolean,
		skipUnchanged = false
	): Promise<boolean> {
		const pool = new KeyedPool(this.pool.size, this.pool.budget);
		let stop = false;
		for (const file of files) {
			await pool.vacancy();
			if (stop || !this.started) break;
			if (this.codeAsked) {
				await pool.idle();
				await this.takeCodeTurns();
			}
			if (this.pullWanted) {
				// → KEY: such a file isn't looked at any more. Changed since it was asked, it's sent after a look of its own, by then with the news read.
				if (await this.sendsNothing(file.path, skipUnchanged)) {
					this.newsPutOff = true;
					if (after({}, file)) stop = true;
					continue;
				}
				await pool.idle();
				await this.pullBetween();
			}
			void pool.run([file.path], Math.min(file.size, this.pool.chunk), async () => {
				const result = (await this.hasOther(file.path)) ? {} : await this.look(file.path, skipUnchanged);
				if (after(result, file)) stop = true;
			});
		}
		await pool.idle();
		return !stop && this.started;
	}

	/**
	 * Whether a look at `path` would send nothing: a known file, whole and where it belongs, that has to wait as something writes to it, or that is on the
	 * disk now as it was last synced (it's recorded again then, as by that look). In any doubt, no.
	 * @param skipUnchanged - see `syncPath`: without it, one that is as last synced is looked at all the same
	 */
	private async sendsNothing(path: string, skipUnchanged: boolean): Promise<boolean> {
		const rec = this.tree.get(path);
		if (!rec || rec.placeholder || this.unsettled(rec) || this.knownAt(path) !== rec || this.movedAway(path) || this.waitsToGo(rec)) return false;
		if (this.progressOf.failed.has(path) || this.madeHere.has(path) || isOwnCode(this.ctx, path)) return false;
		try {
			if ((await this.inRepository(path)) || (await this.hasOther(path))) return false;
			const stat = await this.ports.fs.stat(path);
			if (stat && !sameStat(stat, rec)) return (await this.leaving.stillWaits(path, stat)) || ((await this.isOther(rec, stat)) && (await this.leaving.hasToWait(path, stat)));
			return skipUnchanged && (await (rec.kind === 'note' ? noteAsSynced : sameAsSynced)(this.ctx, path));
		} catch {
			// RECOVER: its look fails the same way, and says so.
			return false;
		}
	}

	/**
	 * Whether a known file surely holds something else than was last synced: `Ports.outgoing` isn't asked about one that was only touched. One kept whole isn't
	 * read for this, which may take long: with the size it had, that is left open (false).
	 */
	private async isOther(rec: TreeRecord, stat: Stat): Promise<boolean> {
		return rec.kind === 'note' ? (await textHash(await this.ports.fs.readText(rec.path))) !== rec.hash : stat.size !== rec.size;
	}

	/** Whether a file is to come again, or somebody is asked about its delete. */
	private waitsToGo(rec: TreeRecord): boolean {
		return this.heldDeletes.has(rec.fileId) || this.takingBack.has(rec.fileId);
	}

	/**
	 * Whether another known file got the name of a missing one since the files were found that are looked at now: a pass that sends much, or waits for the
	 * server, takes its time. Read as an edit of the missing one, it would lose itself. It has a look of its own (`tookNames`).
	 */
	private async hasOther(path: string): Promise<boolean> {
		if (this.api.forAgent) return false;
		if (this.nameWaits.has(path)) return true;
		const seen = new Map<string, TreeRecord | undefined>();
		if (!(this.isLeft(path) ? await this.cameTo(path, seen) : (await this.hasLeft(path, seen)) !== undefined)) return false;
		this.vaultEvent(path);
		return true;
	}

	/**
	 * One path: a failure is reported, remembered until a later look at the path succeeds, and the caller goes on.
	 * Returns the error code when it failed. `skipUnchanged`: see `syncPath`.
	 */
	private async look(path: string, skipUnchanged = false): Promise<{ code?: string }> {
		if (this.signedOut) return {};
		if (this.askedStill(path)) await this.endIfBack(path);
		this.progressOf.current = path;
		this.looking.set(path, null);
		this.leaving.release(path);
		this.refusals.delete(path);
		let code: string | undefined;
		let problem: string | null = null;
		try {
			if (this.gone) await this.gone.heard();
			if (isOwnCode(this.ctx, path)) await this.settleOwnCode();
			await this.syncPath(path, skipUnchanged);
			if (this.madeHere.has(path)) await this.lookedAtMadeHere(path);
		} catch (err) {
			if (err instanceof SyncError && err.code === 'forbidden') {
				this.leaving.forbid(path);
				return {};
			}
			// The sign-in was refused meanwhile: said once (`signed-out`), and nothing failed about the file.
			if (this.signedOut) return {};
			// Over the mobile-data limits: not a failure. The disk still differs from the record, so a later pass (on
			// Wi-Fi, or once the hour has room) sends it.
			if (err instanceof WaitingForWifi) return {};
			if (err instanceof ConflictCapError) this.conflictCapped(err);
			code = err instanceof SyncError ? err.code : 'error';
			this.stoppedBy(code);
			this.events.emit('error', { message: err instanceof Error ? err.message : String(err), path });
		} finally {
			if (this.progressOf.current === path) this.progressOf.current = null;
			problem = this.looking.get(path) ?? null;
			this.looking.delete(path);
		}
		if (problem !== null) this.progressOf.failed.set(path, problem);
		else this.clearFailure(path);
		return { code };
	}

	/** A file that was written here was looked at: as it's synced now, it says nothing more who wrote in it. */
	private async lookedAtMadeHere(path: string): Promise<void> {
		const [rec, stat] = [this.tree.get(path), await this.ports.fs.stat(path)];
		if (rec && stat && unchanged(rec, stat)) this.madeHere.isSynced(path);
	}

	/**
	 * The path synced: its failure is over. Unless a server change is set aside for it (a download or removal to
	 * retry): that is still failing, and only its own retry clears it.
	 */
	private clearFailure(path: string): void {
		if (![...this.retryRemote.values()].some((k) => k === path || k === `hidden:${path}`)) this.progressOf.failed.delete(path);
	}

	private status(): void {
		const connected = this.conn.connected;
		const busy = this.busy();
		this.progressOf.settleConflictCap();
		const complete = this.progressOf.complete;
		if (connected && !busy && complete) this.progressOf.lastSynced = (this.ports.clock ?? realClock).now();
		const state = this.progressOf.paused ? 'paused' : !connected ? 'offline' : this.queued || this.waitsForWave() ? 'syncing' : complete ? 'idle' : 'incomplete';
		this.events.emit('status', { state, connected });
	}
}

/** The first bytes of a file, by which most kinds are told apart. */
async function firstBytes(fs: Ports['fs'], path: string): Promise<string> {
	for await (const piece of fs.read(path)) if (piece.length) return [...piece.subarray(0, 8)].join(' ');
	return '';
}

/**
 * Failures worth retrying the whole read for: no answer from the server, its limits, the server itself. Anything
 * else (a locked file, a bug hit by one file) only sets that file aside.
 */
function transient(e: unknown): boolean {
	if (!(e instanceof SyncError)) return false;
	return e.code === 'network' || e.code === 'rate-limited' || e.code === 'server-error' || e.code === 'unauthorized' || e.code === 'agent-ended';
}

/** Whether a `transient` failure may be about the one file asked for. The server's limits and a refused sign-in never are: any other would only meet them too. */
function mayBeItAlone(e: unknown): boolean {
	return e instanceof SyncError && (e.code === 'network' || e.code === 'server-error');
}

/** Somebody waits to change Oxidian's own code (`SyncEngine.changeOwnCode`). */
interface CodeTurn {
	/** The person asked for it: it has its turn between two files, not once sync is through with everything. */
	asked: boolean;
	/** Has it done. Never throws. */
	take(): Promise<void>;
}

/** A file a page moved out of the way for a moment (`stageCrossingMoves`): its id, where it was, where it is. */
interface Staged {
	fileId: string;
	from: string;
	at: string;
}

/** A free-looking name beside `path` for a file moved out of the way for a moment (`stageCrossingMoves`). */
function stagingName(path: string, fileId: string): string {
	const slash = path.lastIndexOf('/');
	const dot = path.lastIndexOf('.');
	const ext = dot > slash ? path.slice(dot) : '';
	return `${path.slice(0, path.length - ext.length)} (moving ${fileId.slice(0, 8)})${ext}`;
}

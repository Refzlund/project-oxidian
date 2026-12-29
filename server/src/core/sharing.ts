import { accessFor, agentSees, attachmentAccess, compileRule, loosest, ruleMatches, type AccessFile, type AgentScope, type CompiledRule, type Rule, type Unanswered } from '@oxidian/access';
import { fileOf, IN_DOUBT, isInDoubt, SHOWS_ANY, withoutDoubt } from '@oxidian/metadata';
import { adminOnly, classifyPath } from '@oxidian/paths';
import { ofNewFiles, type FilterAst, type Place } from '@oxidian/filters';
import { EMPTY_FACTS, LEVEL_ORDER, LIMITS, randomId, stricter, SyncError, type Level, type PathSetting, type StoredRule } from '@oxidian/protocol';
import { AGENT_EDITOR, agentOf, levelFor, type Reader } from './access';
import { WAITING, WAITS, type AgentMade } from './agent-made';
import type { AgentPrivacy } from './agent-privacy';
import { nameOf, type Attachment, type Attachments } from './attachments';
import { EmbedAccess, type EmbedAccessHost, type NowAndSoon } from './embed-access';
import { goesOnShowing, type Files } from './files';
import { KeptClosed } from './kept-closed';
import type { KeyRange } from './key-ranges';
import { LanePlaces, PLACES_MAX } from './lane-places';
import { LastShown } from './last-shown';
import { NEXT, type LeftClosed } from './left-closed';
import type { People } from './people';
import { inFolder } from './folder-state';
import { getFile, handedFrom, OVER, pathKey, type FileRow, type NoteRef } from './rows';
import { counted, isLater, ShownLater } from './shown-later';
import type { Sql } from './sql';
import { UnreadNotes } from './unread-notes';

/** Whether somebody (`a`, `e`: what they have in `access` and `embed_access`) is kept from a file, and doesn't only wait for it. */
const SHUT = `((COALESCE(a.level, 'hidden') = 'hidden' AND COALESCE(a.pending, 'hidden') = 'hidden')
	OR (COALESCE(e.level, 'edit') = 'hidden' AND COALESCE(e.pending, 'hidden') = 'hidden'))`;

interface SettingRow {
	owner: string;
	kind: PathSetting['kind'];
	target: string;
	target_key: string;
	level: PathSetting['level'];
	/** '' for the owner's own; else the removed person it was handed over from. */
	scope: string;
	/** A renamed folder's old mark, kept while the owner still has files there. */
	moving: number;
}

/** The id prefix of the rules made from Sharing-view marks (`setting:folder:Journal`), never a stored rule's. */
const SETTING_RULE = 'setting:';

/**
 * The editor of a change the server made by reading a file again with a newer reader (facts-reread.ts): nobody
 * typed it, and the owner never saw what it reads as. Stricter applies at once; looser is held, as for someone
 * else's change, until the owner shares the file as it is now (`release`).
 * → KEY: a note the older reader read as private may read as not private now (`--- ` as its first line, `...`
 *   closing its frontmatter, `tags: private work`): the owner meant it private, and must be the one to open it.
 */
export const REREAD = Symbol('read again by a newer reader');

/**
 * The editor of a move that no device saw (`CommitOp` `unseen`): its owner moved the file, but Oxidian wasn't there to say what that opens.
 * Stricter applies at once; whoever couldn't see it before is kept from it until they share it, as for someone else's change (left-closed.ts).
 * → KEY: only those. To whoever could, only to read it perhaps, it's a move of its owner's like any other: nothing is shown to them by it.
 * → KEY: only for what is the mover's own. A move of somebody else's file, or one that touches it, is the mover's change as any (`Files.apply`).
 */
export const UNSEEN = Symbol('moved where no device saw it');

/** Who made a change, for `recompute`: a person or an agent (`editorOf`), null for the system, REREAD or UNSEEN. */
export type Editor = string | null | typeof REREAD | typeof UNSEEN;
/** Whoever is invited next, as a person's id: nobody's. */
export const NEWCOMER = '\u0000newcomer';
/** Before the start of a new file that waits (`wait_run`), once somebody else than its owner wrote that a note shows it. (No device's word has it.) */
const BY_OTHERS = '~';
/** The start of sync that a new file is from; null: its device didn't say. */
const startOf = ({ wait_run }: Pick<FileRow, 'wait_run'>): string | null => (wait_run?.startsWith(BY_OTHERS) ? wait_run.slice(BY_OTHERS.length) : wait_run) || null;
const TRUE_AST: FilterAst = { expr: { k: 'lit', v: true }, source: 'true' } as FilterAst;

interface AccessRow {
	file_id: string;
	person_id: string;
	level: Level;
	pending: Level | null;
	loosen_at: number | null;
	held: number;
}

/**
 * Who may see what, stored per file and person in `access` and worked out with the `access` package:
 * - stricter applies at once; looser waits 30 quiet seconds (`loosen_at`, restarted by each edit), and is worked
 *   out again when the wait ends;
 * - a new file is hidden from others for its first hold (`hold_ms`: a note made empty while it's typed, others
 *   about a second, see `Files.holdNew`);
 * - only the owner's own changes (edits, rules, renames) can open a file up. Someone else's edit that would loosen
 *   it leaves it as strict, `held`, until the owner shares it again or their own edit brings it back;
 * - attachments are no more visible than the notes of their owner that embed them, and at most as embed-access.ts has it.
 * Every read of vault data asks `level`, so nothing can skip the check.
 */
export class Sharing implements EmbedAccessHost {
	private readonly cache = new Map<string, (CompiledRule & { from?: string; stored: StoredRule })[]>();
	private readonly settingCache = new Map<string, SettingRow[]>();
	/** What a person's own files being Private means to their agents (agent-privacy.ts). */
	agentPrivacy!: AgentPrivacy;
	/** What an access makes of files that somebody can't see. */
	agentMade!: AgentMade;
	/** What was closed when it went, for when it comes again elsewhere. */
	leftClosed!: LeftClosed;
	/** What someone other than a file's owner would have opened up, for those without a row in `access`. */
	readonly keptClosed: KeptClosed;
	/** What the files in lanes stand for in their bases, which an access goes by too. */
	readonly lanes: LanePlaces;
	/** How far a file that notes embed is open to others at most. */
	readonly embedAccess: EmbedAccess;
	/** What showed attachments before they came. */
	readonly lastShown: LastShown;
	/** Notes that are closed as their properties can't be read. */
	readonly unreadNotes: UnreadNotes;
	/** What is found of files while every note is read again, until that counts. */
	readonly shownLater: ShownLater;
	/** While the files of somebody who is removed go over to an admin: whose they were, and which. */
	private goingOver: { from: string; files: ReadonlySet<string> } | null = null;

	constructor(
		private readonly sql: Sql,
		private readonly files: Files,
		readonly people: People,
		readonly attachments: Attachments,
		private readonly configDir: string,
		readonly now: () => number
	) {
		this.keptClosed = new KeptClosed(sql);
		this.lanes = new LanePlaces(sql, () => attachments.forgetKnown());
		this.embedAccess = new EmbedAccess(sql, this, configDir, now);
		this.lastShown = new LastShown(sql, this, configDir, now);
		this.unreadNotes = new UnreadNotes(sql, this);
		this.shownLater = new ShownLater(sql, this, now);
	}

	/** Rules and marks may have been put back as they were (a transaction undone): read again when asked for. */
	forgetRules(): void {
		this.cache.clear();
		this.settingCache.clear();
	}

	/**
	 * What `reader` may do with a file: personal and own files directly, everyone else's from `access`.
	 * @param copies - asked of the file a lane's copy was taken from (`keptInLane`): the ids of that copy, and of its own copies
	 * @param has - what `access` has of it for them, when that was read already
	 */
	level(reader: Reader, row: Pick<FileRow, 'file_id' | 'scope' | 'owner' | 'path'>, copies: readonly string[] = [], has?: Level): Level {
		const stored =
			row.scope === 'person' || row.owner === reader.person
				? null
				: (has ?? this.sql.all<{ level: Level }>('SELECT level FROM access WHERE file_id = ? AND person_id = ?', row.file_id, reader.person)[0]
						?.level ?? 'hidden');
		const most = stored === null || stored === 'hidden' ? stored : stricter(stored, this.embedAccess.limit(row, reader.person));
		const level = levelFor(reader, row, this.configDir, most);
		if (!reader.agent) return level;
		const own = this.agentLevel(reader.agent, reader.person, row, level);
		return own !== 'hidden' && this.keptInLane(reader, reader.agent, row, copies) ? 'hidden' : own;
	}

	/**
	 * Whether a file in a lane, or a copy that came from one, is kept from an agent for what it stands for (lane-places.ts): the
	 * place in the base, or the file it was taken from. What it made there itself stays with it, wherever that would go in the
	 * base; and what it took, when the original goes elsewhere, as when that is deleted: it's at work on both.
	 * @param copies - see `level`. What a closed lane left can be taken again, so one copy may lead to the next
	 */
	private keptInLane(reader: Reader, agent: AgentScope, row: Pick<FileRow, 'file_id' | 'path'>, copies: readonly string[]): boolean {
		const copy = this.lanes.copyOf(row.file_id);
		if (copy && copy.base_file_id === null) return false;
		if (this.lanes.sees(row.path, agent) === 'hidden') {
			const made = copy ? null : getFile(this.sql, row.file_id);
			return !made || !this.agentPrivacy.isOwnWork(made, agent.agentId);
		}
		if (!copy?.base_file_id || copies.includes(copy.base_file_id) || copy.by_agent === agent.agentId) return false;
		const original = getFile(this.sql, copy.base_file_id);
		return !!original && this.level(reader, original, [...copies, row.file_id]) === 'hidden';
	}

	/**
	 * What one of a person's agents may do with a file, from what the person may (`level`): never more, only in its
	 * workspace's folders, never a personal file, a hidden folder or a file holding logins (`agentSees`). Without its person's
	 * Private files (`includePrivate`) none that they keep Private or only just made either (agent-privacy.ts), and none narrower
	 * than its place (`AgentPrivacy.narrower`). With them it's noted when it gets one (agent-made.ts).
	 */
	private agentLevel(agent: AgentScope, person: string, row: Pick<FileRow, 'file_id' | 'scope' | 'owner' | 'path'>, level: Level): Level {
		if (row.scope !== 'vault' || adminOnly(classifyPath(row.path, { configDir: this.configDir }))) return 'hidden';
		const capped = stricter(level, agentSees(row.path, agent));
		if (capped === 'hidden') return capped;
		// Held back from this one agent, as from a person: a lane's copy of a file it wasn't given (lanes.ts `guard`), or what its
		// owner opened to somebody just now (`AgentPrivacy.waitAlong`).
		if (this.sql.all('SELECT 1 FROM access WHERE file_id = ? AND person_id = ? AND (held = 1 OR loosen_at IS NOT NULL)', row.file_id, AGENT_EDITOR + agent.agentId).length) return 'hidden';
		if (agent.includePrivate) return this.agentMade.gives(row, person, agent.agentId) ? capped : 'hidden';
		return this.agentPrivacy.narrower(row, person, agent.agentId) || this.agentPrivacy.kept(row, person, agent.agentId) ? 'hidden' : capped;
	}

	// ── Who else sees a file, and a new one beside it ──

	/** The people a file is kept from, its owner aside: not those who only wait for it (`pending`), to whom it opens by itself (`isShut`). */
	shutOut({ file_id, owner }: Pick<FileRow, 'file_id' | 'owner'>): string[] {
		const shut = this.sql
			.all<{ person_id: string }>(
				`SELECT p.person_id FROM people p LEFT JOIN access a ON a.person_id = p.person_id AND a.file_id = ?
				 LEFT JOIN embed_access e ON e.person_id = p.person_id AND e.file_id = ?
				 WHERE p.removed = 0 AND p.person_id != ? AND ${SHUT}`,
				file_id,
				file_id,
				owner
			)
			.map((r) => r.person_id);
		if (this.embedAccess.finished()) return shut;
		// Not every file has its limits yet: this one's are worked out as it's asked for.
		const row = getFile(this.sql, file_id);
		return row ? [...shut, ...this.people.others(owner).filter((person) => !shut.includes(person) && this.embedAccess.waitsForIts(row, person))] : shut;
	}

	/** `shutOut` of many files, for who asks of each of them: in one go, once every file has its limits (`EmbedAccess.finished`). */
	shutOutOf(rows: readonly FileRow[]): (row: FileRow) => readonly string[] {
		if (!rows.length || !this.embedAccess.finished()) return (row) => this.shutOut(row);
		const shut = new Map<string, string[]>(rows.map((row) => [row.file_id, []]));
		const found = this.sql.all<{ file_id: string; person_id: string }>(
			`SELECT f.file_id, p.person_id FROM json_each(?) j CROSS JOIN files f ON f.file_id = j.value CROSS JOIN people p
			 LEFT JOIN access a ON a.person_id = p.person_id AND a.file_id = f.file_id
			 LEFT JOIN embed_access e ON e.person_id = p.person_id AND e.file_id = f.file_id
			 WHERE p.removed = 0 AND p.person_id != f.owner AND ${SHUT}`,
			JSON.stringify([...shut.keys()])
		);
		for (const { file_id, person_id } of found) shut.get(file_id)!.push(person_id);
		return (row) => shut.get(row.file_id)!;
	}

	/** All of somebody's files that others are kept from (`shutOut`), or that are held from them: in one go, for who asks of each. */
	shutFiles(owner: string): ReadonlySet<string> {
		return new Set(
			this.sql
				.all<{ file_id: string }>(
					`SELECT DISTINCT f.file_id FROM files f JOIN people p ON p.removed = 0 AND p.person_id != f.owner
					 LEFT JOIN access a ON a.file_id = f.file_id AND a.person_id = p.person_id
					 LEFT JOIN embed_access e ON e.file_id = f.file_id AND e.person_id = p.person_id
					 WHERE f.owner = ? AND f.deleted = 0 AND f.scope = 'vault' AND (a.held = 1
					   OR ${SHUT})`,
					owner
				)
				.map((row) => row.file_id)
		);
	}

	/**
	 * Whether an attachment that somebody is kept from now (`shutOut`) opens to them by itself, once the wait of a new note that shows it is over.
	 * Not one that is held from them until its owner shares it.
	 * @param unshown - what they count to have had of one that no note shows any more
	 */
	isAwaited(row: FileRow, person: string, unshown: Level): boolean {
		return this.afterNotes(person, row, unshown) !== 'hidden' && !this.heldFrom(row.file_id).includes(person);
	}

	/** Whether anybody but its owner doesn't have a file now: they are kept from it, or wait for it. */
	isLacked(row: FileRow): boolean {
		const lacks = this.sql.all(
			`SELECT 1 FROM people p LEFT JOIN access a ON a.person_id = p.person_id AND a.file_id = ?
			 LEFT JOIN embed_access e ON e.person_id = p.person_id AND e.file_id = ?
			 WHERE p.removed = 0 AND p.person_id != ? AND (COALESCE(a.level, 'hidden') = 'hidden' OR COALESCE(e.level, 'edit') = 'hidden') LIMIT 1`,
			row.file_id,
			row.file_id,
			row.owner
		).length;
		return lacks > 0 || (!this.embedAccess.finished() && this.people.others(row.owner).some((person) => this.embedAccess.waitsForIts(row, person)));
	}

	/** Whether anybody but its owner has a file now. */
	isHad(fileId: string): boolean {
		return this.sql.all(
			`SELECT 1 FROM access a LEFT JOIN embed_access e ON e.file_id = a.file_id AND e.person_id = a.person_id
			 WHERE a.file_id = ? AND a.person_id NOT LIKE ? AND a.level != 'hidden' AND COALESCE(e.level, 'edit') != 'hidden' LIMIT 1`,
			fileId,
			AGENT_EDITOR + '%'
		).length > 0;
	}

	/** Whether somebody doesn't have a file, or whoever is invited next wouldn't while nobody else is here, who would by its place and its own words. */
	lackedBySomebody(row: FileRow): boolean {
		const others = this.others(row.owner);
		if (!others.length) return this.opensTo(row) && this.newcomerGets(row) === 'hidden';
		return others.some((person) => this.opensTo(row, person) && this.level({ person, admin: false }, row) === 'hidden');
	}

	/**
	 * What the rules of `owner` make of a new file of theirs at a place, for another person: `kept` from them or `seen` by
	 * them wherever it is there, or `either`, when it depends or can't be told. Their Private marks aren't asked: what one
	 * covers is kept from everyone.
	 */
	newFile(owner: string, person: string, place: Place): 'kept' | 'seen' | 'either' {
		const says = this.rules(owner)
			.filter((rule) => !rule.from && rule.level === 'hidden' && (rule.who === 'everyone' || rule.who.includes(person)))
			.map((rule) => ofNewFiles(rule.ast, place));
		if (says.some((say) => !say.no)) return 'kept';
		return says.some((say) => say.yes) ? 'either' : 'seen';
	}

	/**
	 * Whether a rule of `owner` keeps everyone, also who joins later, from every file of theirs in a folder or below it, whatever it's
	 * called or says of itself: a rule for all that is there, not one that asks for a tag or a name.
	 */
	private keepsAll(owner: string, folder: string): boolean {
		return this.rules(owner).some((rule) => closesAll(rule, folder));
	}

	/** Whether a folder is closed to everybody, also to who joins later, with whatever its person puts in it: by a mark of theirs on it or on one above it, or a rule. */
	isClosedFolder(person: string, folder: string): boolean {
		const inside = `${folder.toLowerCase()}/`;
		return this.pathSettings(person).some((s) => s.kind === 'folder' && s.level === 'hidden' && inside.startsWith(`${s.target.toLowerCase()}/`)) || this.keepsAll(person, folder);
	}

	/**
	 * The folders that close a file to everybody, each as a whole (`isClosedFolder`), when by its place and its own words nothing else keeps
	 * anybody from it: with those open, it is. Null: something else does, or no folder closes it.
	 */
	closingFolders(row: FileRow): string[] | null {
		const marks = this.settingsCovering(row);
		const facts = factsOf(row);
		if ('error' in facts || marks.some((mark) => mark.kind !== 'folder' || mark.level !== 'hidden')) return null;
		const folder = row.path.slice(0, Math.max(0, row.path.lastIndexOf('/')));
		const from = handedFrom(row);
		const rules = this.rules(row.owner).filter((rule) => !rule.from || from.includes(rule.from));
		const others = rules.filter((rule) => !closesAll(rule, folder));
		const file = { path: row.path, owner: row.owner, scope: row.scope, facts };
		if ([NEWCOMER, ...this.others(row.owner)].some((person) => accessFor(person, file, others, null) === 'hidden')) return null;
		const closing = [...marks.map((mark) => mark.target), ...(others.length < rules.length ? [folder] : [])];
		return closing.length ? closing : null;
	}

	/**
	 * Whether a file's place and what it says itself leave it open to somebody, or to whoever is invited next: whatever the notes that
	 * embed it say, or is held back of it. One that can't be read says nothing, but for its being Private (`accessFor`).
	 */
	opensTo(row: FileRow, person = NEWCOMER): boolean {
		return this.byItself(row, person) !== 'hidden';
	}

	private byItself(row: FileRow, person: string): Level {
		if (this.settingsCovering(row).length) return 'hidden';
		const facts = factsOf(row);
		const says = 'error' in facts && !facts.saysPrivate ? EMPTY_FACTS : facts;
		return accessFor(person, { path: row.path, owner: row.owner, scope: row.scope, facts: says }, this.rulesFor(row), null);
	}

	/**
	 * Whether nothing an agent gets can open to anybody by being taken for a new file (`AgentAudience.oneAudience`).
	 * What it gets is as open as its place (`AgentPrivacy.narrower`), so for each other person it is enough that they see all
	 * of its places, or none that it may write in: worked out from the rules, never by looking through its files. Not while
	 * somebody waits for one of them: it had that file before its owner opened it up, and they don't see it yet.
	 */
	oneAudience({ person, agent }: Reader): boolean {
		if (!agent) return false;
		// One with Private files gets what is closed anywhere, so only where all it may write in is closed to everybody. (Elsewhere the
		// server keeps what it makes, agent-made.ts: that its machine asks first is a guard in front of that.)
		if (agent.includePrivate) return agent.folders.every((f) => f.level !== 'edit' || (f.path !== '' && this.isClosedFolder(person, f.path)));
		// (A place inside a folder that is left out is a place all the same: only what is left out below it isn't.)
		const places = agent.folders
			.filter((f) => f.level !== 'hidden')
			.map((f) => ({ level: f.level, under: f.path, without: agent.folders.filter((h) => h.level === 'hidden' && (f.path === '' || inFolder(h.path, f.path))).map((h) => h.path) }));
		const alike = this.people.others(person).every((other) => {
			const says = places.map(({ level, ...place }) => ({ level, new: this.newFile(person, other, place) }));
			return says.every((s) => s.new === 'seen') || says.every((s) => s.level !== 'edit' || s.new === 'kept');
		});
		return alike && !this.agentPrivacy.isAwaited(agent);
	}

	/**
	 * Whether whatever an agent with its person's Private files writes now is closed to everybody else (`AgentSelfNow.closedToOthers`): all it
	 * may write in is, as a whole. What closes a folder covers its person's own files, so not while there is one of somebody else's in it.
	 * → KEY: only one its person sees: of any other the agent would be told by this that it's there.
	 */
	closedToOthers({ person, agent }: Reader): boolean {
		const written = agent?.folders.filter((folder) => folder.level === 'edit') ?? [];
		if (!written.length || !written.every(({ path }) => path !== '' && this.isClosedFolder(person, path))) return false;
		return !written.some(({ path }) => this.othersFilesIn(person, path).some((row) => agentSees(row.path, agent!) === 'edit' && this.level({ person, admin: false }, row) !== 'hidden'));
	}

	/**
	 * @description Of some files, those that a new one an agent makes at `path` could show to somebody, holding what they do
	 *   (`NewFileAnswer`). Everybody, whoever is invited next included, has to have the file, just as the agent's machine knows it, or be
	 *   kept from the new one by the same rules that keep them from the file. One that the agent deleted counts as it was then.
	 * → KEY: not whoever is kept from the new one by another rule or a mark: its owner may open that folder and not the other. And in a lane
	 *   it goes by where it would come in the base as well: it's merged there with nobody asked.
	 * → KEY: in doubt it's shown: another text by now, a file the agent has no business to ask of, or one that somebody only waits for. So
	 *   is one that somebody else deleted: it's not to come back by this.
	 * @param files - `hash`: of what the machine last knew each to hold
	 */
	shownBy(reader: Reader, path: string, files: readonly { fileId: string; hash: string }[]): string[] {
		const { person, agent } = reader;
		// (Where it waits for its person anyway, it shows nobody anything.)
		if (agent && this.agentMade.waits(agent)) return [];
		const places = [path, ...this.lanes.places(path)];
		const everybody = [NEWCOMER, ...this.people.others(person)];
		const isKeptAsWell = (who: string, row: FileRow) => {
			const by = row.owner === person ? this.keepers(person, who, row.path) : [];
			return by.length > 0 && places.length <= PLACES_MAX && places.every((place) => ((there) => by.every((id) => there.includes(id)))(this.keepers(person, who, place)));
		};
		const isHadByAll = ({ fileId, hash }: { fileId: string; hash: string }) => {
			const row = getFile(this.sql, fileId);
			if (!agent || !row || row.scope !== 'vault' || (row.deleted && !this.people.agents.tookAway(agent.agentId, fileId)) || this.level(reader, row) === 'hidden' || this.leftClosed.contentOf(row).hash !== hash) return false;
			// (Of a picture that no note shows, whoever comes later gets neither.)
			return everybody.every((who) => (who === NEWCOMER ? this.opensTo(row) && !this.heldBack(fileId) : this.level({ person: who, admin: false }, row) !== 'hidden') || isKeptAsWell(who, row));
		};
		return files.filter((file) => !isHadByAll(file)).map(({ fileId }) => fileId);
	}

	/** The rules of `owner` that keep somebody from every file of theirs in the folder of a path, whatever it's called or says of itself. */
	private keepers(owner: string, person: string, path: string): string[] {
		const place = { in: path.slice(0, Math.max(0, path.lastIndexOf('/'))) };
		return this.rules(owner)
			.filter((rule) => !rule.from && rule.level === 'hidden' && (rule.who === 'everyone' || rule.who.includes(person)) && !ofNewFiles(rule.ast, place, 'any').no)
			.map((rule) => rule.id);
	}

	/** What a file says a person may do with it, whatever waits or is held of it. `notes`: what they have of the notes that embed it. */
	says(person: string, row: FileRow, notes: (note: NoteRef) => Level): Level {
		return this.levelBy(person, row, 'edit', notes, 'says-nothing');
	}

	/**
	 * What somebody gets of an attachment kept from them now, once the notes that embed it are over their waits; hidden when it
	 * isn't those it waits for. A new note that embeds it is kept from them at first, and the picture with it.
	 */
	private afterNotes(person: string, row: FileRow, had: Level = 'hidden'): Level {
		return this.isNote(row) ? 'hidden' : this.levelBy(person, row, had, (note) => this.hasOf(person, note).after);
	}

	/**
	 * Whether a picture is kept from somebody by nothing but new notes of this agent's own: then it opens with those, and
	 * needn't be held when the agent names it. `via`: the note being written, which doesn't count, as it's what names it.
	 */
	private waitsForOwn(person: string, row: FileRow, agentId: string | null, via?: string): boolean {
		return this.embedders(row).every((note) => {
			const has = this.row(note.file_id, person);
			if (note.file_id === via) return true;
			return !!has && (has.level !== 'hidden' || (agentId !== null && !isShut(has) && this.people.agents.made(agentId, note.file_id)));
		});
	}

	/** Whether a file says it's Private, as its person's agents read it (`AgentPrivacy.saysPrivate`). `agentId` '': none of theirs in particular. */
	keptPrivate(row: FileRow, agentId: string): boolean {
		return this.agentPrivacy.saysPrivate(row, agentId);
	}

	/**
	 * Who may read a file now, or will once a sharing wait ends (a pending looser level): its owner, and everyone
	 * `access` gives more than hidden. A personal file is its owner's alone. Read from the same rows as `level`.
	 */
	readers(row: FileRow): string[] {
		if (row.scope === 'person') return [row.owner];
		const others = this.sql
			.all<{ person_id: string }>(
				`SELECT person_id FROM access a WHERE file_id = ? AND person_id != ? AND (level != 'hidden' OR COALESCE(pending, 'hidden') != 'hidden')
				 AND NOT EXISTS (SELECT 1 FROM embed_access e WHERE e.file_id = a.file_id AND e.person_id = a.person_id AND e.level = 'hidden' AND e.pending IS NULL)`,
				row.file_id,
				row.owner
			)
			.map((r) => r.person_id);
		return [row.owner, ...others];
	}

	// ── Rules ──

	/** Somebody's rules, ready to be asked; `stored`: each as they wrote it. */
	rules(owner: string): (CompiledRule & { from?: string; stored: StoredRule })[] {
		let hit = this.cache.get(owner);
		if (!hit) {
			hit = this.sql
				.all<{ rule_id: string; filter: string; who: string; level: Level; scope: string | null }>('SELECT * FROM rules WHERE owner = ? ORDER BY ord', owner)
				.map((r) => {
					const stored: Rule = { id: r.rule_id, owner, filter: JSON.parse(r.filter), who: JSON.parse(r.who), level: r.level };
					const c = compileRule(stored);
					if (c.ok) return { ...c.rule, from: r.scope ?? undefined, stored: stored as StoredRule };
					// A stored rule that no longer compiles hides what it would have matched: it matches everything. Its owner sees which one, and
					// why, with its filter as text (a group may be nested deeper than an answer can hold).
					const asText = typeof stored.filter === 'string' ? stored.filter : r.filter;
					return { ...stored, level: 'hidden' as Level, ast: TRUE_AST, from: r.scope ?? undefined, stored: { ...stored, filter: asText, unread: c.error } };
				});
			this.cache.set(owner, hit);
		}
		return hit;
	}

	/** The owner's own rules (what the rules editor edits). Rules handed over from removed people aren't listed. */
	listRules(owner: string): StoredRule[] {
		return this.rules(owner)
			.filter((r) => !r.from)
			.map((r) => r.stored);
	}

	/** Replaces an owner's rules, then works out access to their files again (tighter at once, looser after the wait). */
	setRules(owner: string, rules: Omit<Rule, 'owner'>[]): void {
		const compiled = rules.map((r) => compileRule({ ...r, owner, id: r.id || randomId(6) }));
		// (An Oxidian that doesn't know the limits has a sentence for this one.)
		if (compiled.some((c) => !c.ok && c.tooLarge) || rules.reduce((all, rule) => all + JSON.stringify(rule.filter).length, 0) > LIMITS.rulesChars) throw new SyncError('too-large');
		if (compiled.some((c) => !c.ok)) throw new SyncError('bad-request');
		this.sql.tx(() => {
			this.sql.run('DELETE FROM rules WHERE owner = ? AND scope IS NULL', owner);
			compiled.forEach((c, ord) => {
				if (!c.ok) return;
				this.sql.run(
					'INSERT OR REPLACE INTO rules (rule_id, owner, filter, who, level, ord) VALUES (?, ?, ?, ?, ?, ?)',
					c.rule.id,
					owner,
					JSON.stringify(c.rule.filter),
					JSON.stringify(c.rule.who),
					c.rule.level,
					ord
				);
			});
			this.cache.delete(owner);
			this.files.marked(owner);
			const rows = this.sql.all<FileRow>("SELECT * FROM files WHERE owner = ? AND deleted = 0 AND scope = 'vault'", owner);
			this.agentMade.many(rows, () => rows.forEach((row) => this.recompute(row.file_id, owner, false, undefined, false, undefined, true)));
		});
	}

	// ── Sharing-view settings ──

	/** An owner's Private marks from the Sharing view, handed-over ones included (with where they came from). */
	private settingRows(owner: string): SettingRow[] {
		let hit = this.settingCache.get(owner);
		if (!hit) {
			hit = this.sql.all<SettingRow>('SELECT * FROM path_settings WHERE owner = ? ORDER BY kind, target_key', owner);
			this.settingCache.set(owner, hit);
		}
		return hit;
	}

	/**
	 * The owner's own marks, as the Sharing view edits them. Not listed: marks handed over from a removed person
	 * (they cover only that person's former files), and a renamed folder's old mark still covering files whose
	 * renames haven't arrived (see moveFolder).
	 */
	pathSettings(owner: string): PathSetting[] {
		return this.settingRows(owner)
			.filter((s) => !s.scope && !s.moving)
			.map((s) => ({ kind: s.kind, target: s.target, level: s.level }));
	}

	/**
	 * Marks one of the owner's files (by id) or a folder (by path) Private, or clears the mark (`level` null), then
	 * works out access to the owner's files it covers again: tighter at once, looser after the 30-second wait.
	 * A folder mark covers only the owner's own files in it; other people's files there keep their own sharing.
	 */
	setPathSetting(owner: string, kind: PathSetting['kind'], target: string, level: 'hidden' | null): void {
		const resolved = kind === 'file' ? this.ownFile(owner, target) : this.folderTarget(target);
		const key = kind === 'file' ? resolved : resolved.toLowerCase();
		this.sql.tx(() => {
			// Only the owner's own mark: a handed-over one, or a renamed folder's old one, stays until it's empty.
			this.sql.run("DELETE FROM path_settings WHERE owner = ? AND kind = ? AND target_key = ? AND scope = '' AND moving = 0", owner, kind, key);
			if (kind === 'folder') this.leftClosed.marks(owner, resolved, level);
			if (level) {
				// Replaces a renamed folder's old mark on this same place: it's the owner's own mark again.
				this.sql.run('INSERT OR REPLACE INTO path_settings (owner, kind, target, target_key, level) VALUES (?, ?, ?, ?, ?)', owner, kind, resolved, key, level);
			}
			this.files.marked(owner);
			this.settingCache.delete(owner);
			const rows = kind === 'file' ? [getFile(this.sql, resolved)!] : this.ownFilesIn(owner, resolved);
			// (What a Private mark opens, agents wait for by kept-closed.ts.)
			this.agentMade.many(rows, () => this.withoutAgentsWaiting(() => rows.forEach((row) => this.recompute(row.file_id, owner))));
		});
	}

	/**
	 * The owner renamed a folder: their folder marks on it and inside it are copied to the new place, before the
	 * renames of that folder's files (sent in the same commit). The old mark stays, marked `moving`, for as long as
	 * any of the owner's files are still at the old place: a rename that's refused, or a batch that never arrives,
	 * leaves its file private rather than opening it up. It goes once the last one has left (`dropMoved`).
	 * @param device - the one it was renamed on
	 * @param but - folders whose marks stay where they are, and those of all in them
	 */
	moveFolder(owner: string, from: string, to: string, device: string | null, but: readonly string[] = []): void {
		const fromPath = this.folderTarget(from);
		const toPath = this.folderTarget(to);
		const fromKey = fromPath.toLowerCase();
		const stays = (key: string) => but.some((folder) => `${key}/`.startsWith(`${folder.toLowerCase()}/`));
		const moving = this.settingRows(owner).filter((s) => s.kind === 'folder' && !s.moving && (s.target_key === fromKey || s.target_key.startsWith(fromKey + '/')) && !stays(s.target_key));
		for (const s of moving) {
			const target = toPath + s.target.slice(fromPath.length);
			const key = target.toLowerCase();
			if (key === s.target_key) {
				// Only the letter case changed: the same place, so the same mark, spelled anew.
				this.sql.run('UPDATE path_settings SET target = ? WHERE owner = ? AND kind = ? AND target_key = ? AND scope = ?', target, owner, 'folder', key, s.scope);
				continue;
			}
			// A mark already there with the same scope (even an old one left by an earlier rename) becomes this one.
			this.sql.run(
				`INSERT INTO path_settings (owner, kind, target, target_key, level, scope) VALUES (?, ?, ?, ?, ?, ?)
				 ON CONFLICT (owner, kind, target_key, scope) DO UPDATE SET target = excluded.target, level = excluded.level, moving = 0`,
				owner,
				'folder',
				target,
				key,
				s.level,
				s.scope
			);
			this.sql.run('UPDATE path_settings SET moving = 1 WHERE owner = ? AND kind = ? AND target_key = ? AND scope = ?', owner, 'folder', s.target_key, s.scope);
		}
		this.settingCache.delete(owner);
		if (!moving.length) return;
		this.files.marked(owner, device);
		for (const row of this.ownFilesIn(owner, toPath)) this.changed(row.file_id, owner);
		this.dropMoved(owner, device);
	}

	/** Drops a renamed folder's old marks once none of the owner's files are left at the old place. `device`: the one that took the last away. */
	dropMoved(owner: string, device: string | null): void {
		const done = this.settingRows(owner).filter((s) => s.moving && !this.ownFilesIn(owner, s.target).length);
		for (const s of done) this.sql.run('DELETE FROM path_settings WHERE owner = ? AND kind = ? AND target_key = ? AND scope = ?', owner, s.kind, s.target_key, s.scope);
		if (!done.length) return;
		this.settingCache.delete(owner);
		this.files.marked(owner, device);
	}

	/** The owner's marks that cover a file (its own and its folders'), for the Sharing view's "why". */
	settingsCovering(row: Pick<FileRow, 'file_id' | 'owner' | 'path' | 'handed_from'>): PathSetting[] {
		const from = handedFrom(row);
		const path = row.path.toLowerCase();
		return this.settingRows(row.owner)
			.filter((s) => !s.scope || from.includes(s.scope))
			// Two marks on one place (own and handed-over, or old and new during a rename) are one reason.
			.filter((s, i, all) => all.findIndex((o) => o.kind === s.kind && o.target_key === s.target_key) === i)
			.filter((s) => (s.kind === 'file' ? s.target === row.file_id : path.startsWith(s.target_key + '/')))
			.map((s) => ({ kind: s.kind, target: s.target, level: s.level }));
	}

	/** Ids of the owner's own rules whose filter matches a file, whoever they're for (for the Sharing view's "why"). */
	rulesMatching(row: FileRow): string[] {
		const file = { path: row.path, facts: factsOf(row) };
		// (Of a note that can't be read, those that match it whatever its properties say: for the rest, see `UnreadNotes.why`.)
		return this.rulesFor(row)
			.filter((r) => !r.id.startsWith(SETTING_RULE))
			.filter((r) => ruleMatches(r, file))
			.map((r) => r.id);
	}

	private ownFile(owner: string, fileId: string): string {
		const row = getFile(this.sql, fileId);
		if (!row || row.deleted || row.scope !== 'vault') throw new SyncError('not-found');
		// Shared setup (plugins, shared settings) hidden from the others would break their vaults: never marked.
		const config = this.configDir.toLowerCase();
		const lower = row.path.toLowerCase();
		if (row.owner === owner && (lower === config || lower.startsWith(config + '/'))) throw new SyncError('bad-request');
		if (row.owner !== owner) {
			// Someone else's file the caller can't see answers like one that doesn't exist: nothing to learn here.
			const reader = this.people.readerFor(owner);
			throw new SyncError(reader && this.level(reader, row) !== 'hidden' ? 'forbidden' : 'not-found');
		}
		return row.file_id;
	}

	/** A folder path as stored: no trailing slash. Settings and plugins (the config folder) can't be marked. */
	private folderTarget(target: string): string {
		const path = target.replace(/\/+$/, '');
		const lower = path.toLowerCase();
		const config = this.configDir.toLowerCase();
		if (!path || path.startsWith('/') || path.split('/').some((s) => s === '' || s === '.' || s === '..')) throw new SyncError('bad-request');
		if (lower === config || lower.startsWith(config + '/')) throw new SyncError('bad-request');
		return path;
	}

	/**
	 * The owner's files anywhere under a folder. Matched on `path_key` (lower-cased by JavaScript, as marks are):
	 * SQLite's own `lower()` and `LIKE` fold only ASCII, so `Økonomi` would never match `økonomi`.
	 */
	ownFilesIn(owner: string, folder: string, limit = -1): FileRow[] {
		const prefix = pathKey(folder, 'vault', owner) + '/';
		// Every key starting with `prefix`: from it up to the same text with its last character ('/') raised by one.
		return this.ownFilesFrom(owner, { start: prefix, end: prefix.slice(0, -1) + '0' }, limit);
	}

	/** The owner's files in a part of the files table. */
	ownFilesFrom(owner: string, { start, end }: KeyRange, limit = -1): FileRow[] {
		return this.sql.all<FileRow>("SELECT * FROM files WHERE owner = ? AND deleted = 0 AND scope = 'vault' AND path_key >= ? AND path_key < ? LIMIT ?", owner, start, end, limit);
	}

	/** The live files of others anywhere under a folder. */
	private othersFilesIn(person: string, folder: string): FileRow[] {
		const prefix = pathKey(folder, 'vault', '') + '/';
		return this.sql.all<FileRow>("SELECT * FROM files WHERE owner != ? AND deleted = 0 AND scope = 'vault' AND path_key >= ? AND path_key < ?", person, prefix, prefix.slice(0, -1) + '0');
	}

	// ── Working access out ──

	/**
	 * A file, or what goes by its place, changed: who sees it is worked out again (`recompute`), and what an access has of it is noted when
	 * that closed it (`AgentMade.closes`).
	 */
	changed(fileId: string, editor: Editor, created = false, was?: string, making = false): string[] {
		const tightened = this.recompute(fileId, editor, created, was, making);
		this.lastShown.workedOut(fileId);
		if (was !== undefined) this.movedInWait(fileId, editor);
		// (Nobody has a new one yet.)
		if (!created) {
			if (was !== undefined) this.agentMade.movedOn(fileId, was);
			this.agentMade.closes(() => [fileId]);
		}
		return tightened;
	}

	/**
	 * Works out every other person's access to a file after something about it changed. `editor` is who made the
	 * change (null: the system, such as a hand-over; REREAD: the file read again by a newer reader).
	 * `created`: a new file, held from others at first. `was`: where it was before the move that asks for this. `making`: the
	 * editor is making this file right now. `via`: the note whose change asks for this, of a picture. `anew`: its owner's rules, or its
	 * place among them, are new to it (`accessFor`). Returns the people whose access got stricter.
	 */
	recompute(fileId: string, editor: Editor, created = false, was?: string, making = false, via?: string, anew = was !== undefined || this.goingOver !== null): string[] {
		const row = getFile(this.sql, fileId);
		if (!row || row.deleted || row.scope === 'person') return [];
		const agentId = agentOf(editor);
		if (created) {
			this.sql.run('UPDATE files SET created = ? WHERE file_id = ?', this.now(), fileId);
			this.shownLater.came(row);
			if (this.lastShown.made(row)) row.embedded_ever = 1;
			this.agentPrivacy.made(row, editor);
			// (Before anybody has a row for it below: each starts held.)
			if (agentId !== null) this.agentMade.keep(row, agentId);
			else if (editor === row.owner) this.agentMade.keepCopy(row);
			this.leftClosed.keep(row);
		}
		// Its owner's change (a rename, a move into a folder) to a new file still in its first hold: the hold starts
		// again, as for typing (`typed`), so typing after it still restarts it.
		// → GOTCHA: pushing `loosen_at` alone (below) left `created` behind: the next edit found the hold over and
		//   didn't restart it, and the note went out mid-typing.
		else if (editor !== null && editor === row.owner) this.typed(row, editor);
		// (Before what is held of it is looked at.)
		if (!created) this.agentMade.opens(row);
		// What someone else once opened up stays closed on the file itself (kept-closed.ts), whoever's change this is: the
		// system's own too, as when the wait of an agent's new note that embeds this picture ends (`tick`).
		const keptClosed = this.keptItself(fileId);
		const byOther = editor !== null && editor !== row.owner;
		// What an agent made itself was kept from nobody at first. Its person may have closed it since: see `waitsForOwn`.
		const itsMaker = making || (agentId !== null && this.people.agents.made(agentId, fileId));
		// → GOTCHA: a note's change comes by more pictures than it names (`recomputeAttachments`), so somebody else's note asks about ones it has nothing to
		//   do with. Those stay as they are: held, a picture its person is just pasting would never open by itself.
		const names = via === undefined || !byOther || this.embedders(row).some((note) => note.file_id === via);
		const tightened: string[] = [];
		const naming = this.isNote(row) ? null : this.embedAccess.naming(row);
		for (const person of this.others(row.owner)) {
			const prev = this.row(fileId, person);
			const target = this.target(person, row, prev?.level ?? null, anew);
			// Before the rest, so that nobody is told of a file they don't get after all.
			const had = prev?.level ?? 'hidden';
			if (naming) this.embedAccess.settle(row, person, { now: had, soon: loosest([target, had, prev?.pending ?? 'hidden']) }, editor, { joins: !prev, via, maker: itsMaker && agentId !== null ? agentId : undefined, was, naming });
			if (!prev) {
				// Someone else's change is held back on this file, or a reread would open it (no row reads as
				// hidden): a newcomer starts held too, never looser.
				// (A new one, from those alone who may not get it by itself: left-closed.ts.)
				if ((created ? (this.leftClosed.waits(fileId, person) ?? this.heldBack(fileId)) : this.heldBack(fileId)) || (editor === REREAD && target !== 'hidden')) {
					this.change(fileId, person, 'hidden', null, null, 1);
					continue;
				}
				if (created) this.write(fileId, person, 'hidden', target === 'hidden' ? null : target, target === 'hidden' ? null : this.now() + this.holdOf(row), 0);
				else if (target !== 'hidden' && this.waiting(fileId)) {
					// Still waiting for its device's live edits: held like everyone else, until `marked`.
					this.change(fileId, person, 'hidden', target, this.now() + this.holdOf(row), 0);
				} else {
					this.change(fileId, person, target, null, null, 0);
					if (target !== 'hidden') this.tellOf(person, row, true);
				}
				continue;
			}
			// Waiting for a note that embeds it: said on the row, as for any wait, or it would read as closed to them.
			const after = target === 'hidden' && (prev.level !== 'hidden' || prev.pending) ? this.afterNotes(person, row) : 'hidden';
			const awaited = after === 'hidden' ? null : after;
			if (LEVEL_ORDER[target] < LEVEL_ORDER[prev.level]) {
				this.change(fileId, person, target, awaited, null, 0);
				// A file moved out of their sight left the place they knew: where it is now isn't theirs to know.
				if (target === 'hidden') this.tellOf(person, row, false, was);
				tightened.push(person);
			} else if (target === prev.level) {
				// Whether it's as closed as before only until a new note that embeds it opens.
				const byNote = target === 'hidden' && this.afterNotes(person, row) !== 'hidden';
				if (prev.held) {
					// Back to what it is: no hold left. While a note's wait is all that closes it, the hold is what will.
					if (!byNote) this.change(fileId, person, prev.level, null, null, 0);
				} else if (prev.pending && (!awaited || prev.loosen_at !== null)) {
					// Nor a wait, but for that note's, which goes by the note and not by a time.
					this.change(fileId, person, prev.level, awaited, null, 0);
					if (!awaited && prev.level === 'hidden' && row.embedded_ever) this.lastShown.stays(row);
				} else if (byOther && byNote && names && !((prev.pending || itsMaker) && this.waitsForOwn(person, row, agentId, via))) {
					// Someone else put a picture they are kept from in a new note: open by that once the note is, by nobody's change
					// then (`tick`). Held now, as putting it in an open one is. So is one that waits for its owner's note, which may
					// close it still.
					this.change(fileId, person, 'hidden', null, null, 1);
				} else if (target === 'hidden' && row.embedded_ever && this.newFileHeld(row)) this.lastShown.stays(row, true);
			} else if (prev.held) {
				// Someone else's change once tried to open this up; it stays as strict until the owner says so.
			} else if (keptClosed && this.leftClosed.waits(fileId, person) !== false) {
				this.change(fileId, person, prev.level, null, null, 1);
			} else if (editor === row.owner || editor === null || (editor === UNSEEN && prev.level !== 'hidden')) {
				// A new file still in its first hold waits that hold again (typing into a note made empty); any other
				// opening up by its owner, 30 quiet seconds.
				this.change(fileId, person, prev.level, target, this.now() + (this.newFileHeld(row) ? this.holdOf(row) : LIMITS.loosenQuietMs), 0);
			} else if (prev.pending && !(byOther && prev.loosen_at === null && !this.waiting(fileId) && !this.waitsForOwn(person, row, agentId, via))) {
				// Someone else's change (or a reread) during the owner's wait: the wait stands, and it never ends
				// looser than the owner's own change asked for (see tick). Not the wait for a note that embeds it (no time, and no
				// device it waits for), unless that is the agent's own: its owner's may close it still, so what opens it by another is held.
				// After a move of its owner's that no device saw, it ends as open as the new place is: they were to have the file by then.
				if (editor === UNSEEN) this.change(fileId, person, prev.level, target, prev.loosen_at, 0);
			} else {
				// Someone else's change, or a reread: held until the owner shares it as it is now.
				this.change(fileId, person, prev.level, null, null, 1);
			}
		}
		if (row.kind === 'note') this.recomputeAttachments(row, editor);
		else if (this.isNote(row)) this.embedAccess.noteChanged(row, editor);
		this.unreadNotes.look(row);
		return tightened;
	}

	/**
	 * Works out a newly invited person's access to every file at once. Files still in their first hold are
	 * held from the newcomer too, until the same moment.
	 */
	addPerson(person: string): void {
		const now = this.now();
		const rows = this.sql.all<FileRow>("SELECT * FROM files WHERE deleted = 0 AND scope = 'vault' AND owner != ?", person);
		// Notes first: an attachment's level follows what the newcomer has of the notes embedding it.
		rows.sort((a, b) => Number(!this.isNote(a)) - Number(!this.isNote(b)));
		for (const row of rows) {
			if (this.row(row.file_id, person)) continue;
			// Held back from everyone already here (someone else's change would open it): held from the newcomer too.
			if (this.heldBack(row.file_id)) {
				this.write(row.file_id, person, 'hidden', null, null, 1);
				continue;
			}
			const target = this.target(person, row, null);
			if (!this.isNote(row)) this.embedAccess.settle(row, person, { now: 'hidden', soon: target }, null, { joins: true });
			const holdEnds = row.created + this.holdOf(row);
			// In its first hold, or still waiting for its device's live edits (then `write` leaves the timer to
			// `marked`): held from the newcomer too.
			if (this.newFileHeld(row) && target !== 'hidden') this.write(row.file_id, person, 'hidden', target, Math.max(holdEnds, now + 1), 0);
			else this.write(row.file_id, person, target, null, null, 0);
			if (target === 'hidden') this.agentMade.closes(() => [row.file_id]);
			this.unreadNotes.look(row);
		}
	}

	/**
	 * @description Files go over from somebody who is removed to an admin, and who sees them is worked out again. How open
	 *   the admin's own files are stays the admin's choice: what these notes embed of them is left as it is until then.
	 */
	handOver(from: string, files: readonly string[]): void {
		this.goingOver = { from, files: new Set(files) };
		try {
			for (const id of files) this.changed(id, null);
		} finally {
			this.goingOver = null;
		}
	}

	/** Whose change a note makes to a file it embeds, when the note is worked out again for `editor`'s. */
	changerOf(fileId: string, editor: Editor): Editor {
		return this.goingOver && !this.goingOver.files.has(fileId) ? this.goingOver.from : editor;
	}

	/**
	 * A removed person's rules go to the admin who took over their files, but keep covering only those files
	 * (`scope`), so the admin's own sharing doesn't change, and saving the admin's rules leaves them alone.
	 */
	handOverRules(from: string, to: string): void {
		const last = this.sql.all<{ n: number | null }>('SELECT MAX(ord) AS n FROM rules WHERE owner = ?', to)[0]?.n ?? -1;
		this.sql.run('UPDATE rules SET owner = ?, ord = ord + ?, scope = COALESCE(scope, ?) WHERE owner = ?', to, last + 1, from, from);
		// Sharing-view marks go the same way. One the admin already has covers the handed-over files too.
		// Each keeps its scope (an own mark gets the removed person's): only a mark identical in every part is dropped.
		this.sql.run("UPDATE OR IGNORE path_settings SET owner = ?, scope = CASE WHEN scope = '' THEN ? ELSE scope END WHERE owner = ?", to, from, from);
		this.sql.run('DELETE FROM path_settings WHERE owner = ?', from);
		this.settingCache.delete(from);
		this.settingCache.delete(to);
		this.cache.delete(from);
		this.cache.delete(to);
		this.files.marked(to);
	}

	/**
	 * The owner's "Share as it is now": clears what someone else's change held back, and stops waiting for a
	 * device's live edits that may never come (a lost phone).
	 */
	release(fileId: string, owner: string): void {
		const row = getFile(this.sql, fileId);
		if (!row || row.owner !== owner) throw new SyncError('forbidden');
		// Its agents it was held from, or that waited for it, may not see Private files either way: told here, whatever `telling` finds.
		for (const { person_id } of this.sql.all<{ person_id: string }>("SELECT person_id FROM access WHERE file_id = ? AND person_id LIKE ?", fileId, AGENT_EDITOR + '%'))
			this.files.rescope(person_id.slice(AGENT_EDITOR.length));
		// As nobody's change: what its owner shares themselves is open at once, the pictures in it too, where an edit that opens
		// them waits.
		const shows = this.agentPrivacy.picturesOf(row, owner);
		const { along, stay } = this.agentMade.shared(row, shows);
		this.agentPrivacy.telling([fileId, ...shows], null, () =>
			this.withoutAgentsWaiting(() => {
				// (One that isn't Private is only kept from people: accesses that have it go on having it.)
				stay.forEach((file) => this.waitForShare(file, this.agentPrivacy.saysPrivate(file, '') ? WAITS : { ...WAITS, says: null }));
				this.sql.run('DELETE FROM access WHERE file_id = ? AND person_id LIKE ?', fileId, AGENT_EDITOR + '%');
				for (const file of [row, ...along]) {
					this.agentMade.decided(file.file_id);
					this.sql.run('UPDATE access SET held = 0 WHERE file_id = ?', file.file_id);
					this.embedAccess.release(file);
					this.keptClosed.set(file.file_id, null);
				}
				this.lanes.shared(row);
				this.leftClosed.shared(fileId);
				this.lastShown.shared(fileId);
				this.sql.run('UPDATE files SET wait_device = NULL, wait_mark = NULL, wait_run = NULL WHERE file_id = ?', fileId);
				if (row.wait_mark === OVER) this.agentPrivacy.awaits(row);
				this.changed(fileId, owner);
				this.openUnshown(row);
			})
		);
	}

	/** Whoever doesn't have a file now doesn't get it until its owner shares it, whoever is invited later neither. */
	waitForShare({ file_id }: Pick<FileRow, 'file_id'>, kept = WAITS): void {
		// (Where somebody has it, that it's held from another is what keeps it from who comes later: `heldBack`.)
		if (!this.isHad(file_id)) this.keptClosed.set(file_id, kept);
		this.sql.run("UPDATE access SET pending = NULL, loosen_at = NULL, held = 1 WHERE file_id = ? AND level = 'hidden' AND person_id NOT LIKE ?", file_id, AGENT_EDITOR + '%');
	}

	/** Nothing is held of a file any more: from here on it goes by its place and its own words. To be worked out again by whoever asks. */
	waitNoMore(fileId: string): void {
		this.sql.run('UPDATE access SET held = 0 WHERE file_id = ?', fileId);
		this.keptClosed.set(fileId, null);
	}

	/** A new file that nobody has yet isn't to open to these people before its owner shares it (`LeftClosed.settle`). */
	closeTo(row: FileRow, people: readonly string[]): void {
		this.agentPrivacy.telling([row.file_id, ...this.agentPrivacy.picturesOf(row, null)], null, () => {
			this.leftClosed.keep(row);
			for (const person of this.others(row.owner)) if (people.includes(person)) this.change(row.file_id, person, 'hidden', null, null, 1);
			if (this.isNote(row)) this.recomputeAttachments(row, null);
		});
	}

	/** The people a file is held from until its owner shares it, and `NEXT` when whoever is invited next wouldn't get it. */
	heldFrom(fileId: string): string[] {
		const held = this.sql.all<{ person_id: string }>('SELECT person_id FROM access WHERE file_id = ? AND held = 1 AND person_id NOT LIKE ?', fileId, AGENT_EDITOR + '%');
		return [...(this.keptItself(fileId) ? [NEXT] : []), ...held.map((row) => row.person_id)];
	}

	/**
	 * Its owner shares an attachment that no note shows, or only notes that wait themselves: it goes by the rules alone, and at once. The
	 * next note that embeds anything makes every such file keep what it has (`levelBy`), so there must be something to keep.
	 */
	private openUnshown(row: FileRow): void {
		if (this.isNote(row) || this.embedders(row).some((note) => !this.agentMade.isWaiting(note.file_id))) return;
		for (const person of this.others(row.owner)) {
			const level = this.byItself(row, person);
			if (LEVEL_ORDER[level] <= LEVEL_ORDER[this.row(row.file_id, person)?.level ?? 'hidden']) continue;
			this.change(row.file_id, person, level, null, null, 0);
			this.tellOf(person, row, true);
		}
	}

	/** While `tick` goes on: the log's entries that say somebody has a file from now on, first and last, by person and file. */
	private told: Map<string, [first: number, last: number]> | null = null;

	/**
	 * Opens up what's due. Each is worked out again from the file as it is now. Returns how many opened.
	 * → KEY: people are told, and views look, once the round is done: of what is so then. Nothing is read or sent before that, as all of it
	 *   is one call without a wait in it.
	 */
	tick(): number {
		const failed: unknown[] = [];
		const opened = this.files.through(() => {
			this.told = new Map();
			try {
				return this.openDue();
			} catch (error) {
				// Each one due is written by itself: what was done before this one is news all the same.
				failed.push(error);
				return 0;
			} finally {
				this.told = null;
			}
		});
		if (failed.length) throw failed[0];
		return opened;
	}

	private openDue(): number {
		// First: what is worked out again below would start its wait anew.
		let opened = this.embedAccess.tick();
		const due = this.sql.all<AccessRow>('SELECT * FROM access WHERE loosen_at IS NOT NULL AND loosen_at <= ?', this.now());
		for (const a of due) {
			this.sql.tx(() => {
				if (a.person_id.startsWith(AGENT_EDITOR)) return this.agentPrivacy.waited(a.file_id, a.person_id);
				const row = getFile(this.sql, a.file_id);
				if (!row || row.deleted) {
					this.change(a.file_id, a.person_id, a.level, null, null, 0);
					return;
				}
				// Worked out again now: the file may have changed during the wait, either way.
				// Never looser than the owner's change asked for, whatever others did during the wait.
				const fresh = this.target(a.person_id, row, a.level);
				const target = a.pending && LEVEL_ORDER[a.pending] < LEVEL_ORDER[fresh] ? a.pending : fresh;
				const after = target === 'hidden' ? this.afterNotes(a.person_id, row) : 'hidden';
				if (!this.isNote(row)) this.embedAccess.settle(row, a.person_id, { now: a.level, soon: loosest([target, a.level]) }, null);
				this.change(a.file_id, a.person_id, target, after === 'hidden' ? null : after, null, 0);
				if (target === 'hidden' && a.level !== 'hidden') this.tellOf(a.person_id, row, false);
				if (a.level === 'hidden' && target !== 'hidden') {
					this.tellOf(a.person_id, row, true);
					opened++;
				}
				if (row.kind === 'note') this.recomputeAttachments(row, null);
				else if (this.isNote(row)) this.embedAccess.noteChanged(row, null);
			});
		}
		return opened;
	}

	/**
	 * A device's live edits up to `mark` have arrived: its new files waiting for them (an attachment, for any mark
	 * after its commit) start their hold now (worked out again when it ends, so the embeds that just arrived count).
	 * → KEY: an attachment from another start of that device than the mark is from goes only once a note of its owner's surely shows it: nothing
	 *   else says by then which note it belongs to.
	 * @param run - the start that it's from (`MarkRequest.run`); null: it doesn't say, as an older device and an agent's machine
	 * @param caughtUp - what the device's folder holds has gone up: an attachment that nothing shows by now is left to its owner
	 */
	marked(device: string, mark: number, run: string | null = null, caughtUp = false): void {
		for (const row of this.sql.all<FileRow>('SELECT * FROM files WHERE wait_device = ? AND wait_mark <= ?', device, Math.min(mark, OVER - 1))) {
			if (startOf(row) === run || !this.goesByNotes(row)) this.letGo(row);
			else if (this.isShownByOwner(row)) this.goesByItsNote(row);
			else if (caughtUp) this.isLeft(row);
		}
	}

	/**
	 * Whether what a device sends as it goes on says whom a new file is for: the text that shows it may still be on its way. A note says that
	 * itself, and what all devices share of Obsidian's settings goes by none.
	 */
	private goesByNotes(row: FileRow): boolean {
		return !row.deleted && !this.isNote(row) && !adminOnly(classifyPath(row.path, { configDir: this.configDir }));
	}

	/** Whether a note of its owner's surely shows a file that waits, and not only since somebody else wrote that there. */
	private isShownByOwner(row: FileRow): boolean {
		return !row.wait_run?.startsWith(BY_OTHERS) && this.embedAccess.naming(row).sure.length > 0;
	}

	/** One that waits goes as a note shows it: from here on it's as open as its notes are, and stays as it is once they let go of it. */
	private goesByItsNote(row: FileRow): void {
		this.shown(row.file_id);
		this.letGo(row);
	}

	/** A new file waits for its device no more: its hold starts now. */
	private letGo(row: FileRow): void {
		const now = this.now();
		this.sql.run('UPDATE files SET wait_device = NULL, wait_mark = NULL, wait_run = NULL, created = ? WHERE file_id = ?', now, row.file_id);
		this.sql.run('UPDATE access SET loosen_at = ? WHERE file_id = ? AND pending IS NOT NULL AND loosen_at IS NULL', now + this.holdOf(row), row.file_id);
		if (row.wait_mark === OVER) this.agentPrivacy.awaits(row);
		this.lastShown.arrived(row.file_id);
	}

	/** Its device has started anew, and nothing it sent says which note a new file belongs to: that is for its owner now, who is told of it. */
	private isLeft(row: FileRow): void {
		this.sql.run('UPDATE files SET wait_mark = ?, wait_run = ? WHERE file_id = ?', OVER, row.wait_run?.startsWith(BY_OTHERS) ? BY_OTHERS : null, row.file_id);
		this.agentPrivacy.awaitsNoMore(row.file_id);
		this.lastShown.left(row);
	}

	/**
	 * A note names other files from now on. One that was left waiting (`isLeft`) goes, once its owner shows it: what somebody else
	 * writes into the note while the file waits doesn't count as that (`isShownByOwner`).
	 */
	private namesMore(note: FileRow, targets: readonly string[], editor: Editor): void {
		const names = targets.filter((target) => !isInDoubt(target) && !isLater(target) && target !== SHOWS_ANY).map(nameOf);
		if (!names.length) return;
		for (const { id } of this.attachments.named(names, note.owner)) {
			const row = getFile(this.sql, id);
			if (!row?.wait_device) continue;
			const { sure } = this.embedAccess.naming(row);
			if (editor !== note.owner) {
				if (!row.wait_run?.startsWith(BY_OTHERS) && sure.every(({ file_id }) => file_id === note.file_id))
					this.sql.run('UPDATE files SET wait_run = ? WHERE file_id = ?', BY_OTHERS + (row.wait_run ?? ''), id);
			} else if (!sure.length) continue;
			else if (row.wait_mark === OVER) this.goesByItsNote(row);
			else if (row.wait_run?.startsWith(BY_OTHERS)) this.sql.run('UPDATE files SET wait_run = ? WHERE file_id = ?', startOf(row), id);
		}
	}

	/** A file was moved: one that was left waiting may have the name by now that a note of its owner's shows. */
	private movedInWait(fileId: string, editor: Editor): void {
		const row = getFile(this.sql, fileId);
		if (row?.wait_mark === OVER && editor === row.owner && this.isShownByOwner(row)) this.goesByItsNote(row);
	}

	/** Whether files of a device wait for its next mark (`welcome.owed`). */
	waitsForMark(device: string): boolean {
		return this.sql.all('SELECT 1 FROM files WHERE wait_device = ? AND wait_mark < ? LIMIT 1', device, OVER).length > 0;
	}

	/**
	 * An editor of `person`'s closed a note: a new note of theirs in its first hold is shared now (worked out again
	 * as it is). Never before its device's edits up to its marker have arrived. Returns whether one was.
	 */
	closed(fileId: string, person: string): boolean {
		const row = getFile(this.sql, fileId);
		// Still waiting for its device's edits: those may be its own typing, so a close never skips that wait.
		// → NOTE: the one guard for it here. Rows waiting have no `loosen_at` yet (`write`), but the queries below
		//   don't lean on that: a second guard over one hazard would leave neither one testable.
		if (!row || row.deleted || row.owner !== person || row.wait_device || !this.newFileHeld(row)) return false;
		const waiting = this.sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM access WHERE file_id = ? AND pending IS NOT NULL', fileId)[0].n;
		if (!waiting) return false;
		const now = this.now();
		// Its first hold is over, as if made that long ago (someone invited now isn't held from it either).
		this.sql.run('UPDATE files SET created = ? WHERE file_id = ?', now - this.holdOf(row), fileId);
		this.sql.run('UPDATE access SET loosen_at = ? WHERE file_id = ? AND pending IS NOT NULL', now, fileId);
		return true;
	}

	// ── A PDF's second annotations note, that would go into its first (pdf-note-joins.ts) ──

	/**
	 * Whether what is in a second note (`from`) may stand in the first (`into`), whose owner alone decides about it from then on. So of
	 * somebody else's, everybody must get the second as their own; of the same person's, whoever has the first, gets it in time or by
	 * "Share now", or is invited next, must get as much of the second. `from`: the second where it is, and in every other place it has a
	 * claim to. `waits`: who would wait for it there (`LeftClosed.wouldWait`). With anybody it stays by itself: "Share now" is about it alone.
	 */
	mayStandIn(from: readonly FileRow[], into: FileRow, waits: readonly string[]): boolean {
		if (waits.length) return false;
		const has = (person: string): Level => {
			if (person === into.owner) return 'edit';
			const now = this.row(into.file_id, person);
			return loosest([this.byItself(into, person), now?.level ?? 'hidden', now?.pending ?? 'hidden']);
		};
		const needs = (row: FileRow, person: string): Level => (row.owner === into.owner ? has(person) : 'edit');
		return from.every((row) => !('error' in factsOf(row)) && [NEWCOMER, ...this.people.others(row.owner)].every((person) => LEVEL_ORDER[this.byItself(row, person)] >= LEVEL_ORDER[needs(row, person)]));
	}

	/** Whether everybody, and whoever is invited next, has a note just as before once it holds other words: with these facts of its (notes.ts `factsOf`). */
	staysWithAll(row: FileRow, facts: string): boolean {
		return [NEWCOMER, ...this.people.others(row.owner)].every((person) => this.byItself({ ...row, facts }, person) === this.byItself(row, person));
	}

	/** Whether nothing but the short first hold of a new file keeps somebody from writing in it. Not the longer one, of a file that may be a closed one (`Files.holdNew`). */
	opensSoon(person: string, row: FileRow): boolean {
		const access = this.row(row.file_id, person);
		return access?.level === 'hidden' && access.pending === 'edit' && access.loosen_at !== null && this.newFileHeld(row) && this.holdOf(row) <= LIMITS.newFileHoldMs;
	}

	/** Its first hold is over (`opensSoon`). */
	openNow(row: FileRow): void {
		this.sql.run('UPDATE files SET hold_ms = 0 WHERE file_id = ?', row.file_id);
		this.sql.run('UPDATE access SET loosen_at = ? WHERE file_id = ? AND loosen_at IS NOT NULL', this.now(), row.file_id);
		this.tick();
	}

	/**
	 * Its owner edited a new file still in its first hold: the hold starts again from now, so a note made empty is
	 * held while it's typed, whatever the typing changes (its facts may stay as they were). Who may then see it is
	 * worked out again when the hold ends (`tick`). One still waiting for its device's edits starts its hold when
	 * they arrive (`marked`).
	 */
	typed(row: Pick<FileRow, 'file_id' | 'owner' | 'scope' | 'created' | 'wait_device' | 'hold_ms'>, person: string): void {
		if (row.owner !== person || row.scope !== 'vault' || row.wait_device || !this.newFileHeld(row)) return;
		const now = this.now();
		const ends = now + this.holdOf(row);
		this.sql.run('UPDATE files SET created = ? WHERE file_id = ?', now, row.file_id);
		this.sql.run('UPDATE access SET loosen_at = ? WHERE file_id = ? AND pending IS NOT NULL AND loosen_at IS NOT NULL AND loosen_at < ?', ends, row.file_id, ends);
	}

	/** How long a new file is held from others after its owner's last edit (see `Files.holdNew`). */
	private holdOf(row: Pick<FileRow, 'hold_ms'>): number {
		return row.hold_ms ?? LIMITS.holdMs;
	}

	/**
	 * An owner's files that others don't get yet for a reason only the owner can end with "Share now", so none that a mark covers:
	 * - `waiting`: new, waiting for a device's live edits (the commit marker) that haven't arrived. `unclear`: that device has started anew
	 *   since, and it couldn't be told which note it belongs to (`isLeft`): listed where somebody would get it by its place;
	 * - `held`: someone else's change would open it up;
	 * - `agent-made`: an access that was given files others can't see made it (agent-made.ts), and which;
	 * - `was-closed`: somebody couldn't see it where it was before, and no device saw it move, or the one that did hadn't heard of all that closes it (left-closed.ts, `Files.asKnown`).
	 * `embedded`: an attachment no note of the owner's embeds (sharing it then follows the rules alone).
	 * `unshown`: a `held` one began to wait as no note of the owner's embedded it (last-shown.ts). By now one may (`embedded`).
	 * `like`: the file of the owner's that a `was-closed` one may be a copy of. For the owner alone.
	 */
	heldFiles(owner: string): { fileId: string; path: string; reason: 'waiting' | 'held' | 'agent-made' | 'was-closed'; agent?: { agentId: string; name: string }; device: string | null; embedded: boolean; like?: string; unshown?: true; unclear?: true }[] {
		const makers = this.waitingMade(owner);
		const wasClosed = this.leftClosed.waiting(owner);
		const lastShown = this.lastShown.waiting(owner);
		const rows = this.sql.all<FileRow & { device_name: string | null; held_itself: number }>(
			`SELECT f.*, COALESCE(d.name, m.name) AS device_name,
			   (f.wait_device IS NOT NULL OR EXISTS (SELECT 1 FROM access a WHERE a.file_id = f.file_id AND a.held = 1)
			     OR EXISTS (SELECT 1 FROM kept_closed k WHERE k.file_id = f.file_id AND ((k.says IS NOT NULL AND k.until IS NULL) OR (k.level IS NOT NULL AND k.by_notes = 0)))) AS held_itself
			 FROM files f LEFT JOIN devices d ON d.device_id = f.wait_device
			 LEFT JOIN agent_machines m ON m.device_id = f.wait_device
			 WHERE f.owner = ? AND f.deleted = 0 AND f.scope = 'vault'
			   AND (held_itself OR f.file_id IN (SELECT value FROM json_each(?)) OR EXISTS (SELECT 1 FROM embed_access e WHERE e.file_id = f.file_id AND e.held = 1)
			     OR EXISTS (SELECT 1 FROM kept_closed k WHERE k.file_id = f.file_id AND k.by_notes = 1))
			 ORDER BY f.path`,
			owner,
			JSON.stringify([...lastShown])
		);
		// Held from somebody, or from whoever is invited next, only by the notes that embed it (embed-access.ts).
		const offered = (row: FileRow) =>
			this.people.others(owner).some((person) => this.embedAccess.offers(row, person)) ||
			(!!this.keptClosed.of(row.file_id)?.byNotes && this.embedAccess.naming(row).sure.some((note) => this.newcomerLevel(getFile(this.sql, note.file_id)!) !== 'hidden'));
		const reason = (r: FileRow) => (r.wait_device ? 'waiting' : makers.has(r.file_id) ? 'agent-made' : wasClosed.has(r.file_id) ? 'was-closed' : 'held');
		const isListed = (r: FileRow) => (r.wait_mark === OVER ? this.opensTo(r) : !!r.wait_device || !this.settingsCovering(r).length);
		return rows.filter((r) => (r.held_itself || offered(r) || lastShown.has(r.file_id)) && isListed(r)).map((r) => ({
			fileId: r.file_id,
			path: r.path,
			reason: reason(r),
			agent: r.wait_device ? undefined : (makers.get(r.file_id) ?? undefined),
			device: r.wait_device ? (r.device_name ?? 'a removed device') : null,
			embedded: this.isNote(r) || this.embedders(r).length > 0,
			like: (!r.wait_device && !makers.has(r.file_id) && wasClosed.get(r.file_id)) || undefined,
			unshown: (reason(r) === 'held' && lastShown.has(r.file_id)) || undefined,
			unclear: r.wait_mark === OVER || undefined
		}));
	}

	/**
	 * An owner's files that an access made and that wait until they share them (agent-made.ts), and which access; null when nothing is
	 * known of that one any more. Not one that a mark of theirs covers by now: shared, it would be nobody's all the same.
	 */
	waitingMade(owner: string): Map<string, { agentId: string; name: string } | null> {
		const made = this.sql.all<Pick<FileRow, 'file_id' | 'owner' | 'path' | 'handed_from'> & { agent_id: string; name: string | null }>(
			`SELECT f.file_id, f.owner, f.path, f.handed_from, m.agent_id, a.name FROM kept_closed k JOIN agent_files m ON m.file_id = k.file_id AND m.made = 1
			 JOIN files f ON f.file_id = k.file_id LEFT JOIN agents a ON a.agent_id = m.agent_id
			 WHERE ${WAITING} AND f.owner = ? AND f.deleted = 0`,
			owner
		);
		return new Map(made.filter((row) => !this.settingsCovering(row).length).map(({ file_id, agent_id, name }) => [file_id, name === null ? null : { agentId: agent_id, name }]));
	}

	/**
	 * Whether a new file is still in its first wait: its first hold (`hold_ms`), or waiting for its device's live edits.
	 * Nobody but its owner sees it yet, and someone joining now wouldn't either.
	 */
	newFileHeld(row: Pick<FileRow, 'created' | 'wait_device' | 'hold_ms'>): boolean {
		return row.created + this.holdOf(row) > this.now() || !!row.wait_device;
	}

	/** Whether it stays closed by what it says itself. What only its notes keep of it is a limit on top, for embed-access.ts (`keptToCome`). */
	private keptItself(fileId: string): boolean {
		const kept = this.keptClosed.of(fileId);
		return !!kept?.level && !kept.byNotes;
	}

	/** Somebody's files that are held back, deleted ones too. */
	heldOf(owner: string): FileRow[] {
		return this.sql.all<FileRow>(
			`SELECT * FROM files WHERE owner = ? AND scope = 'vault' AND (file_id IN (SELECT file_id FROM kept_closed WHERE level IS NOT NULL AND by_notes = 0)
			   OR file_id IN (SELECT file_id FROM access WHERE held = 1 AND person_id NOT LIKE ?))`,
			owner,
			AGENT_EDITOR + '%'
		);
	}

	/** Whether someone else's change to this file is held back (until its owner shares it). */
	private heldBack(fileId: string): boolean {
		if (this.keptItself(fileId)) return true;
		return this.sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM access WHERE file_id = ? AND held = 1', fileId)[0].n > 0;
	}

	private waiting(fileId: string): boolean {
		return !!this.sql.all<{ w: string | null }>('SELECT wait_device AS w FROM files WHERE file_id = ?', fileId)[0]?.w;
	}

	nextDue(): number | null {
		const due = [this.sql.all<{ t: number | null }>('SELECT MIN(loosen_at) AS t FROM access WHERE loosen_at IS NOT NULL')[0]?.t ?? null, this.embedAccess.nextDue()].filter((t): t is number => t !== null);
		return due.length ? Math.min(...due) : null;
	}

	// ── Embeds ──

	/** Records what a note embeds (from its facts), and works out access to attachments that gained or lost it. */
	/**
	 * `editor`: who changed the note. An attachment only opens up through the owner's own change, so someone else
	 * embedding the owner's private picture in a shared note is held, as for any loosening by someone else. `added`: see `ShownLater.rowsOf`.
	 */
	setEmbeds(noteId: string, embeds: string[], editor: Editor, added: readonly string[] = []): void {
		const note = getFile(this.sql, noteId);
		this.agentPrivacy.telling(note ? this.agentPrivacy.picturesOf(note, editor, embeds) : [], editor, () => this.storeEmbeds(noteId, embeds, editor, added));
	}

	/**
	 * A note was read again, and nothing was found of it but what counts later (`ShownLater`): that is kept, and there is nothing to work out.
	 * (Many notes may show files of one name, and each would have all of those worked out.)
	 * @returns false: there is more to it, and nothing was done
	 */
	keepsLater(note: FileRow, facts: string, embeds: string[]): boolean {
		const before = this.agentPrivacy.embedsIn(note.file_id);
		const targets = this.shownLater.rowsOf(note, targetsOf(facts, embeds, before), before, true);
		const added = targets.filter((target) => !before.includes(target));
		if (!added.length || !added.every(isLater) || !before.every((target) => targets.includes(target))) return false;
		for (const target of added) {
			this.agentPrivacy.embedIs(note.file_id, null, target);
			this.sql.run('INSERT OR IGNORE INTO embeds (note_id, target) VALUES (?, ?)', note.file_id, target);
		}
		return true;
	}

	private storeEmbeds(noteId: string, embeds: string[], editor: Editor, added: readonly string[]): void {
		const note = getFile(this.sql, noteId);
		const before = this.agentPrivacy.embedsIn(noteId);
		const all = targetsOf(note?.facts ?? null, embeds, before);
		const targets = note ? this.shownLater.rowsOf(note, all, before, editor === REREAD, added) : all;
		this.agentPrivacy.embedsChanged(noteId, targets);
		this.sql.run('DELETE FROM embeds WHERE note_id = ?', noteId);
		for (const target of targets) this.sql.run('INSERT INTO embeds (note_id, target) VALUES (?, ?)', noteId, target);
		if (!note || !(before.length || targets.length)) return;
		if (before.some((target) => !targets.includes(target))) this.shownLater.letGo(note.owner);
		if (editor === REREAD) this.recomputeNamed(note, [...before, ...targets]);
		else this.recomputeAll(note, editor, before, targets);
		this.lastShown.workedOut(noteId);
		this.namesMore(note, targets.filter((target) => !before.includes(target)), editor);
	}

	/** Works out the attachments of a note's owner, as the note names others than `before`. */
	private recomputeAll(note: FileRow, editor: Editor, before: readonly string[], targets: readonly string[]): void {
		// (What a note shows only perhaps, or can't be told, says nothing of the others, nor does what doesn't count yet.)
		if ([...before, ...targets].some((target) => !isInDoubt(target) && target !== SHOWS_ANY && !isLater(target)))
			for (const { id } of this.attachments.of(note.owner).filter((file) => !file.embedded)) this.shown(id);
		this.recomputeAttachments(note, editor, true);
	}

	/**
	 * Works out those that a note may name, once it was read again: with every note read one after the other, all of its owner's would be too
	 * much. Nothing changes for one that it doesn't name.
	 */
	private recomputeNamed(note: FileRow, targets = this.agentPrivacy.embedsIn(note.file_id)): void {
		for (const { id } of this.attachments.named(targets.map((target) => nameOf(withoutDoubt(target))), note.owner)) this.recompute(id, REREAD, false, undefined, false, note.file_id);
	}

	/**
	 * Who sees the attachments of a note's owner is worked out again: an embed counts for all of them, whatever it names.
	 * @param embedded - it embeds something, or did until now; else that's looked up
	 */
	private recomputeAttachments(note: FileRow, editor: Editor, embedded = this.embedsAny(note.file_id)): void {
		if (!embedded) return;
		if (editor === REREAD) return this.recomputeNamed(note);
		this.attachments.again(note.owner, {
			by: (id) => this.changerOf(id, editor),
			editors: this.goingOver ? [editor, this.goingOver.from] : [editor],
			note: note.file_id,
			now: this.now(),
			goesBy: (file) => this.goesBy(file),
			workOut: (file, by) => this.recompute(file.id, by, false, undefined, false, note.file_id)
		});
	}

	/**
	 * What `recompute` of an attachment goes by of other files, for a change of its owner's or nobody's, as text (`Asking.goesBy`): what
	 * each of the others has of the notes that embed it, as `levelBy` asks that, and what embed-access.ts makes of them.
	 */
	private goesBy(file: Attachment): string | null {
		// Somebody's personal files are left alone, and what is no attachment goes by itself, unless others go by it.
		if (file.scope !== 'vault') return '';
		if (this.isNote(file)) return this.goesByItself(file) && !this.embedsAny(file.id) ? '' : null;
		const others = this.others(file.owner);
		const parts = embedsOfPath(file.path).map((embed) => {
			const all = this.notesWith(embed, file.owner);
			const notes = this.naming(all, { file_id: file.id });
			const says = () => {
				if (!notes.every((note) => this.goesByItself(note))) return 'unsure';
				return others.map((person) => (notes.length ? `${loosestOf(notes, (note) => this.hasOf(person, note).now)} ${loosestOf(notes, (note) => this.hasOf(person, note).after)}` : '')).join();
			};
			// (The files of a name go by the same notes, but for one that says nothing of some of them.)
			return notes.length < all.length ? says() : this.attachments.ofName(nameOf(embed), `says ${file.owner} ${embed}`, says);
		});
		return parts.includes('unsure') ? null : [...parts, this.embedAccess.goesBy({ file_id: file.id, owner: file.owner, path: file.path }, others)].join('|');
	}

	private embedsAny(noteId: string): boolean {
		return this.sql.all('SELECT 1 FROM embeds WHERE note_id = ? LIMIT 1', noteId).length > 0;
	}

	/** Notes that a note has shown this attachment. */
	private shown(fileId: string): void {
		this.sql.run('UPDATE files SET embedded_ever = 1 WHERE file_id = ? AND embedded_ever = 0', fileId);
	}

	/** A file is about to get another path. */
	renaming(row: FileRow): void {
		if (this.isNote(row)) this.embedAccess.embedding(row.file_id);
		if (!row.embedded_ever && !this.isNote(row) && this.embedders(row).length) this.shown(row.file_id);
	}

	/** An attachment's level for a person: the loosest of the notes (of its owner) that embed it. (Where they keep it, only its own words count.) */
	private target(person: string, row: FileRow, previous: Level | null, anew = false): Level {
		const level = this.levelBy(person, row, previous, (note) => this.hasOf(person, note).now, anew ? 'hides' : 'keeps');
		const isLeaving = level === 'hidden' && previous !== null && previous !== 'hidden' && !this.isNote(row);
		return isLeaving && this.embedAccess.keeps(row.file_id, person) ? this.levelBy(person, row, previous, () => 'edit') : level;
	}

	/** Whether somebody, or an agent without Private files, would lose a note with these facts. */
	wouldClose(note: FileRow, facts: string): boolean {
		const after = { ...note, facts };
		return (
			this.agentPrivacy.closesTo(note, after) ||
			this.others(note.owner).some((person) => {
				const has = this.row(note.file_id, person)?.level ?? 'hidden';
				return has !== 'hidden' && this.levelBy(person, after, has, () => 'hidden') === 'hidden';
			})
		);
	}

	private readerOf(person: string): Reader | null {
		return this.attachments.ofAll(`reader ${person}`, () => this.people.readerFor(person));
	}

	/**
	 * What somebody has of a note: now, by `access` once its wait is over (`after`), and what an attachment has of it then (`soon`).
	 * Kept (attachments.ts), as one note counts for many files.
	 */
	private hasOf(person: string, note: NoteRef): NowAndSoon & { after: Level } {
		const ask = (who: string, has: AccessRow | null | undefined) => {
			const reader = this.readerOf(who);
			const now = reader ? this.level(reader, note, [], has?.level ?? 'hidden') : 'hidden';
			return { now, soon: now === 'hidden' ? (has?.pending ?? 'hidden') : now, after: !has ? 'hidden' : has.level === 'hidden' ? (has.pending ?? 'hidden') : has.level };
		};
		// (What is no note any more goes by others in its turn.)
		if (!this.goesByItself(note)) return ask(person, this.row(note.file_id, person));
		const all = this.attachments.ofFile(note.file_id, 'has', () => {
			const rows = new Map(this.sql.all<AccessRow>('SELECT * FROM access WHERE file_id = ?', note.file_id).map((row) => [row.person_id, row]));
			return new Map(this.others(note.owner).map((who) => [who, ask(who, rows.get(who))]));
		});
		return all.get(person) ?? ask(person, this.row(note.file_id, person));
	}

	/**
	 * Whether what somebody has of a file that embeds others goes by its own rows alone.
	 * → KEY: one that goes by another file too must be told apart here, as what is found by it is kept (attachments.ts).
	 */
	private goesByItself(file: Pick<FileRow, 'path'>): boolean {
		return this.isNote(file);
	}

	/**
	 * The rules that apply to a file: its owner's own, and those handed over from where it came from, plus a hiding
	 * rule for each Sharing-view mark that covers it. So marks combine with rules as rules do: the strictest wins.
	 */
	private rulesFor(row: FileRow): CompiledRule[] {
		const from = handedFrom(row);
		const rules: CompiledRule[] = this.rules(row.owner).filter((r) => !r.from || from.includes(r.from));
		for (const s of this.settingsCovering(row)) {
			rules.push({ id: `${SETTING_RULE}${s.kind}:${s.target}`, owner: row.owner, filter: 'true', who: 'everyone', level: s.level, ast: TRUE_AST });
		}
		return rules;
	}

	private isNote(row: Pick<FileRow, 'path'> & Partial<Pick<FileRow, 'kind'>>): boolean {
		return row.kind === 'note' || classifyPath(row.path, { configDir: this.configDir }) === 'note';
	}

	/** `noteLevel`: what the person has of a note that embeds an attachment. `unanswered`: see `accessFor`. */
	private levelBy(person: string, row: FileRow, previous: Level | null, noteLevel: (note: NoteRef) => Level, unanswered?: Unanswered): Level {
		// A Private mark hides the file whatever else holds.
		if (row.scope === 'vault' && row.owner !== person && this.settingsCovering(row).length) return 'hidden';
		const file: AccessFile = { path: row.path, owner: row.owner, scope: row.scope, facts: factsOf(row) };
		const rules = this.rulesFor(row);
		if (this.isNote(row)) return accessFor(person, file, rules, previous, unanswered);
		const embedders = this.embedders(row);
		if (!embedders.length) return attachmentAccess(person, file, rules, row.embedded_ever ? [] : null, previous);
		return attachmentAccess(person, file, rules, [loosestOf(embedders, noteLevel)], previous);
	}

	/**
	 * What someone invited now would get, once the waits are over: every shared file, worked out as for them (only
	 * rules for everyone reach a newcomer; files with no earlier level, such as orphaned attachments and notes that
	 * couldn't be read, are hidden). Counts only: the paths of files the asker can't see aren't theirs to know.
	 */
	previewNewcomer(): { files: number; edit: number; read: number; hidden: number } {
		const levels = this.newcomerLevels();
		const counts = { files: levels.length, edit: 0, read: 0, hidden: 0 };
		for (const { level } of levels) counts[level]++;
		return counts;
	}

	/**
	 * Every live shared file with the level someone invited now would get (see `previewNewcomer`). Never leaves the
	 * server as such: callers reduce it to counts, or to what the newcomer may see.
	 */
	newcomerLevels(): { row: FileRow; level: Level }[] {
		const rows = this.sql.all<FileRow>("SELECT * FROM files WHERE deleted = 0 AND scope = 'vault'");
		const notes = new Map<string, Level>();
		// Held back from those already here: a newcomer starts held too (see addPerson).
		const held = (row: FileRow) => this.heldBack(row.file_id);
		for (const row of rows) if (this.isNote(row)) notes.set(row.file_id, held(row) ? 'hidden' : this.levelBy(NEWCOMER, row, null, () => 'hidden'));
		return rows.map((row) => ({
			row,
			level:
				notes.get(row.file_id) ??
				(held(row) ? 'hidden' : stricter(this.levelBy(NEWCOMER, row, null, (n) => notes.get(n.file_id) ?? 'hidden'), this.embedAccess.limitToCome(row, (n) => notes.get(n.file_id) ?? 'hidden')))
		}));
	}

	/** Whether somebody else can't see a file, or whoever is invited next won't. */
	closedToSomebody(row: FileRow): boolean {
		return this.newcomerLevel(row) === 'hidden' || this.others(row.owner).some((person) => this.hasOf(person, row).now === 'hidden');
	}

	/** What someone invited now would have of one file in `access`. */
	newcomerLevel(row: FileRow): Level {
		return this.heldBack(row.file_id) ? 'hidden' : this.newcomerSays(row);
	}

	/** What they would get of one file by what it says itself and by the notes that embed it, whatever is held back of it. */
	newcomerStands(row: FileRow): Level {
		return stricter(
			this.newcomerSays(row),
			this.embedAccess.byNotesToCome(row, (note) => this.newcomerLevel(getFile(this.sql, note.file_id)!))
		);
	}

	/** What they would get of it (`newcomerLevels`). */
	newcomerGets(row: FileRow): Level {
		return stricter(
			this.newcomerLevel(row),
			this.embedAccess.limitToCome(row, (note) => this.newcomerLevel(getFile(this.sql, note.file_id)!))
		);
	}

	/** What someone invited now would get of one file going by what it says itself, whatever is held back of it. */
	newcomerSays(row: FileRow): Level {
		return this.levelBy(NEWCOMER, row, null, (note) => (this.heldBack(note.file_id) ? 'hidden' : this.levelBy(NEWCOMER, getFile(this.sql, note.file_id)!, null, () => 'hidden')));
	}

	/** The owner's live notes that embed this attachment, by its path or its name. */
	embedders(row: FileRow): NoteRef[] {
		const [is] = this.attachments.ofFile(row.file_id, 'attachment of', () => this.sql.all<{ owner: string }>("SELECT owner FROM files WHERE file_id = ? AND deleted = 0 AND kind = 'blob'", row.file_id));
		const notes = is?.owner === row.owner ? embedsOfPath(row.path).flatMap((embed) => this.notesWith(embed, row.owner)) : [];
		return this.naming(notes, row);
	}

	/** Of the notes that name a file, those that count for it (`AgentMade.saysNothingOf`). */
	naming(notes: readonly NoteRef[], file: Pick<FileRow, 'file_id'>): NoteRef[] {
		return notes.filter((note) => !this.agentMade.saysNothingOf(note, file));
	}

	/** Somebody's live notes with an embed, but for those that show it only perhaps. (In lower case by JavaScript, as embeds are kept: SQLite folds only ASCII.) */
	private notesWith(embed: string, owner: string): NoteRef[] {
		return this.attachments.ofEmbeds(nameOf(embed), `with ${owner} ${embed}`, () => {
			const named = this.agentPrivacy.embeddedAs(nameOf(embed)).filter(({ written, inDoubt }) => written === embed && !inDoubt);
			return named.flatMap(({ noteId }) => this.attachments.note(noteId) ?? []).filter((note) => note.owner === owner);
		});
	}

	// ── What embed-access.ts asks ──

	others(owner: string): string[] {
		return this.attachments.ofAll(`others ${owner}`, () => this.people.others(owner));
	}

	ofNote(person: string, note: NoteRef): NowAndSoon {
		return this.hasOf(person, note);
	}

	keptToCome(fileId: string): Level {
		const kept = this.keptClosed.of(fileId);
		return kept?.byNotes ? (kept.level ?? 'edit') : 'edit';
	}

	madeBy(agentId: string, fileId: string): boolean {
		return this.people.agents.made(agentId, fileId);
	}

	gives(person: string, fileId: string): NowAndSoon {
		const has = this.row(fileId, person);
		const now = has?.level ?? 'hidden';
		return { now, soon: loosest([now, has?.pending ?? 'hidden']) };
	}

	tell(person: string, row: FileRow, has: boolean, was?: string): void {
		if ((this.row(row.file_id, person)?.level ?? 'hidden') !== 'hidden') this.tellPerson(person, row, has, was);
	}

	/** Somebody has a file by `access` from now on, or no longer: they're told, unless embed-access.ts keeps it from them either way. */
	private tellOf(person: string, row: FileRow, has: boolean, was?: string): void {
		if (this.isNote(row) || this.embedAccess.limit(row, person) !== 'hidden') this.tellPerson(person, row, has, was);
	}

	/** @param was - where it was when they last saw it */
	private tellPerson(person: string, row: FileRow, has: boolean, was = row.path): void {
		const { files, told } = this;
		const key = `${person} ${row.file_id}`;
		const since = has ? undefined : told?.get(key);
		if (since) {
			files.takeBack(person, row.file_id, ...since);
			told!.delete(key);
		} else {
			const first = told && has ? files.head() + 1 : 0;
			files.log(row.file_id, !has ? 'hidden' : row.kind === 'note' ? 'note' : 'put', has ? row.path : was, null, person);
			files.touchClashes(row.file_id, was, person);
			if (told && has) told.set(key, [first, files.head()]);
		}
		if (!this.isNote(row)) this.embedAccess.seen(person, row, has);
		if (!has) this.agentMade.closes(() => [row.file_id]);
	}

	private row(fileId: string, person: string): AccessRow | null {
		return this.sql.all<AccessRow>('SELECT * FROM access WHERE file_id = ? AND person_id = ?', fileId, person)[0] ?? null;
	}

	/** Whether agents wait for what is being opened to somebody, as that somebody does (`change`). */
	private agentsWait = true;

	/** A change that opens files to agents at once, or whose own wait for agents is kept elsewhere. */
	private withoutAgentsWaiting(change: () => void): void {
		this.agentsWait = false;
		try {
			change();
		} finally {
			this.agentsWait = true;
		}
	}

	/** `write`, for a file that was there already: agents are told when it's kept from somebody now, or from nobody any more. */
	private change(fileId: string, person: string, level: Level, pending: Level | null, loosenAt: number | null, held: number): void {
		const had = this.row(fileId, person);
		const [was, is] = [!had || isShut(had), isShut({ level, pending })];
		if (was !== is) this.agentPrivacy.turning(fileId);
		this.write(fileId, person, level, pending, loosenAt, held);
		if (!is && loosenAt !== null) this.agentsWaitToo(fileId, loosenAt, was);
	}

	/** A file opens to somebody then: agents wait for it as long. `anew`: they were kept from it until now, and didn't only wait. */
	agentsWaitToo(fileId: string, until: number, anew: boolean): void {
		if (!this.agentsWait) return;
		if (!anew) this.agentPrivacy.waitLonger(fileId, until);
		// (For a wait that goes on too: the file may have come into an agent's folders just now.)
		this.agentPrivacy.waitAlong(fileId, until);
	}

	private write(fileId: string, person: string, level: Level, pending: Level | null, loosenAt: number | null, held: number): void {
		// A new file still waiting for its device's live edits doesn't start any wait yet: `marked` starts it.
		if (pending !== null && loosenAt !== null && this.waiting(fileId)) loosenAt = null;
		this.sql.run(
			`INSERT INTO access (file_id, person_id, level, pending, loosen_at, held) VALUES (?, ?, ?, ?, ?, ?)
			 ON CONFLICT (file_id, person_id) DO UPDATE SET level = excluded.level, pending = excluded.pending,
			 loosen_at = excluded.loosen_at, held = excluded.held`,
			fileId,
			person,
			level,
			pending,
			loosenAt,
			held
		);
	}
}

/** Whether a rule of somebody's own keeps everyone, also who joins later, from all of theirs in a folder and below it (`Sharing.keepsAll`). */
const closesAll = (rule: CompiledRule & { from?: string }, folder: string): boolean => !rule.from && rule.level === 'hidden' && rule.who === 'everyone' && !ofNewFiles(rule.ast, { under: folder, without: [] }, 'any').no;

/** Whether a person is kept from a file, and not just for a wait that ends by itself (`Sharing.shutOut`). */
export const isShut = ({ level, pending }: Pick<AccessRow, 'level' | 'pending'>): boolean => level === 'hidden' && (pending ?? 'hidden') === 'hidden';

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
/** The embeds that count for an attachment at a path, as `embeds` keeps them: its whole path, and its name alone. */
export const embedsOfPath = (path: string): string[] => [...new Set([path.toLowerCase(), baseName(path).toLowerCase()])];

/** The loosest of what somebody has of some notes: as open as can be is enough. */
function loosestOf(notes: readonly NoteRef[], levelOf: (note: NoteRef) => Level): Level {
	let level: Level = 'hidden';
	for (const note of notes) if ((level = loosest([level, levelOf(note)])) === 'edit') break;
	return level;
}

/** A file's stored facts, read; an error when it has none it should have, or they can't be read. */
export function factsOf(row: FileRow): AccessFile['facts'] {
	if (!row.facts) return row.kind === 'note' ? { error: 'unread' } : EMPTY_FACTS;
	try {
		const parsed = JSON.parse(row.facts) as AccessFile['facts'];
		return parsed;
	} catch {
		return { error: 'unreadable' };
	}
}

/** What `embeds` keeps of what a note with these facts names, when it had `before`. */
function targetsOf(facts: string | null, names: string[], before: readonly string[]): string[] {
	return [...new Set(goesOnShowing(facts, names, before.map(counted)).map((name) => normaliseTarget(name) + (isInDoubt(name) ? IN_DOUBT : '')))];
}

/** `![[Pics/cat.png|200]]` and `![](Pics/cat%20one.png)` → `pics/cat.png`, `pics/cat one.png`. (SHOWS_ANY stays what it is.) */
export function normaliseTarget(target: string): string {
	return target === SHOWS_ANY ? target : fileOf(target).replace(/^\.?\//, '').toLowerCase();
}

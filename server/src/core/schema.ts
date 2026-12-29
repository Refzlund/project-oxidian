import { agentReaches } from '@oxidian/access';
import { chosenHidden } from '@oxidian/paths';
import type { AgentFolder } from '@oxidian/protocol';
import { markLogRepeats } from './log-repeats';
import { pathKey } from './rows';
import type { Sql } from './sql';

/** The tables of migration 30. */
const AGENT_TABLES = `
	CREATE TABLE IF NOT EXISTS agents (
		agent_id TEXT PRIMARY KEY, person_id TEXT NOT NULL, name TEXT NOT NULL, color TEXT NOT NULL, folders TEXT NOT NULL,
		include_private INTEGER NOT NULL DEFAULT 0, secret_hash TEXT NOT NULL, key_made INTEGER NOT NULL, created INTEGER NOT NULL,
		expires INTEGER NOT NULL, ended INTEGER, seen_at INTEGER NOT NULL DEFAULT 0, deletes_free_until INTEGER,
		calls_hour INTEGER NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0, calls_day INTEGER NOT NULL DEFAULT 0,
		day_calls INTEGER NOT NULL DEFAULT 0, day_rows INTEGER NOT NULL DEFAULT 0, made_on TEXT
	);
	CREATE INDEX IF NOT EXISTS agents_person ON agents (person_id);
	CREATE TABLE IF NOT EXISTS agent_machines (
		device_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, name TEXT NOT NULL, created INTEGER NOT NULL, last_seen INTEGER NOT NULL,
		build TEXT, country TEXT, applied_mark INTEGER NOT NULL DEFAULT 0
	);
	CREATE INDEX IF NOT EXISTS agent_machines_agent ON agent_machines (agent_id);
	CREATE TABLE IF NOT EXISTS agent_files (
		agent_id TEXT NOT NULL, file_id TEXT NOT NULL, action TEXT NOT NULL, path TEXT NOT NULL, from_path TEXT,
		first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, made INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (agent_id, file_id)
	);
	CREATE INDEX IF NOT EXISTS agent_files_last ON agent_files (agent_id, last_at);
	CREATE TABLE IF NOT EXISTS agent_log (id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, detail TEXT);
	CREATE INDEX IF NOT EXISTS agent_log_agent ON agent_log (agent_id, id);
	CREATE TABLE IF NOT EXISTS agent_chunks (agent_id TEXT NOT NULL, hash TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (agent_id, hash));
	CREATE TABLE IF NOT EXISTS agent_waits (file_id TEXT PRIMARY KEY);
	CREATE TABLE IF NOT EXISTS private_pictures (file_id TEXT PRIMARY KEY);
	CREATE TABLE IF NOT EXISTS kept_closed (file_id TEXT PRIMARY KEY, level TEXT, says TEXT, was TEXT, until INTEGER);
	CREATE TABLE IF NOT EXISTS lifted_marks (owner TEXT NOT NULL, folder_key TEXT NOT NULL, until INTEGER NOT NULL, PRIMARY KEY (owner, folder_key));
	CREATE TABLE IF NOT EXISTS exact_folders (folder_key TEXT PRIMARY KEY, path TEXT NOT NULL, by_person TEXT NOT NULL, at INTEGER NOT NULL);
	CREATE TABLE IF NOT EXISTS claims (
		folder_key TEXT PRIMARY KEY, path TEXT NOT NULL, agent_id TEXT NOT NULL, device_id TEXT NOT NULL, since INTEGER NOT NULL, heard INTEGER NOT NULL
	);
	CREATE TABLE IF NOT EXISTS lanes (
		lane_id TEXT PRIMARY KEY, name TEXT NOT NULL, base TEXT NOT NULL, folder TEXT NOT NULL, person_id TEXT NOT NULL, agent_id TEXT,
		created INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'open', closed INTEGER
	);
	CREATE TABLE IF NOT EXISTS lane_files (
		lane_id TEXT NOT NULL, path_key TEXT NOT NULL, path TEXT NOT NULL, base_file_id TEXT NOT NULL, base_version INTEGER NOT NULL,
		base_hash TEXT NOT NULL, removed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (lane_id, path_key)
	);
	CREATE TABLE IF NOT EXISTS lane_texts (lane_id TEXT NOT NULL, path_key TEXT NOT NULL, part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (lane_id, path_key, part))
`;

/**
 * Numbered migrations. Never edit one that has shipped (every published release is someone's database); add the
 * next. A script's statements are split on semicolons, so none may appear inside one (not even in a comment). A
 * function migration must be safe to run on a database that already has its change.
 *
 * access: what each person (other than the owner) may do with each file. A looser level waits in `pending` until
 * `loosen_at`. `held`: someone else's change tried to open it up, so it stays as strict until the owner shares it.
 * rules: each owner's sharing rules, in order. A rule with a scope came from a removed person and covers only the
 * files handed over from them (files.handed_from, a JSON list: a removed admin's files may have come from others). embeds: what each note embeds, as written (lower case).
 */
const MIGRATIONS: (string | ((sql: Sql) => void) | undefined)[] = [
	`
	CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
	CREATE TABLE people (
		person_id TEXT PRIMARY KEY, name TEXT NOT NULL, admin INTEGER NOT NULL DEFAULT 0,
		removed INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL
	);
	CREATE TABLE devices (
		device_id TEXT PRIMARY KEY, person_id TEXT NOT NULL, name TEXT NOT NULL, public_key TEXT NOT NULL,
		revoked INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL
	);
	CREATE TABLE invites (
		code TEXT PRIMARY KEY, kind TEXT NOT NULL, person_id TEXT, admin INTEGER NOT NULL DEFAULT 0,
		created_by TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0
	);
	CREATE TABLE files (
		file_id TEXT PRIMARY KEY, path TEXT NOT NULL, scope TEXT NOT NULL, owner TEXT NOT NULL, kind TEXT NOT NULL,
		version INTEGER NOT NULL, hash TEXT NOT NULL DEFAULT '', size INTEGER NOT NULL DEFAULT 0,
		mtime INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0,
		facts TEXT, path_key TEXT NOT NULL, embedded_ever INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL DEFAULT 0
	);
	CREATE UNIQUE INDEX files_live_path ON files (path_key) WHERE deleted = 0;
	CREATE TABLE file_chunks (file_id TEXT NOT NULL, version INTEGER NOT NULL, ord INTEGER NOT NULL, hash TEXT NOT NULL, size INTEGER NOT NULL, PRIMARY KEY (file_id, version, ord));
	CREATE INDEX file_chunks_hash ON file_chunks (hash);
	CREATE TABLE chunks (hash TEXT PRIMARY KEY, size INTEGER NOT NULL, created INTEGER NOT NULL);
	CREATE TABLE log (
		seq INTEGER PRIMARY KEY AUTOINCREMENT, file_id TEXT NOT NULL, action TEXT NOT NULL, path TEXT NOT NULL,
		from_path TEXT, person TEXT, at INTEGER NOT NULL
	);
	CREATE INDEX log_file ON log (file_id, action);
	CREATE TABLE note_parts (file_id TEXT NOT NULL, upd INTEGER NOT NULL, part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (file_id, upd, part));
	CREATE TABLE access (
		file_id TEXT NOT NULL, person_id TEXT NOT NULL, level TEXT NOT NULL, pending TEXT, loosen_at INTEGER,
		held INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (file_id, person_id)
	);
	CREATE INDEX access_loosen ON access (loosen_at) WHERE loosen_at IS NOT NULL;
	CREATE TABLE rules (
		rule_id TEXT NOT NULL, owner TEXT NOT NULL, filter TEXT NOT NULL, who TEXT NOT NULL, level TEXT NOT NULL,
		ord INTEGER NOT NULL, PRIMARY KEY (owner, rule_id)
	);
	CREATE TABLE embeds (note_id TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY (note_id, target));
	CREATE INDEX embeds_target ON embeds (target);
	`,
	// 1 (server 0.1.4): hand-over scopes. Servers 0.1.2 and 0.1.3 already had both columns in migration 0.
	(sql) => {
		addColumn(sql, 'files', 'handed_from', 'TEXT');
		addColumn(sql, 'rules', 'scope', 'TEXT');
	},
	// 2 (server 0.1.5): new files wait for the uploading device's live edits (the commit marker).
	(sql) => {
		addColumn(sql, 'devices', 'applied_mark', 'INTEGER NOT NULL DEFAULT 0');
		addColumn(sql, 'files', 'wait_device', 'TEXT');
		addColumn(sql, 'files', 'wait_mark', 'INTEGER');
	},
	// 3 (server 0.1.7): subscriptions, what each matches (with a signature of the data sent), and push tokens.
	`
	CREATE TABLE IF NOT EXISTS subscriptions (
		device_id TEXT NOT NULL, sub_id TEXT NOT NULL, person_id TEXT NOT NULL, spec TEXT NOT NULL,
		recheck_at INTEGER, version INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (device_id, sub_id)
	);
	CREATE TABLE IF NOT EXISTS sub_items (
		device_id TEXT NOT NULL, sub_id TEXT NOT NULL, file_id TEXT NOT NULL, sig TEXT NOT NULL, item TEXT NOT NULL,
		PRIMARY KEY (device_id, sub_id, file_id)
	);
	CREATE INDEX IF NOT EXISTS sub_items_file ON sub_items (file_id)
	`,
	(sql) => addColumn(sql, 'devices', 'push_token', 'TEXT'),
	// 5 (server 0.1.8): wakes are spaced out per device; one may be due later.
	(sql) => {
		addColumn(sql, 'devices', 'last_wake', 'INTEGER');
		addColumn(sql, 'devices', 'wake_due', 'INTEGER');
	},
	// 6 (server 0.1.10): widget apps pair with a limited key.
	(sql) => addColumn(sql, 'devices', 'kind', "TEXT NOT NULL DEFAULT 'full'"),
	// 7 (server 0.1.12): the version holding a file's content (renames, hand-overs and deletes raise the version
	// without new content; an emptied file's content version has no chunks at all).
	(sql) => {
		addColumn(sql, 'files', 'content_version', 'INTEGER');
		sql.run(`UPDATE files SET content_version = COALESCE(
			(SELECT MAX(fc.version) FROM file_chunks fc WHERE fc.file_id = files.file_id AND fc.version <= files.version),
			files.version) WHERE content_version IS NULL`);
	},
	// 8 (server 0.1.13): migration 7 gave a file emptied before it its old content's version. An empty file's
	// content has no chunks, which its current version (never given chunks) has too.
	`UPDATE files SET content_version = version WHERE kind = 'blob' AND size = 0 AND content_version IS NOT version`,
	// 9 (server 0.1.14): a widget key's folders, chosen when it's paired. Neither column is read from server 0.1.36,
	// where a widget key reads whatever its person may; a new key's row and a widget code's row still get
	// ["Calendar"] (people.ts ROLLBACK_FOLDERS), for a server rolled back to before then.
	(sql) => {
		addColumn(sql, 'invites', 'folders', 'TEXT');
		addColumn(sql, 'devices', 'folders', 'TEXT');
	},
	// 10 (server 0.1.14): versions of files that aren't notes, kept for a while after they're replaced, and clean-up
	// of chunks no version uses.
	(sql) => {
		sql.run(`CREATE TABLE IF NOT EXISTS blob_versions (
			file_id TEXT NOT NULL, version INTEGER NOT NULL, hash TEXT NOT NULL, size INTEGER NOT NULL, mtime INTEGER NOT NULL,
			created INTEGER NOT NULL, replaced INTEGER, by_person TEXT, PRIMARY KEY (file_id, version)
		)`);
		sql.run('CREATE INDEX IF NOT EXISTS blob_versions_replaced ON blob_versions (replaced) WHERE replaced IS NOT NULL');
		sql.run('CREATE TABLE IF NOT EXISTS gc_pending (hash TEXT PRIMARY KEY)');
		addColumn(sql, 'chunks', 'unused_since', 'INTEGER');
		addColumn(sql, 'chunks', 'offered', 'INTEGER');
		// Existing files: their current content is the current version; older versions with chunks count as replaced now.
		const now = Date.now();
		sql.run(`INSERT OR IGNORE INTO blob_versions (file_id, version, hash, size, mtime, created, replaced)
			SELECT file_id, COALESCE(content_version, version), hash, size, mtime, 0, CASE WHEN deleted = 1 THEN ? END
			FROM files WHERE kind = 'blob'`, now);
		sql.run(`INSERT OR IGNORE INTO blob_versions (file_id, version, hash, size, mtime, created, replaced)
			SELECT DISTINCT fc.file_id, fc.version, '', 0, 0, 0, ? FROM file_chunks fc`, now);
	},
	// 11 (server 0.1.16): notes in segments. A note without a row is one segment, keyed by its file id.
	`
	CREATE TABLE IF NOT EXISTS note_layouts (file_id TEXT PRIMARY KEY, layout INTEGER NOT NULL, keys TEXT NOT NULL, next INTEGER NOT NULL);
	CREATE TABLE IF NOT EXISTS seg_facts (
		seg_key TEXT PRIMARY KEY, file_id TEXT NOT NULL, start_state TEXT NOT NULL, end_state TEXT NOT NULL, facts TEXT NOT NULL
	);
	CREATE INDEX IF NOT EXISTS seg_facts_file ON seg_facts (file_id)
	`,
	// 12 (server 0.1.16): when an invite was made (shown for a person's recovery link).
	(sql) => addColumn(sql, 'invites', 'created', 'INTEGER'),
	// 13 (server 0.1.18): earlier texts of notes, kept 30 days, in parts; and when a file's history starts for its
	// owner (a file handed over from a removed person: only what was kept after that).
	(sql) => {
		addColumn(sql, 'files', 'history_from', 'INTEGER');
		sql.run(`CREATE TABLE IF NOT EXISTS note_versions (
			file_id TEXT NOT NULL, n INTEGER NOT NULL, created INTEGER NOT NULL, size INTEGER NOT NULL, by_person TEXT,
			parts INTEGER NOT NULL, PRIMARY KEY (file_id, n)
		)`);
		sql.run('CREATE INDEX IF NOT EXISTS note_versions_created ON note_versions (created)');
		sql.run('CREATE TABLE IF NOT EXISTS note_version_next (file_id TEXT PRIMARY KEY, next INTEGER NOT NULL)');
		// Where each note's last change came from, and when: a change from elsewhere after a quiet while keeps a version.
		sql.run('CREATE TABLE IF NOT EXISTS note_sources (file_id TEXT PRIMARY KEY, source TEXT NOT NULL, at INTEGER NOT NULL)');
		sql.run(`CREATE TABLE IF NOT EXISTS note_version_parts (
			file_id TEXT NOT NULL, n INTEGER NOT NULL, part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (file_id, n, part)
		)`);
	},
	// 14 (server 0.1.19): things a person's devices are told about (a device joined with their recovery link), how
	// far each device has seen them, and who removed a device.
	(sql) => {
		sql.run(`CREATE TABLE IF NOT EXISTS notices (
			id INTEGER PRIMARY KEY AUTOINCREMENT, person_id TEXT NOT NULL, kind TEXT NOT NULL, device_id TEXT NOT NULL,
			device_name TEXT NOT NULL, at INTEGER NOT NULL
		)`);
		sql.run('CREATE INDEX IF NOT EXISTS notices_person ON notices (person_id, id)');
		addColumn(sql, 'devices', 'notice_seen', 'INTEGER NOT NULL DEFAULT 0');
		// Who removed a device and when, so the removed device can be told why.
		addColumn(sql, 'devices', 'revoked_by', 'TEXT');
		addColumn(sql, 'devices', 'revoked_at', 'INTEGER');
	},
	// 15 (server 0.1.20): two people's files may share a path when neither can see the other's (each sees theirs
	// there; someone who sees both sees the later one with its owner's name added), so the path is no longer unique;
	// and the request meter.
	(sql) => {
		sql.run('DROP INDEX IF EXISTS files_live_path');
		sql.run('CREATE INDEX IF NOT EXISTS files_live_path_key ON files (path_key) WHERE deleted = 0');
		// A live note's log entry still to write (see LIMITS.noteLogMs).
		addColumn(sql, 'files', 'log_due', 'INTEGER');
		// Requests and writes per hour (see Meter).
		sql.run('CREATE TABLE IF NOT EXISTS meter (hour INTEGER PRIMARY KEY, requests INTEGER NOT NULL, messages INTEGER NOT NULL, writes INTEGER NOT NULL)');
	},
	// 16 (server 0.1.21): the companion app. Widget commands applied, by the device's own id, kept 7 days so a
	// retry returns the first result; the notes a subscription item's linked location passes through; and each
	// phone's latest report on its reminders.
	(sql) => {
		sql.run('CREATE TABLE IF NOT EXISTS widget_cmds (device_id TEXT NOT NULL, cmd_id TEXT NOT NULL, result TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (device_id, cmd_id))');
		sql.run('CREATE INDEX IF NOT EXISTS widget_cmds_at ON widget_cmds (at)');
		sql.run(`CREATE TABLE IF NOT EXISTS sub_deps (
			device_id TEXT NOT NULL, sub_id TEXT NOT NULL, file_id TEXT NOT NULL, dep_id TEXT NOT NULL,
			PRIMARY KEY (device_id, sub_id, file_id, dep_id)
		)`);
		sql.run('CREATE INDEX IF NOT EXISTS sub_deps_dep ON sub_deps (dep_id)');
		sql.run(`CREATE TABLE IF NOT EXISTS reminder_status (
			device_id TEXT PRIMARY KEY, person_id TEXT NOT NULL, on_ INTEGER NOT NULL, planned_until INTEGER, at INTEGER NOT NULL
		)`);
	},
	// 17 (server 0.1.23): the Sharing view's Private marks. `target` is a file id (kind 'file') or a folder path
	// (kind 'folder'); `target_key` is the file id, or a folder's path in lower case (so it matches in any letter case). `scope` ('' for the owner's own), as for
	// rules: handed over from a removed person, covering only the files that came from them. `moving`: a renamed folder's old mark, kept while the owner still has files there.
	(sql) => {
		sql.run(`CREATE TABLE IF NOT EXISTS path_settings (
			owner TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL, target_key TEXT NOT NULL, level TEXT NOT NULL,
			scope TEXT NOT NULL DEFAULT '', moving INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (owner, kind, target_key, scope)
		)`);
	},
	// 18 (server 0.1.24): answers with only what changed. Each subscription item keeps the version that last added
	// or changed it (`ver`), each removal is kept (`sub_removed`), and `floor` is the oldest version a device may ask
	// for changes since: nothing from before this migration was recorded, so every existing subscription starts
	// at its current version.
	(sql) => {
		addColumn(sql, 'sub_items', 'ver', 'INTEGER NOT NULL DEFAULT 0');
		addColumn(sql, 'subscriptions', 'floor', 'INTEGER NOT NULL DEFAULT 0');
		sql.run('UPDATE subscriptions SET floor = version');
		sql.run(`CREATE TABLE IF NOT EXISTS sub_removed (
			device_id TEXT NOT NULL, sub_id TEXT NOT NULL, file_id TEXT NOT NULL, ver INTEGER NOT NULL,
			PRIMARY KEY (device_id, sub_id, file_id)
		)`);
	},
	// 19 (server 0.1.24): `stamped`, the version whose changes were last recorded; an older server (after a
	// rollback) bumps `version` alone, and a gap between the two refuses a changes-only answer. Its own migration,
	// not part of 18: a database that already ran 18 would otherwise never get the column. Changes from before it
	// may be unrecorded, so the floor moves up to now too (one whole answer per subscription).
	(sql) => {
		addColumn(sql, 'subscriptions', 'stamped', 'INTEGER NOT NULL DEFAULT 0');
		sql.run('UPDATE subscriptions SET stamped = version, floor = MAX(floor, version)');
	},
	// 20 (server 0.1.29, easy setup): the inviting device's vault folder name (the join page's suggested folder), who made the
	// link a device joined with (told to that person's other devices), and when each device last signed in.
	(sql) => {
		addColumn(sql, 'invites', 'vault_name', 'TEXT');
		addColumn(sql, 'notices', 'by_person', 'TEXT');
		addColumn(sql, 'devices', 'last_seen', 'INTEGER');
	},
	// 21 (server 0.1.32, comments): each person's sync colour, which everyone sees with their name, and the build
	// each device last reported at sign-in (Oxidian's version, or the companion app's own for a widget key).
	(sql) => {
		addColumn(sql, 'people', 'color', 'TEXT');
		addColumn(sql, 'devices', 'build', 'TEXT');
	},
	// 22 (server 0.1.33, setup sync): the device an invite made, so the same device claiming it again (the setup
	// program retrying a claim whose answer it lost) gets the same ids instead of `invite-used`.
	(sql) => {
		addColumn(sql, 'invites', 'used_by', 'TEXT');
	},
	// 23 (server 0.1.35, the phone's calendar views): a base's YAML read into facts (`base_facts`, see
	// base-facts.ts) and the content hash they were read from (`base_hash`: one unlike `hash` is stale, read again).
	// Apart from `facts`, which sharing rules read. `subscriptions.skipped`: a lenient subscription's leaves that
	// failed at evaluation since it was registered (JSON list), so every answer can name them.
	(sql) => {
		addColumn(sql, 'files', 'base_facts', 'TEXT');
		addColumn(sql, 'files', 'base_hash', 'TEXT');
		addColumn(sql, 'subscriptions', 'skipped', 'TEXT');
	},
	// 24 (server 0.1.36, a phone sees what its person may): a widget key's subscriptions were worked out within its
	// folders, and their answers are stored (`sub_items`), which nothing works out again now the folders are gone (a
	// base outside them would stay missing until it changed). They are dropped: the phone app registers a
	// subscription afresh when the server answers `not-found` (its `Core.fetch`), getting all its person may see.
	// Each phone is woken once (`wake_due`), so that happens now, not at its next own fetch.
	`
	DELETE FROM sub_items WHERE device_id IN (SELECT device_id FROM devices WHERE kind = 'widget');
	DELETE FROM sub_deps WHERE device_id IN (SELECT device_id FROM devices WHERE kind = 'widget');
	DELETE FROM sub_removed WHERE device_id IN (SELECT device_id FROM devices WHERE kind = 'widget');
	DELETE FROM subscriptions WHERE device_id IN (SELECT device_id FROM devices WHERE kind = 'widget');
	UPDATE devices SET wake_due = 0 WHERE kind = 'widget' AND revoked = 0 AND push_token IS NOT NULL
	`,
	// 25: segments a layout change replaced, kept (their stored updates stay in `note_parts`) for as
	// long as replaced versions are, so a device with edits to one that never reached the server can read what the
	// server last had of it and move those edits onto the new segments (`noteRetired`). `retired`: when. `readers`: the
	// people who could read the note then (a JSON list), the only ones it is shown to.
	`
	CREATE TABLE IF NOT EXISTS retired_segments (seg_key TEXT PRIMARY KEY, file_id TEXT NOT NULL, retired INTEGER NOT NULL, readers TEXT NOT NULL);
	CREATE INDEX IF NOT EXISTS retired_segments_at ON retired_segments (retired)
	`,
	// 26: new files held by what they are. `hold_ms`: how long this new file is held from others after its owner's
	// last edit (null: `LIMITS.holdMs`, as every file before). `note_hold`: how long a person holds their new empty
	// notes (null: the default).
	(sql) => {
		addColumn(sql, 'files', 'hold_ms', 'INTEGER');
		addColumn(sql, 'people', 'note_hold', 'INTEGER');
	},
	// 27 and 28 belong to the "Folder sharing and privacy" work on another branch, not merged here yet. These two
	// places keep 29 its number: `migrate` skips an `undefined` without recording it, so theirs still run once they
	// land, also on a database that ran 29 first.
	// → GOTCHA: when that branch merges, its two migrations REPLACE these two `undefined`s; don't add them before
	//   them, or this one becomes 31 (harmless, as `addColumn` runs again as a no-op, but the numbers would lie).
	undefined,
	undefined,
	// 29 (install your vault): a phone's step-up key (`step_up_key`, SPKI base64url, see http/step-up.ts), set once,
	// which every join link the phone makes must be signed with, and the `at` of the last step-up it accepted
	// (`step_up_at`, ms): each later one must be newer, so none is accepted twice. `notices.link`: for a 'phone-link'
	// notice, the kind of link the phone made ('device' or 'person'). A 'step-up-key' notice needs no column.
	(sql) => {
		addColumn(sql, 'devices', 'step_up_key', 'TEXT');
		addColumn(sql, 'devices', 'step_up_at', 'INTEGER');
		addColumn(sql, 'notices', 'link', 'TEXT');
	},
	// 30 (agents): workspaces and the machines joined to them (agents.ts; never rows in `devices`, so a server rolled
	// back to before this refuses their tokens), what each changed (`made`: it made the file) and what is written down about it, the chunks each
	// uploaded in the last day (what an agent may commit without being able to read it), new files to tell agents of once
	// their first hold is over, and pictures only Private notes embedded until they let go (agent-privacy.ts), files someone
	// other than their owner would have opened up, or their owner just did (kept-closed.ts), folders whose Private mark was just
	// taken off (`lifted_marks`), exact folders and claims (folder-state.ts), and lanes with what each file was taken from (lanes.ts). Folder keys are as `foldPath` spells them.
	// Of a note's history: who made its last change (`note_sources.by_person`), and whose text a version is (`note_versions.own`), as an
	// agent may only push out its own (`TEXT` in note-history.ts).
	(sql) => {
		addColumn(sql, 'note_sources', 'by_person', 'TEXT');
		addColumn(sql, 'note_versions', 'own', 'INTEGER NOT NULL DEFAULT 0');
		runEach(sql, AGENT_TABLES);
	},
	// 31 and 33 are held for other branches, as 27 and 28 are.
	undefined,
	// 32: the ids of marks and comments deleted from each PDF's annotations note, so that joining a second one to it brings none back
	// (pdf-note-joins.ts). A row with an empty id says the note was made since they are kept. `pdf_sent`: the text (its hash) with which
	// a device made the note, or that it last sent to be joined to it. (With no row id, as in 46: each row is written once.)
	(sql) =>
		runEach(
			sql,
			`CREATE TABLE IF NOT EXISTS pdf_deleted (file_id TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (file_id, id)) WITHOUT ROWID;
			CREATE TABLE IF NOT EXISTS pdf_sent (file_id TEXT NOT NULL, device TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (file_id, device)) WITHOUT ROWID;`
		),
	undefined,
	// 34 (AI access): the chats that use a workspace (agent-chats.ts). `agent_machines.chats`: the ones at work in a machine's
	// folder as it last said, their ids as a JSON list; null for one that never said, as from before this. `agent_files.by_chats`:
	// which chats changed the file (JSON, `AgentChangeBy[]`); null from before this. `lanes.chats`: the ids of those it was opened
	// from (JSON). Workspaces have no quotas any more: `calls_hour`, `calls` and `day_rows` of `agents` are no longer written, and
	// the last is put back to nothing, as a server rolled back to before this would count it towards the day it finds in
	// `calls_day`. `lane_places`: folders whose files stand for those of a base, beside what `lanes` says, and `lane_copies`: what
	// each copy in a lane was taken from, by whom (lane-places.ts).
	(sql) => {
		addColumn(sql, 'agent_machines', 'chats', 'TEXT');
		addColumn(sql, 'agent_files', 'by_chats', 'TEXT');
		addColumn(sql, 'lanes', 'chats', 'TEXT');
		runEach(
			sql,
			`CREATE TABLE IF NOT EXISTS agent_chats (
				agent_id TEXT NOT NULL, chat_id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT, device_id TEXT NOT NULL, machine TEXT NOT NULL,
				first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, PRIMARY KEY (agent_id, chat_id)
			);
			CREATE TABLE IF NOT EXISTS lane_places (folder TEXT NOT NULL, base TEXT NOT NULL, PRIMARY KEY (folder, base));
			CREATE TABLE IF NOT EXISTS lane_copies (file_id TEXT PRIMARY KEY, base_file_id TEXT, by_agent TEXT);
			UPDATE agents SET day_rows = 0`
		);
		for (const { path, of, by } of sql.all<{ path: string; of: string; by: string | null }>(
			"SELECT l.folder || '/' || t.path AS path, t.base_file_id AS of, l.agent_id AS by FROM lane_files t JOIN lanes l ON l.lane_id = t.lane_id WHERE t.removed = 0"
		))
			sql.run('INSERT OR IGNORE INTO lane_copies (file_id, base_file_id, by_agent) SELECT file_id, ?, ? FROM files WHERE path_key = ? AND deleted = 0', of, by, pathKey(path, 'vault', ''));
	},
	// 35 (chosen hidden folders): `agents.hidden`: the hidden folders its person chose for a workspace (JSON, `AgentHidden.hidden`), null
	// for none, as from before this, and `hidden_exact` whether files there are kept exact. `agent_machines.hidden`: whether the
	// program there can keep them (`AgentSessionRequest.hidden`). A server rolled back to before this gives nothing hidden.
	(sql) => {
		addColumn(sql, 'agents', 'hidden', 'TEXT');
		addColumn(sql, 'agents', 'hidden_exact', 'INTEGER NOT NULL DEFAULT 0');
		addColumn(sql, 'agent_machines', 'hidden', 'INTEGER NOT NULL DEFAULT 0');
	},
	// 36 is held for another branch, as 27 and 28 are: its step goes in this one's place, not after it.
	undefined,
	// 37: which notes' log entries are due is asked before every request, and for the next alarm (`VaultCore.logDueNotes`, `nextDue`),
	// and which files wait for a device's edits at each mark it sends, as somebody types (`Sharing.marked`). Without these that's every
	// file's row each time. They hold those few that are.
	`
	CREATE INDEX IF NOT EXISTS files_log_due ON files (log_due) WHERE log_due IS NOT NULL;
	CREATE INDEX IF NOT EXISTS files_wait_device ON files (wait_device) WHERE wait_device IS NOT NULL;
	`,
	// 38: how far a file that notes embed is open to each other person at most, by those notes (embed-access.ts). Files that are there
	// are worked out in steps after the update (`EmbedAccess.step`; `meta` keeps how far that has got). `by_notes`: `Kept.byNotes`.
	(sql) => {
		runEach(
			sql,
			`
			CREATE TABLE IF NOT EXISTS embed_access (
				file_id TEXT NOT NULL, person_id TEXT NOT NULL, level TEXT NOT NULL, pending TEXT, loosen_at INTEGER,
				held INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (file_id, person_id)
			);
			CREATE INDEX IF NOT EXISTS embed_access_loosen ON embed_access (loosen_at) WHERE loosen_at IS NOT NULL
			`
		);
		addColumn(sql, 'kept_closed', 'by_notes', 'INTEGER NOT NULL DEFAULT 0');
	},
	// 39: hidden folders that are kept exact go by somebody who chose that (`marksByChoice`).
	marksByChoice,
	// 40 to 42 are held for other branches, as 27 and 28 are.
	undefined,
	undefined,
	undefined,
	// 43: the log keeps one line for a file that changed many times; one written before that is gone through in steps (log-repeats.ts).
	markLogRepeats,
	// 44: the chunks nothing uses any more, which each round of the clean-up asks for (clean-up.ts): without it, that's a look at every one.
	// Where many are left over, the clean-up makes it later (`indexUnused`).
	(sql) => indexUnused(sql, false),
	// 45 is held for another branch, as 27 and 28 are.
	undefined,
	// 46: left-closed.ts. Files a person's device deleted, and from whom each was kept (`left_closed`: `kept`, JSON, `[]` for an open one;
	// `words`: those of them who were by nothing but what it said itself); who waits for a new or moved file until its owner shares it, and
	// the closed file it may be (`came_closed`: `people`, JSON; `was`); new files, with what they held as they came, which of them are ones
	// that went (`was`), and the folder that seems to be a closed one's new name by that (`came_from`); when a device last made one of those
	// (`came_last`); folders marked Private because of it (`marked_closed`: `off_at`, when their person took the mark off).
	// → KEY: Cloudflare counts a written row for the table and for each index (100,000 a day on its free plan, for a whole server). So the
	//   key is the content, which is asked for most, and an open file is in no other index.
	`
	CREATE TABLE IF NOT EXISTS left_closed (
		person TEXT NOT NULL, hash TEXT NOT NULL, name_key TEXT NOT NULL, file_id TEXT NOT NULL, device TEXT, path TEXT NOT NULL,
		path_key TEXT NOT NULL, size INTEGER NOT NULL, kept TEXT NOT NULL, words TEXT NOT NULL, at INTEGER NOT NULL,
		PRIMARY KEY (person, hash, name_key, file_id)
	) WITHOUT ROWID;
	CREATE INDEX IF NOT EXISTS left_closed_name ON left_closed (person, name_key, device, at) WHERE kept != '[]';
	CREATE INDEX IF NOT EXISTS left_closed_path ON left_closed (person, path_key) WHERE kept != '[]';
	CREATE TABLE IF NOT EXISTS came_closed (file_id TEXT PRIMARY KEY, people TEXT NOT NULL, was TEXT NOT NULL) WITHOUT ROWID;
	CREATE TABLE IF NOT EXISTS came_from (
		file_id TEXT PRIMARY KEY, person TEXT NOT NULL, device TEXT, hash TEXT NOT NULL, name_key TEXT NOT NULL,
		was INTEGER NOT NULL, folder_key TEXT, at INTEGER NOT NULL
	) WITHOUT ROWID;
	CREATE INDEX IF NOT EXISTS came_from_hash ON came_from (person, hash, name_key);
	CREATE INDEX IF NOT EXISTS came_from_name ON came_from (person, name_key) WHERE was = 0;
	CREATE INDEX IF NOT EXISTS came_from_folder ON came_from (folder_key) WHERE folder_key IS NOT NULL;
	CREATE TABLE IF NOT EXISTS came_last (device TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
	CREATE TABLE IF NOT EXISTS marked_closed (
		person TEXT NOT NULL, was TEXT NOT NULL, was_key TEXT NOT NULL, folder TEXT NOT NULL, folder_key TEXT NOT NULL,
		at INTEGER NOT NULL, off_at INTEGER, PRIMARY KEY (person, was_key, folder_key)
	) WITHOUT ROWID
	`,
	// 47: who sent a chunk in the last day, a person or an agent, and when (`chunks.sent`: JSON, ms by `editorOf`), null for nobody
	// known, as from before this (`Files.missing`). `agent_chunks` is written no more, and stays for a server that is rolled back: an
	// agent then sends once more what it had under way.
	(sql) => addColumn(sql, 'chunks', 'sent', 'TEXT'),
	// 48: files an access made while nobody would get them (`AgentMade.opens`): whether they wait for its person is decided once somebody
	// would. `opened`: when that was, for one that opens with its folder and that nobody has yet. Those that are there, in a folder that is
	// marked Private: nothing says any more what they were made of, so they're to wait.
	(sql) => {
		sql.run('CREATE TABLE IF NOT EXISTS made_closed (file_id TEXT PRIMARY KEY, opened INTEGER) WITHOUT ROWID');
		for (const { owner, target } of sql.all<{ owner: string; target: string }>("SELECT owner, target FROM path_settings WHERE kind = 'folder' AND level = 'hidden'")) {
			const key = pathKey(target, 'vault', '');
			sql.run(
				`INSERT OR IGNORE INTO made_closed (file_id) SELECT f.file_id FROM files f JOIN agent_files m ON m.file_id = f.file_id AND m.made = 1
				 WHERE f.owner = ? AND f.scope = 'vault' AND f.deleted = 0 AND f.path_key >= ? AND f.path_key < ?
				   AND EXISTS (SELECT 1 FROM meta WHERE key = 'closed-given:' || m.agent_id) AND NOT EXISTS (SELECT 1 FROM kept_closed k WHERE k.file_id = f.file_id)`,
				owner,
				`${key}/`,
				`${key}0`
			);
		}
	},
	// 49: which calendar views' reminder rules a phone rings, as JSON (`reportReminders`). Null: it didn't say, as every report from
	// before this. A server that is rolled back writes its reports without it, which makes it null again.
	(sql) => addColumn(sql, 'reminder_status', 'rule_views', 'TEXT'),
	// 50 is held for another branch, as 27 and 28 are.
	undefined,
	// 51: which start of its device's sync a new file that waits is from (`FileRow.wait_run`); null: the device didn't say, as for those
	// that wait already. Files may be left waiting for their owner, so a mark looks up those it's about, and none of these (`Sharing.marked`):
	// the index takes the place of step 37's, and serves a server that is rolled back as that one did.
	(sql) => {
		addColumn(sql, 'files', 'wait_run', 'TEXT');
		sql.run('CREATE INDEX IF NOT EXISTS files_wait_mark ON files (wait_device, wait_mark) WHERE wait_device IS NOT NULL');
		sql.run('DROP INDEX IF EXISTS files_wait_device');
	}
];

/**
 * A hidden folder is kept exact in the name of somebody who works in it (`FolderState.markChosen`). A mark made for what an access of
 * somebody else may use goes over to one of those whose access keeps the folder exact, or it ends.
 * → KEY: one that somebody chose stays, also while the folder is empty: made by hand, for a folder an access was given by its place, or
 *   where they ever had a file. So does one that nothing is left to tell by.
 */
function marksByChoice(sql: Sql): void {
	const given = sql
		.all<{ person: string; folders: string; hidden: string; works: number }>(
			`SELECT a.person_id AS person, a.folders, a.hidden, (a.ended IS NULL AND a.expires > ? AND p.removed = 0) AS works
			 FROM agents a JOIN people p ON p.person_id = a.person_id WHERE a.hidden_exact = 1 AND a.hidden IS NOT NULL`,
			Date.now()
		)
		.map(({ person, works, folders, hidden }) => ({ person, works: !!works, reach: { folders: JSON.parse(folders) as AgentFolder[], hidden: JSON.parse(hidden) as string[] } }));
	for (const { folder_key, path, by_person } of sql.all<{ folder_key: string; path: string; by_person: string }>("SELECT folder_key, path, by_person FROM exact_folders WHERE path LIKE '%/.%'")) {
		const key = pathKey(path, 'vault', '');
		// (Deleted files too: they say whose folder it was.)
		const files = (whose: string, ...of: string[]) => sql.all(`SELECT 1 FROM files f WHERE f.scope = 'vault' AND f.path_key >= ? AND f.path_key < ? ${whose} LIMIT 1`, key + '/', key + '0', ...of).length > 0;
		const knew = (person: string) => files("AND (f.owner = ? OR EXISTS (SELECT 1 FROM access a WHERE a.file_id = f.file_id AND a.person_id = ? AND a.level <> 'hidden'))", person, person);

		const covering = given.filter(({ reach }) => chosenHidden(path, reach.hidden) === path);
		const own = covering.filter(({ person }) => person === by_person);
		const byPlace = own.some(({ reach }) => chosenHidden(path, reach.hidden.filter((entry) => entry.includes('/'))) === path);
		if (!own.length || byPlace || knew(by_person) || !files('')) continue;

		const next = covering.find(({ person, works, reach }) => works && agentReaches(path, reach) !== 'hidden' && knew(person));
		if (next) sql.run('UPDATE exact_folders SET by_person = ? WHERE folder_key = ?', next.person, folder_key);
		else sql.run('DELETE FROM exact_folders WHERE folder_key = ?', folder_key);
	}
}

/** Runs the statements of a script, parted by `;`. */
function runEach(sql: Sql, script: string): void {
	for (const statement of script.split(';').map((s) => s.trim()).filter(Boolean)) sql.run(statement);
}

function addColumn(sql: Sql, table: string, column: string, type: string): void {
	const has = sql.all<{ name: string }>(`PRAGMA table_info(${table})`).some((c) => c.name === column);
	if (!has) sql.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}

/** So many unused chunks at most get their index at once, on a server that may be on the free plan. */
const INDEXED_AT_ONCE = 10_000;

/**
 * Makes the index of the unused chunks (step 44), if it isn't there and that is few rows.
 * → KEY: it's a row for each, all in one go. With the 100,000 that an older server may have left over, that would be all that a free day
 *   has, for every vault of the account (`FREE_DAY`, meter.ts). Those go first then, and the clean-up asks for it again each day.
 * @param many - however many there are: the server is surely on a larger plan
 */
export function indexUnused(sql: Sql, many: boolean): void {
	if (sql.all("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'chunks_unused'").length) return;
	const unused = many ? 0 : sql.all('SELECT 1 FROM chunks WHERE unused_since IS NOT NULL LIMIT ?', INDEXED_AT_ONCE + 1).length;
	if (unused <= INDEXED_AT_ONCE) sql.run('CREATE INDEX IF NOT EXISTS chunks_unused ON chunks (unused_since) WHERE unused_since IS NOT NULL');
}

/** Brings the database up to date. Returns the rows its steps wrote, as far as the platform says: none when it was already. */
export function migrate(sql: Sql): number {
	let written = 0;
	const counted: Sql = {
		...sql,
		run: (query, ...params) => {
			const rows = sql.run(query, ...params);
			if (typeof rows === 'number') written += rows;
			return rows;
		}
	};
	sql.run('CREATE TABLE IF NOT EXISTS _migrations (n INTEGER PRIMARY KEY)');
	const done = new Set(sql.all<{ n: number }>('SELECT n FROM _migrations').map((r) => r.n));
	MIGRATIONS.forEach((script, n) => {
		// `undefined`: a number held for a migration on another branch (see 27 and 28), neither run nor recorded.
		if (script === undefined || done.has(n)) return;
		sql.tx(() => {
			if (typeof script === 'function') script(counted);
			else runEach(counted, script);
			counted.run('INSERT INTO _migrations (n) VALUES (?)', n);
		});
	});
	return written;
}

import { agentFolderLevel, agentReaches, agentSees } from '@oxidian/access';
import type { AgentsGet, OthersSeeAnswer } from '@oxidian/protocol';
import { AGENT_EDITOR, type Reader } from './access';
import type { AgentPrivacy } from './agent-privacy';
import type { AgentReader } from './agents';
import type { Files } from './files';
import type { People } from './people';
import type { FileRow } from './rows';
import type { Sharing } from './sharing';
import type { Sql } from './sql';

/*
	──────────────────────────────
	  Does an AI of mine get it?
	──────────────────────────────
	For the person who looks at a file or a folder: whether one of their own accesses that work now gets it, or what keeps it back
	from the one that comes nearest. What can't be told is left out.

	→ KEY: only ever about the asker's own accesses, and files the asker sees.
	→ KEY: asking gives nothing to anybody (`AgentMade.asking`).
*/

/** From what comes nearest to getting it. */
const NEAREST: readonly AgentsGet[] = [true, 'new', 'private', 'hidden', 'no-folder'];
/** The most looks at a file by an access that one question may take; what is left then is left out. */
const MAX_LOOKS = 5_000;

/**
 * @param paths - of files, there or not
 * @param folders - each asked about for a new file right in it
 */
export function agentsGet(
	{ sql, files, sharing, people, agentPrivacy }: { sql: Sql; files: Files; sharing: Sharing; people: People; agentPrivacy: AgentPrivacy },
	asker: Reader,
	paths: readonly string[],
	folders: readonly string[]
): NonNullable<OthersSeeAnswer['agents']> {
	const accesses = people.agents.working().filter((reader) => reader.person === asker.person);

	/** Null: it can't be told. */
	const gets = (reader: AgentReader, row: FileRow): AgentsGet | null => {
		const { agent, person } = reader;
		if (agentFolderLevel(row.path, agent.folders) === 'hidden') return 'no-folder';
		if (row.scope !== 'vault' || agentSees(row.path, agent) === 'hidden') return 'hidden';
		if (sharing.level(reader, row) !== 'hidden') return true;
		// Kept from this one access, for what somebody did with it.
		if (sql.all('SELECT 1 FROM access WHERE file_id = ? AND person_id = ?', row.file_id, AGENT_EDITOR + agent.agentId).length) return null;
		if (agentPrivacy.waitsToBeSeen(row, person, agent.agentId)) return 'new';
		return agent.includePrivate ? null : 'private';
	};
	/** Of a new file right in a folder, once it is over its first moment. */
	const getsNew = ({ agent, person }: AgentReader, folder: string): AgentsGet | null => {
		if (agentFolderLevel(folder, agent.folders) === 'hidden') return 'no-folder';
		if (agentReaches(folder, agent) === 'hidden') return 'hidden';
		if (agent.includePrivate) return true;
		if (agentPrivacy.marks(person, `${folder}/new`)) return 'private';
		return people.others(person).some((other) => sharing.newFile(person, other, { in: folder }) === 'either') ? null : true;
	};

	let looks = 0;
	const nearest = (says: (reader: AgentReader) => AgentsGet | null): AgentsGet | null => {
		if ((looks += accesses.length) > MAX_LOOKS) return null;
		const all = accesses.map(says);
		return all.includes(true) ? true : all.includes(null) ? null : (NEAREST.find((one) => all.includes(one)) ?? 'no-folder');
	};
	const ofFile = (path: string): AgentsGet | null => {
		const row = files.seenAt(asker, path);
		return row ? nearest((reader) => gets(reader, row)) : 'not-there';
	};
	return sharing.agentMade.asking(() => ({ files: byPath(paths, ofFile), folders: byPath(folders, (folder) => nearest((reader) => getsNew(reader, folder))) }));
}

const byPath = (paths: readonly string[], says: (path: string) => AgentsGet | null): Record<string, AgentsGet> =>
	Object.fromEntries(paths.flatMap((path) => ((one) => (one === null ? [] : [[path, one]]))(says(path))));

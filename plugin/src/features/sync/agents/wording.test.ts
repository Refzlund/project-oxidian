import { describe, expect, test } from 'bun:test'
import { agentSees } from '@oxidian/access'
import { isSecretFile } from '@oxidian/paths'
import { ERROR_MESSAGES, NO_END, SyncError, type Agent, type AgentChange, type AgentChat, type AgentLogEntry, type Claim, type Lane, type LaneFile } from '@oxidian/protocol'
import {
	agentLine,
	agentState,
	changeLine,
	chatLine,
	chatRef,
	chatsPart,
	chatTitle,
	claimTitle,
	countryName,
	cut,
	discardConfirm,
	discardLeft,
	errorText,
	exactConfirm,
	folderLines,
	foldersSummary,
	give,
	isOldServer,
	keepChoices,
	laneLine,
	laneStateText,
	listed,
	logLine,
	machineLine,
	mergedNotice,
	nameProblem,
	neverIncluded,
	noChats,
	othersLine,
	reachLine,
	refusesNoEnd,
	requestsLine,
	runsOut,
	shortIds,
	splitChanges,
	splitQuiet,
	UPDATE_SERVER,
	waitsUntil,
	wholeName,
	whatComes,
	wholeVaultWarning,
	whoText
} from './wording'

const NOW = Date.UTC(2026, 11, 22, 12)
const MIN = 60_000
const DAY = 86_400_000

const agent = (more: Partial<Agent> = {}): Agent => ({
	agentId: 'a1',
	personId: 'me',
	name: 'Claude',
	color: '#e8590c',
	folders: [{ path: 'Site', level: 'edit' }],
	includePrivate: false,
	created: NOW - 5 * DAY,
	keyMade: NOW - 5 * DAY,
	expires: NOW + 25 * DAY,
	ended: null,
	machines: [{ deviceId: 'm1', name: 'cloud-1', created: NOW - DAY, lastSeen: NOW - 5 * MIN }],
	working: [],
	unseen: 0,
	deletesHeldUntil: null,
	...more
})

describe("an access's line", () => {
	test('quiet, working, and not joined yet', () => {
		expect(agentLine(agent({ unseen: 1 }), NOW)).toBe('Last used 5 minutes ago · 1 file since you last looked · ends in 25 days')
		expect(agentLine(agent({ working: [{ folder: 'Site', at: NOW }, { folder: '', at: NOW }] }), NOW)).toBe('In use in Site and the whole vault · ends in 25 days')
		expect(agentLine(agent({ machines: [] }), NOW)).toBe('Not used yet · ends in 25 days')
	})

	test('nobody listed, but its key is older than what the server remembers: not said to be unused', () => {
		const old = agent({ machines: [], keyMade: NOW - 91 * DAY, expires: NO_END })
		expect(agentLine(old, NOW)).toBe('Not used for 90 days')
		expect(othersLine(old, 'Basia', NOW)).toBe('Given by Basia · not used for 90 days')
	})

	test('a server from before 0.5 makes it wait: said while it does, and by no other server', () => {
		const waiting = { ...agent(), limitedUntil: NOW + MIN } as Agent
		expect(agentState(waiting, NOW)).toBe('waiting')
		expect(agentLine(waiting, NOW)).toStartWith('Made to wait by your server · last used')
		expect(agentState(waiting, NOW + MIN)).toBe('quiet')
		expect(waitsUntil(agent(), NOW)).toBeNull()
		expect(waitsUntil({ ...agent(), limitedUntil: null } as Agent, NOW)).toBeNull()
	})

	test('one without an end says nothing of ending (mutant: "in 63199 days")', () => {
		expect(agentLine(agent({ expires: NO_END }), NOW)).toBe('Last used 5 minutes ago')
		expect(othersLine(agent({ expires: NO_END }), 'Basia', NOW)).toBe('Given by Basia · last used 5 minutes ago')
	})

	test('requests are counted only where the server says them', () => {
		expect(requestsLine(agent({ requestsToday: 1204 }))).toBe('Requests today: 1,204')
		expect(requestsLine(agent({ requestsToday: 0 }))).toBe('Requests today: 0')
		expect(requestsLine(agent())).toBeNull()
	})

	test('stopped by a brake, until the brake is over', () => {
		const held = agent({ deletesHeldUntil: NOW + MIN })
		expect(agentState(held, NOW)).toBe('deletes-held')
		expect(agentLine(held, NOW)).toStartWith('Its deletes are stopped · last used')
		expect(agentState(held, NOW + 2 * MIN)).toBe('quiet')
	})

	test('run out and ended come before anything else', () => {
		const out = agent({ expires: NOW, working: [{ folder: 'Site', at: NOW }], deletesHeldUntil: NOW + MIN })
		expect(agentLine(out, NOW)).toBe('Ended by itself just now. Change it to give it more time.')
		expect(agentLine({ ...out, ended: NOW - 3 * MIN }, NOW)).toBe('Ended 3 minutes ago')
	})

	test('another person’s says whose, and nothing about what it has', () => {
		const line = othersLine(agent(), 'Basia', NOW)
		expect(line).toBe('Given by Basia · last used 5 minutes ago · ends in 25 days')
		expect(line).not.toContain('Site')
	})

	test('how long is left', () => {
		expect([25 * DAY, 1.4 * DAY, 5 * 3_600_000, 1000].map((left) => runsOut(NOW + left, NOW))).toEqual(['in 25 days', 'in a day', 'in 5 hours', 'in 1 hour'])
	})
})

test('what the chosen folders amount to, warning when it can write nowhere', () => {
	expect(foldersSummary([])).toBe('Chats see nothing yet.')
	expect(foldersSummary([{ path: 'Site', level: 'read' }, { path: 'Site/A', level: 'edit' }])).toBe('Chats can read and edit Site/A. They can only read the rest of Site.')
	expect(foldersSummary([{ path: '', level: 'read' }])).toContain("can't write anywhere")
	expect(foldersSummary([{ path: 'Site', level: 'edit' }, { path: 'Site/Old', level: 'read' }])).toBe('Chats can read and edit Site. They can only read Site/Old.')
})

test('"Propose changes" is said as what it means, and never as the two rights it is made of', () => {
	const pair = [{ path: 'Site', level: 'read' }, { path: 'Site/Lanes', level: 'edit' }] as const
	expect(foldersSummary(pair)).toBe('Chats can read Site and propose changes: each piece of work goes into a lane, and you merge what you want.')
	expect(folderLines(pair)).toEqual([{ path: 'Site', text: 'Site: propose changes' }])
	expect(foldersSummary([{ path: '', level: 'read' }, { path: 'Lanes', level: 'edit' }])).toContain('files at the very top of the vault, in no folder, stay as they are')
	expect(foldersSummary([...pair, { path: 'Log', level: 'read' }, { path: 'Site/Docs', level: 'edit' }])).toStartWith('Chats can read and edit Site/Docs. They can read the rest of Site and propose changes: ')
})

test('what an access reaches, on one line', () => {
	expect(reachLine([{ path: '', level: 'edit' }])).toBe('The whole vault (read and edit)')
	expect(reachLine([{ path: '', level: 'edit' }, { path: 'Diary', level: 'hidden' }])).toBe('The whole vault (read and edit), except Diary')
	expect(reachLine([{ path: 'Site', level: 'read' }, { path: 'Site/Lanes', level: 'edit' }, { path: 'Log', level: 'read' }])).toBe('Site (propose changes) and Log (read only)')
})

test('an access to the whole vault gets the first name still free', () => {
	expect(wholeName([])).toBe('AI')
	expect(wholeName(['ai', 'AI 2', 'Claude'])).toBe('AI 3')
})

test('what comes along is said wherever the whole vault is given: a password in a note is no login file', () => {
	// (By name only, and never a note: what the sentence says is what the server does.)
	expect(['.env', 'key.pem', 'Passwords.md', 'logins.txt', 'Accounts.xlsx'].map((name) => isSecretFile(name))).toEqual([true, true, false, false, false])
	for (const text of [give(false), neverIncluded(), neverIncluded(['.scratch'])]) expect(text).toContain('A password in any other note or file is included.')
	for (const text of [give(false), give(true)]) expect(text).toContain('what others share with you')
})

test('with Private files: what is said to stay out is what the code keeps out, and Private is not among it', () => {
	const all = { folders: [{ path: '', level: 'edit' as const }, { path: 'Diary', level: 'hidden' as const }], hidden: ['.scratch'] }
	expect(['Site/Passwords.md', 'Site/.scratch/a.md', 'Diary/a.md', 'Site/.obsidian/a.md', 'Site/.other/a.md', 'Site/key.pem'].map((path) => agentSees(path, all))).toEqual(['edit', 'edit', 'hidden', 'hidden', 'hidden', 'hidden'])
	for (const text of [give(true), whatComes([], true).join(' ')]) {
		expect(text).toContain('files you marked Private, with any passwords or other secrets in them.')
		expect(text).toContain('a folder you leave out, a hidden folder such as .obsidian, and a name known for logins (.env, *.pem…).')
		expect(text).not.toContain('Never included')
		// What it copies word for word is seen as well: nothing here may say otherwise.
		expect(text).toContain('what the AI writes into a file others can already see, they see, also when it copies from a Private one')
		expect(text).not.toContain('own words')
		expect(text).toContain('the company that runs the AI gets what a chat reads')
	}
	expect(whatComes(['.scratch'], true).join(' ')).toContain("a hidden folder such as .obsidian that you didn't add")
})

test('no chat listed: unused only when nothing says otherwise', () => {
	expect(noChats(agent(), { machines: 0, unknown: 0 }, NOW)).toBe('No chat has used it yet.')
	// A computer whose program named no chat; and files from before the server kept chats.
	for (const use of [{ machines: 1, unknown: 0 }, { machines: 0, unknown: 37 }]) expect(noChats(agent(), use, NOW)).toBe('It was used, but no chat has said which one it is.')
	expect(noChats(agent({ keyMade: NOW - 91 * DAY }), { machines: 0, unknown: 0 }, NOW)).toBe('Not used for 90 days.')
})

describe('chats', () => {
	const chat = (more: Partial<AgentChat> = {}): AgentChat => ({ id: '4f3c2a1b-0000', kind: 'chat', name: 'Fix the header', deviceId: 'm1', machine: 'cloud-1', first: NOW - DAY, last: NOW - 5 * MIN, files: 3, unseen: 1, ...more })

	test('each kind says what it is, and only what is known of it', () => {
		expect([chat(), chat({ name: undefined }), chat({ kind: 'connection', name: 'Claude Desktop' }), chat({ kind: 'unnamed', name: undefined }), chat({ kind: 'unnamed', name: 'Codex' })].map(chatTitle)).toEqual([
			'Fix the header',
			'A chat without a name',
			'Claude Desktop',
			"Chats that didn't say which they are",
			'Codex, not known which chat'
		])
		expect(chatLine(chat(), NOW)).toBe('Chat · on cloud-1 · last there 5 minutes ago · 3 files, 1 new to you')
		// Requests with the key alone come from no computer anyone knows.
		expect(chatLine(chat({ kind: 'connection', deviceId: 'tools-a1', machine: 'Agent tools', files: 0, unseen: 0 }), NOW)).toBe('Connection over MCP, usually one chat · last there 5 minutes ago · changed nothing')
	})

	test('ids are shown short, and longer where two would read the same', () => {
		const short = shortIds(['4f3c2a1b-1111', '4f3c2a1b-2222', 'session_01ABCDEFGHJK', '9', 'a_12345678', 'b_12345678'])
		expect([...short.entries()].sort()).toEqual([
			['4f3c2a1b-1111', '4f3c2a1b-111'],
			['4f3c2a1b-2222', '4f3c2a1b-222'],
			['9', '9'],
			// The same but for the word in front: whole, or nobody could tell them apart.
			['a_12345678', 'a_12345678'],
			['b_12345678', 'b_12345678'],
			['session_01ABCDEFGHJK', '01ABCDEF']
		])
	})

	const ref = (id: string) => id.toUpperCase()
	const change = (by?: AgentChange['by']): AgentChange => ({ fileId: 'f', path: 'Site/a.md', action: 'deleted', first: NOW - DAY, last: NOW - MIN, ...(by ? { by } : {}) })

	test('a file: who it was, which few it may have been, or nothing when nobody can say', () => {
		const at = { action: 'changed' as const, last: NOW }
		expect(whoText([{ chats: ['a'], ...at }], ref)).toBe('by A')
		expect(whoText([{ chats: ['a'], ...at }, { chats: ['b'], ...at }], ref)).toBe('by A and B')
		expect(whoText([{ chats: ['a', 'b'], ...at }], ref)).toBe('by one of these chats: A or B')
		expect(whoText([{ chats: ['c'], ...at }, { chats: ['a', 'b'], ...at }], ref)).toBe('by C; also by one of these chats: A or B')
		expect(whoText(undefined, ref)).toBeNull()
		expect(whoText([], ref)).toBeNull()
	})

	test("in one chat's list a file says that chat's own part, and what isn't sure is said to be so", () => {
		const both = change([{ chats: ['b'], action: 'deleted', last: NOW - MIN }, { chats: ['a'], action: 'new', last: NOW - DAY }])
		expect(chatsPart(both, 'a', ref)).toEqual({ action: 'new', last: NOW - DAY, who: 'also changed by B' })
		expect(chatsPart(both, 'b', ref)).toEqual({ action: 'deleted', last: NOW - MIN, who: 'also changed by A' })
		expect(chatsPart(change([{ chats: ['a', 'b'], action: 'changed', last: 5 }]), 'a', ref).who).toBe("this chat or B: it isn't known which")
		// What is sure comes before what may be (mutant: the first entry it is in).
		expect(chatsPart(change([{ chats: ['a', 'b'], action: 'deleted', last: 9 }, { chats: ['a'], action: 'changed', last: 5 }]), 'a', ref)).toEqual({ action: 'changed', last: 5, who: null })
		expect(chatsPart(change(), 'a', ref)).toEqual({ action: 'deleted', last: NOW - MIN, who: null })
	})

	test('a chat within a sentence', () => {
		expect(chatRef(chat(), '4f3c2a1b')).toBe('Fix the header (4f3c2a1b)')
		expect(chatRef({ id: '4f3c2a1b-0000' }, '4f3c2a1b')).toBe('chat 4f3c2a1b')
		expect(chatRef(chat({ kind: 'unnamed', name: undefined }), 'x')).toBe("a chat on cloud-1 that didn't say which")
		expect(chatRef({ id: 'tools-a1', kind: 'unnamed', machine: 'Agent tools' }, 'x')).toBe("a chat that didn't say which")
	})

	test('those not heard of for a week are apart; one exactly a week old is among them', () => {
		const last = [NOW, NOW - 7 * DAY + 1, NOW - 7 * DAY, NOW - 30 * DAY]
		expect(splitQuiet(last, (n) => n, NOW)).toEqual({ recent: last.slice(0, 2), quiet: last.slice(2) })
	})
})

test("others' texts: on one line, without what turns the direction, and cut to size", () => {
	expect(cut('a\n\u202eb\u0000  c')).toBe('a b c')
	expect(cut('x'.repeat(100), 10)).toBe(`${'x'.repeat(9)}…`)
	expect(cut('12345', 5)).toBe('12345')
	// Whole characters, never half of one.
	expect(cut('😀😀😀', 2)).toBe('😀…')
})

test('what is kept out is said, and what is still open inside it (mutant: leaving hidden folders out)', () => {
	expect(foldersSummary([{ path: '', level: 'edit' }, { path: 'Diary', level: 'hidden' }])).toBe("Chats can read and edit the whole vault. They can't see Diary.")
	const nested = [{ path: '', level: 'read' }, { path: 'Diary', level: 'hidden' }, { path: 'Diary/Agent', level: 'edit' }, { path: 'Health', level: 'hidden' }] as const
	expect(foldersSummary(nested)).toBe("Chats can read and edit Diary/Agent. They can only read the rest of the vault. They can't see the rest of Diary and Health.")
})

test('the whole vault is warned about, a folder is not', () => {
	expect(wholeVaultWarning([{ path: '', level: 'read' }])).toContain('also what others share with you and what you add later')
	expect(wholeVaultWarning([{ path: '', level: 'edit' }, { path: 'Diary', level: 'hidden' }])).not.toBeNull()
	expect(wholeVaultWarning([{ path: '', level: 'hidden' }, { path: 'Site', level: 'edit' }])).toBeNull()
})

test('its computers, and requests that came without one', () => {
	const machine = { deviceId: 'm1', name: 'cloud-1', created: NOW - 3 * 3_600_000, lastSeen: NOW - MIN, country: 'DE', build: '0.4.0', chats: ['a', 'b'] }
	expect(machineLine(machine, NOW)).toEqual({ name: 'cloud-1', desc: 'Last there a minute ago · joined 3 hours ago · 2 chats · Germany · version 0.4.0' })
	expect(machineLine({ ...machine, deviceId: 'tools-a1', name: 'Agent tools' }, NOW).name).toBe('Requests without the program')
	expect(countryName('?!')).toBe('?!')
})

test('every kind of thing written down has a sentence, and none shows undefined', () => {
	const kinds: AgentLogEntry['kind'][] = ['made', 'edited', 'new-key', 'ended', 'joined', 'refused', 'deletes-held', 'limited']
	for (const kind of kinds) expect(logLine({ at: NOW, kind })).toMatch(/^[^<>]+\.$/)
	expect(logLine({ at: NOW, kind: 'joined', detail: 'cloud-1 (DE)' })).toBe('A new computer joined: cloud-1 (DE).')
	expect(logLine({ at: NOW, kind: 'refused', detail: '3' })).toBe('An agent tried something it may not do, 3 times in an hour. Nothing happened.')
	// Two brakes under one name: only one of them ends by itself within the hour.
	expect(logLine({ at: NOW, kind: 'limited', detail: 'history' })).toContain('no more of it could be kept for you')
	expect(logLine({ at: NOW, kind: 'limited' })).toContain('made to wait')
})

test('a changed file says where it is and where it was', () => {
	const change = { fileId: 'f', path: 'Site/b.md', action: 'moved' as const, from: 'Old/a.md', first: NOW, last: NOW - MIN }
	expect(changeLine(change, NOW)).toBe('Site · was Old/a.md · a minute ago')
	expect(changeLine({ ...change, path: 'b.md', action: 'new', from: undefined }, NOW)).toBe('top of the vault · a minute ago')
	// One exactly as old as the last look was in it.
	expect(splitChanges([change, { ...change, fileId: 'g', last: 5 }], 5).fresh.map((c) => c.fileId)).toEqual(['f'])
})

describe('refusals', () => {
	test('a server from before agents says how to go on; a missing agent on a new one does not', () => {
		expect(isOldServer(new SyncError('not-found'))).toBe(true)
		expect(isOldServer(new SyncError('forbidden'))).toBe(false)
		expect(isOldServer(new Error('not-found'))).toBe(false)
		expect(errorText(new SyncError('not-found'), 'exact')).toBe(UPDATE_SERVER)
		expect(errorText(new SyncError('not-found'), 'agent')).toBe("That access isn't there any more.")
	})
	test('who may do it instead', () => {
		expect(errorText(new SyncError('forbidden'), 'exact')).toContain('Only an admin')
		expect(errorText(new SyncError('forbidden'), 'exact-off')).toContain('whoever turned this on')
		expect(errorText(new SyncError('forbidden'), 'claim')).toContain('or an admin')
		expect(errorText(new SyncError('conflict'), 'new-agent')).toContain('no more than you have')
		// (An edit's "conflict" isn't about how many there are.)
		expect(errorText(new SyncError('conflict'), 'agent')).not.toContain('no more than')
		expect(errorText(new Error('boom'), 'lane')).toBe('boom')
	})
	test('no end, refused: only by a server that is too old, and only when none was asked for', () => {
		expect(refusesNoEnd(new SyncError('bad-request'), null)).toBe(true)
		expect(refusesNoEnd(new SyncError('bad-request'), 30)).toBe(false)
		expect(refusesNoEnd(new SyncError('bad-request'), undefined)).toBe(false)
		expect(refusesNoEnd(new SyncError('network'), null)).toBe(false)
	})
})

test('names: needed, and as long as the server takes', () => {
	expect(nameProblem('  ')).toBe('Give it a name.')
	expect(nameProblem('Claude')).toBeNull()
	expect(nameProblem('x'.repeat(1000))).toContain('too long')
})

test('a list of names is cut short', () => {
	expect(listed(['a'])).toBe('a')
	expect(listed(['a', 'b', 'c'])).toBe('a, b and c')
	expect(listed(['a', 'b', 'c', 'd', 'e', 'f'], 3)).toBe('a, b and 4 more')
})

test('folders: how many notes go on working as before, and who has one', () => {
	expect(exactConfirm('Logs', 0)).not.toContain('already in it')
	expect(exactConfirm('Logs', 0)).toContain('on an older one, a new note made there stays on that device, without a message')
	expect(exactConfirm('Logs', 1)).toContain('The note already in it goes on')
	expect(exactConfirm('Logs', 12)).toContain('The 12 notes already in it go on')
	expect(claimTitle({ name: 'Claude' } as Claim)).toBe('Free this folder (an agent with “Claude” has it)')
})

test("a file nobody can merge: why, and no way to choose the lane's", () => {
	const file: LaneFile = { path: 'a.md', change: 'new', state: 'conflict', version: 'v' }
	expect(keepChoices(file, 'Site').map((c) => c.value)).toEqual(['', 'lane', 'base'])
	expect(keepChoices({ ...file, blocked: 'exact-folder' }, 'Site').map((c) => c.value)).toEqual(['', 'base'])
	expect(laneStateText({ ...file, blocked: 'exact-folder' }, 'Site')).toBe(ERROR_MESSAGES['exact-folder'])
})

test('lanes: whose, what a merge did, and what discarding does', () => {
	const lane = { name: 'redesign', base: 'Site', folder: 'Lab/Lanes/redesign', by: 'Claude', agentId: 'a1', created: NOW - MIN, files: 3 } as Lane
	expect(laneLine(lane, NOW)).toBe('Changes to Site · 3 files · opened a minute ago by an agent with “Claude”')
	expect(laneLine({ ...lane, agentId: null, by: 'Basia', files: 0 }, NOW)).toBe('Changes to Site · nothing changed yet · opened a minute ago by Basia')
	// Down to the chat, where the server kept it; one of a few, where it isn't known which.
	const chats = [{ id: '4f3c2a1b-1', kind: 'chat' as const, name: 'Header' }, { id: '77aa88bb-2' }]
	expect(laneLine({ ...lane, chats: chats.slice(0, 1) }, NOW)).toEndWith('by Header (4f3c2a1b), with “Claude”')
	expect(laneLine({ ...lane, chats }, NOW)).toEndWith('by one of these chats: Header (4f3c2a1b) or chat 77aa88bb, with “Claude”')
	expect(discardConfirm(lane)).toBe('What agents made in Lab/Lanes/redesign goes to Recently deleted for 30 days. Files anyone else put there stay. Site stays as it is.')
	expect(mergedNotice({ merged: ['a'], conflicts: [], refused: [], changed: [] }, 'Site')).toBe('1 file merged into Site.')
	expect(mergedNotice({ merged: [], conflicts: [{ path: 'b', change: 'changed', state: 'conflict', version: 'v' }], refused: ['c'], changed: [] }, 'Site')).toBe("Nothing was merged. 1 file changed in both places: choose which to keep. You can't change c in Site.")
	expect(discardConfirm({ ...lane, files: 0 })).toBe('Site stays as it is.')
	expect(discardLeft(2)).toBe('Nothing was discarded: 2 files changed while you were looking. Look again, then discard it.')
	expect(discardLeft(0)).toContain('the lane changed')
	const changed = [{ path: 'b', change: 'changed' as const, state: 'ready' as const, version: 'v' }]
	expect(mergedNotice({ merged: ['a'], conflicts: [], refused: [], changed }, 'Site')).toBe('1 file merged into Site. 1 file changed while you were looking, so it was left alone: look again, then merge.')
})

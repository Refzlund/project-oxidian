import { describe, expect, test } from 'bun:test'
import { ERROR_MESSAGES, SyncError, type Agent, type AgentLogEntry, type Claim, type Lane, type LaneFile } from '@oxidian/protocol'
import {
	agentLine,
	agentState,
	changeLine,
	claimTitle,
	countryName,
	discardConfirm,
	discardLeft,
	errorText,
	exactConfirm,
	foldersSummary,
	isOldServer,
	keepChoices,
	laneLine,
	laneStateText,
	listed,
	logLine,
	machineLine,
	mergedNotice,
	nameProblem,
	othersLine,
	runsOut,
	splitChanges,
	UPDATE_SERVER,
	wholeVaultWarning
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
	limitedUntil: null,
	...more
})

describe("an agent's line", () => {
	test('quiet, working, and not joined yet', () => {
		expect(agentLine(agent({ unseen: 1 }), NOW)).toBe('Last there 5 minutes ago · 1 file since you last looked · runs out in 25 days')
		expect(agentLine(agent({ working: [{ folder: 'Site', at: NOW }, { folder: '', at: NOW }] }), NOW)).toBe('Working in Site and the whole vault · runs out in 25 days')
		expect(agentLine(agent({ machines: [] }), NOW)).toBe('Not joined yet: give it its instruction · runs out in 25 days')
	})

	test('stopped by a brake, until the brake is over', () => {
		const held = agent({ deletesHeldUntil: NOW + MIN })
		expect(agentState(held, NOW)).toBe('deletes-held')
		expect(agentLine(held, NOW)).toStartWith('Its deletes are stopped · last there')
		expect(agentState(held, NOW + 2 * MIN)).toBe('quiet')
		expect(agentState(agent({ limitedUntil: NOW + MIN }), NOW)).toBe('limited')
		expect(agentState(agent({ limitedUntil: NOW }), NOW)).toBe('quiet')
	})

	test('run out and ended come before anything else', () => {
		const out = agent({ expires: NOW, working: [{ folder: 'Site', at: NOW }], deletesHeldUntil: NOW + MIN })
		expect(agentLine(out, NOW)).toBe('Ran out just now. Change it to give it more time.')
		expect(agentLine({ ...out, ended: NOW - 3 * MIN }, NOW)).toBe('Ended 3 minutes ago')
	})

	test('another person’s says whose, and nothing about what it has', () => {
		const line = othersLine(agent(), 'Basia', NOW)
		expect(line).toBe("Basia's agent · last there 5 minutes ago · runs out in 25 days")
		expect(line).not.toContain('Site')
	})

	test('how long is left', () => {
		expect([25 * DAY, 1.4 * DAY, 5 * 3_600_000, 1000].map((left) => runsOut(NOW + left, NOW))).toEqual(['in 25 days', 'in a day', 'in 5 hours', 'in 1 hour'])
	})
})

test('what the chosen folders amount to, warning when it can write nowhere', () => {
	expect(foldersSummary([])).toBe('It sees nothing yet.')
	expect(foldersSummary([{ path: 'Site', level: 'read' }, { path: 'Site/A', level: 'edit' }])).toBe('It can read and edit Site/A. It can only read the rest of Site.')
	expect(foldersSummary([{ path: '', level: 'read' }])).toContain("can't write anywhere")
	expect(foldersSummary([{ path: 'Site', level: 'edit' }, { path: 'Site/Old', level: 'read' }])).toBe('It can read and edit Site. It can only read Site/Old.')
})

test('what is kept out is said, and what is still open inside it (mutant: leaving hidden folders out)', () => {
	expect(foldersSummary([{ path: '', level: 'edit' }, { path: 'Diary', level: 'hidden' }])).toBe("It can read and edit the whole vault. Except Diary, which it can't see.")
	const nested = [{ path: '', level: 'read' }, { path: 'Diary', level: 'hidden' }, { path: 'Diary/Agent', level: 'edit' }, { path: 'Health', level: 'hidden' }] as const
	expect(foldersSummary(nested)).toBe("It can read and edit Diary/Agent. It can only read the rest of the vault. Except the rest of Diary and Health, which it can't see.")
})

test('the whole vault is warned about, a folder is not', () => {
	expect(wholeVaultWarning([{ path: '', level: 'read' }])).toContain('also what you add later')
	expect(wholeVaultWarning([{ path: '', level: 'edit' }, { path: 'Diary', level: 'hidden' }])).not.toBeNull()
	expect(wholeVaultWarning([{ path: '', level: 'hidden' }, { path: 'Site', level: 'edit' }])).toBeNull()
})

test('its computers, and requests that came without one', () => {
	const machine = { deviceId: 'm1', name: 'cloud-1', created: NOW - 3 * 3_600_000, lastSeen: NOW - MIN, country: 'DE', build: '0.4.0' }
	expect(machineLine(machine, NOW)).toEqual({ name: 'cloud-1', desc: 'Last there a minute ago · joined 3 hours ago · Germany · version 0.4.0' })
	expect(machineLine({ ...machine, deviceId: 'tools-a1', name: 'Agent tools' }, NOW).name).toBe('Requests without the program')
	expect(countryName('?!')).toBe('?!')
})

test('every kind of thing written down has a sentence, and none shows undefined', () => {
	const kinds: AgentLogEntry['kind'][] = ['made', 'edited', 'new-key', 'ended', 'joined', 'refused', 'deletes-held', 'limited']
	for (const kind of kinds) expect(logLine({ at: NOW, kind })).toMatch(/^[^<>]+\.$/)
	expect(logLine({ at: NOW, kind: 'joined', detail: 'cloud-1 (DE)' })).toBe('A new computer joined: cloud-1 (DE).')
	expect(logLine({ at: NOW, kind: 'refused', detail: '3' })).toBe('It tried something it may not do, 3 times in an hour. Nothing happened.')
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
		expect(errorText(new SyncError('not-found'), 'agent')).toBe("That agent isn't there any more.")
	})
	test('who may do it instead', () => {
		expect(errorText(new SyncError('forbidden'), 'exact')).toContain('Only an admin')
		expect(errorText(new SyncError('forbidden'), 'exact-off')).toContain('whoever turned this on')
		expect(errorText(new SyncError('forbidden'), 'claim')).toContain('or an admin')
		expect(errorText(new SyncError('conflict'), 'new-agent')).toContain('50 agents')
		// (An edit's "conflict" isn't about how many there are.)
		expect(errorText(new SyncError('conflict'), 'agent')).not.toContain('50')
		expect(errorText(new Error('boom'), 'lane')).toBe('boom')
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
	expect(claimTitle({ name: 'Claude' } as Claim)).toBe('Free this folder (Claude has it)')
})

test("a file nobody can merge: why, and no way to choose the lane's", () => {
	const file: LaneFile = { path: 'a.md', change: 'new', state: 'conflict', version: 'v' }
	expect(keepChoices(file, 'Site').map((c) => c.value)).toEqual(['', 'lane', 'base'])
	expect(keepChoices({ ...file, blocked: 'exact-folder' }, 'Site').map((c) => c.value)).toEqual(['', 'base'])
	expect(laneStateText({ ...file, blocked: 'exact-folder' }, 'Site')).toBe(ERROR_MESSAGES['exact-folder'])
})

test('lanes: whose, what a merge did, and what discarding does', () => {
	const lane = { name: 'redesign', base: 'Site', folder: 'Lab/Lanes/redesign', by: 'Claude', created: NOW - MIN, files: 3 } as Lane
	expect(laneLine(lane, NOW)).toBe("Claude's changes to Site · 3 files · opened a minute ago")
	expect(discardConfirm(lane)).toBe('What Claude made in Lab/Lanes/redesign goes to Recently deleted for 30 days. Files anyone else put there stay. Site stays as it is.')
	expect(mergedNotice({ merged: ['a'], conflicts: [], refused: [], changed: [] }, 'Site')).toBe('1 file merged into Site.')
	expect(mergedNotice({ merged: [], conflicts: [{ path: 'b', change: 'changed', state: 'conflict', version: 'v' }], refused: ['c'], changed: [] }, 'Site')).toBe("Nothing was merged. 1 file changed in both places: choose which to keep. You can't change c in Site.")
	expect(discardConfirm({ ...lane, files: 0 })).toBe('Site stays as it is.')
	expect(discardLeft(2)).toBe('Nothing was discarded: 2 files changed while you were looking. Look again, then discard it.')
	expect(discardLeft(0)).toContain('the lane changed')
	const changed = [{ path: 'b', change: 'changed' as const, state: 'ready' as const, version: 'v' }]
	expect(mergedNotice({ merged: ['a'], conflicts: [], refused: [], changed }, 'Site')).toBe('1 file merged into Site. 1 file changed while you were looking, so it was left alone: look again, then merge.')
})

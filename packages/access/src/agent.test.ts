import { expect, test } from 'bun:test';
import type { AgentFolder } from '@oxidian/protocol';
import { agentFolderLevel, agentMayWrite, agentReaches, agentSees } from './agent';

const folders: AgentFolder[] = [
	{ path: 'Projects/Site/Agents/Claude', level: 'edit' },
	{ path: 'Projects/Site', level: 'read' },
	{ path: 'Projects/Site/Private plans', level: 'hidden' }
];
/** What a workspace was given: folders, and the hidden ones chosen. */
const given = (folders: readonly AgentFolder[], hidden: string[] = []) => ({ folders, hidden });

test('the nearest folder decides, in any letter case, and what no folder covers is hidden', () => {
	expect(agentFolderLevel('Projects/Site/readme.md', folders)).toBe('read');
	expect(agentFolderLevel('projects/site/agents/CLAUDE/log.md', folders)).toBe('edit');
	expect(agentFolderLevel('Projects/Site/Private plans/a.md', folders)).toBe('hidden');
	expect(agentFolderLevel('Projects/Sitemap.md', folders)).toBe('hidden');
	expect(agentFolderLevel('Projects/Other/a.md', folders)).toBe('hidden');
	expect(agentFolderLevel('a.md', [])).toBe('hidden');
});

test('however an accent is stored, a folder is the same folder', () => {
	const [one, two] = ['Caf\u00e9', 'Cafe\u0301'];
	for (const [given, asked] of [
		[one, two],
		[two, one]
	]) {
		const kept: AgentFolder[] = [
			{ path: 'Work', level: 'edit' },
			{ path: `Work/${given}`, level: 'hidden' }
		];
		expect(agentFolderLevel(`Work/${asked.toUpperCase()}/plan.md`, kept)).toBe('hidden');
	}
	// The nearest one, also where a folder above it takes more characters to store.
	const both: AgentFolder[] = [
		{ path: 'e\u0301e\u0301e\u0301', level: 'edit' },
		{ path: '\u00e9\u00e9\u00e9/a', level: 'hidden' }
	];
	expect(agentFolderLevel('\u00e9\u00e9\u00e9/a/b.md', both)).toBe('hidden');
});

test("the whole vault ('') covers everything but what no agent sees", () => {
	const all = given([{ path: '', level: 'edit' }]);
	expect(agentSees('Notes/a.md', all)).toBe('edit');
	for (const path of ['.obsidian/plugins/x/main.js', '.oxidian/paired.json', '.trash/a.md', 'Notes/.env', 'Keys/id_rsa']) expect([path, agentSees(path, all)]).toEqual([path, 'hidden']);
	for (const path of ['.obsidian/app.json', 'Notes/../../etc.md', 'Notes/con.md', 'Notes/id_rsa']) expect([path, agentMayWrite(path, all)]).toEqual([path, false]);
	expect(agentMayWrite('Notes/a.md', all)).toBe(true);
});

test('read is not edit', () => {
	expect(agentMayWrite('Projects/Site/readme.md', given(folders))).toBe(false);
	expect(agentMayWrite('Projects/Site/Agents/Claude/log.md', given(folders))).toBe(true);
});

test('a chosen hidden folder has the level of the folder it is in, or its own, and none where nothing was given', () => {
	const site = given([{ path: 'Site', level: 'read' }, { path: 'Site/Work', level: 'edit' }, { path: 'Site/Diary', level: 'hidden' }, { path: 'Site/Docs/.scratch', level: 'edit' }], ['.scratch']);
	expect(['Site/.scratch/a.md', 'Site/Work/.scratch/a.md', 'Site/Docs/.scratch/a.md', 'Site/Diary/.scratch/a.md', 'Home/.scratch/a.md', 'Site/Work/.other/a.md'].map((path) => [agentSees(path, site), agentMayWrite(path, site)])).toEqual([
		['read', false],
		['edit', true],
		['edit', true],
		['hidden', false],
		['hidden', false],
		['hidden', false]
	]);
	// A folder with a level of its own is closed all the same until it is chosen.
	expect(agentSees('Site/Docs/.scratch/a.md', given(site.folders))).toBe('hidden');
	expect(['Site/.scratch', 'Site/Work/.scratch', 'Site/.other', 'Site/Diary'].map((folder) => agentReaches(folder, site))).toEqual(['read', 'edit', 'hidden', 'hidden']);
	// A folder may be called as a login file is.
	expect(agentReaches('Site/old.pem', site)).toBe('read');
});

test('a folder kept from an agent is kept under every name some computer opens it by, and a folder given is given by its own alone', () => {
	const folders = [
		{ path: 'Site', level: 'edit' },
		{ path: 'Site/Secret', level: 'hidden' },
		{ path: 'Site/Rules', level: 'read' },
		{ path: 'Masse', level: 'edit' }
	] as const;
	expect(agentFolderLevel('Site/ſecret/a.md', folders)).toBe('hidden');
	expect(agentMayWrite('Site/ſecret/a.md', given(folders))).toBe(false);
	expect(agentFolderLevel('Site/Ruleſ/a.md', folders)).toBe('read');
	expect(agentFolderLevel('Site/Secrets/a.md', folders)).toBe('edit');
	// Two folders of a German's, on most computers.
	expect(agentFolderLevel('Maße/a.md', folders)).toBe('hidden');
	expect(agentFolderLevel('masse/a.md', folders)).toBe('edit');
});

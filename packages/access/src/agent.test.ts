import { expect, test } from 'bun:test';
import type { AgentFolder } from '@oxidian/protocol';
import { agentFolderLevel, agentMayWrite, agentSees } from './agent';

const folders: AgentFolder[] = [
	{ path: 'Projects/Site/Agents/Claude', level: 'edit' },
	{ path: 'Projects/Site', level: 'read' },
	{ path: 'Projects/Site/Private plans', level: 'hidden' }
];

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
	const all: AgentFolder[] = [{ path: '', level: 'edit' }];
	expect(agentSees('Notes/a.md', all)).toBe('edit');
	for (const path of ['.obsidian/plugins/x/main.js', '.oxidian/paired.json', '.trash/a.md', 'Notes/.env', 'Keys/id_rsa']) expect([path, agentSees(path, all)]).toEqual([path, 'hidden']);
	for (const path of ['.obsidian/app.json', 'Notes/../../etc.md', 'Notes/con.md', 'Notes/id_rsa']) expect([path, agentMayWrite(path, all)]).toEqual([path, false]);
	expect(agentMayWrite('Notes/a.md', all)).toBe(true);
});

test('read is not edit', () => {
	expect(agentMayWrite('Projects/Site/readme.md', folders)).toBe(false);
	expect(agentMayWrite('Projects/Site/Agents/Claude/log.md', folders)).toBe(true);
});

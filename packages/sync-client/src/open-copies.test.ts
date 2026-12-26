import { expect, test } from 'bun:test';
import type { SharingEntry } from '@oxidian/protocol';
import { openCopies } from './open-copies';

const PLAN = 'We move the shop to the new street in spring. Anna asks the bank, and Bo finds a van for the shelves.\n';
const OTHER = 'The old boat was sold in summer, and Eve has its oars in the cellar until somebody asks for them again.\n';

/** Files by their paths, and who sees each: `marked`, Carl alone; `Basia` or `Carl`, one of them; or `theirs`, somebody else's. And what was read for it. */
async function find(files: Record<string, [text: string, who: 'marked' | 'Basia' | 'Carl' | 'nobody' | 'theirs']>, away: string[] = [], left: string[] = []): Promise<{ found: string[]; read: string[]; isMore: boolean }> {
	const read: string[] = [];
	const entries = Object.entries(files).map(([path, [, who]]): SharingEntry => {
		const isFor = (person: string, isSeen: boolean) => ({ person, level: isSeen ? ('edit' as const) : ('hidden' as const), pending: null, loosenAt: null, held: false });
		const access = [isFor('basia', who === 'Basia'), isFor('carl', who === 'Carl' || who === 'marked')];
		const mine = { access, property: false, settings: who === 'marked' ? [{ kind: 'file', target: path, level: 'hidden' } as const] : [], rules: [], waiting: false };
		return { fileId: path, path, owner: who === 'theirs' ? 'basia' : 'arthur', level: 'edit', ...(who === 'theirs' ? {} : { mine }) };
	});
	const { copies: found, isMore } = await openCopies({
		entries,
		left,
		here: (path) => (away.includes(path) ? null : { path, hash: files[path][0], size: files[path][0].length }),
		hasText: (path) => !/\.(xlsx|png)/.test(path),
		textOf: async (path) => (read.push(path), files[path][0]),
		headOf: async (path) => files[path][0].slice(0, 4)
	});
	return { found: found.map(({ path }) => path), read, isMore };
}

test('copies and backups of a marked file that somebody else sees, by name and by what is in them', async () => {
	const { found } = await find({
		'In/plan.md': [PLAN, 'marked'],
		'In/plan.md.bak': [`${PLAN}as it was\n`, 'Basia'],
		'In/plan 2.md': [PLAN.replace('spring', 'autumn'), 'Basia'],
		'Mirror/plan.md': [PLAN, 'Basia'],
		'Mirror/2026-11-03 Plan.txt': [PLAN, 'Basia'],
		// Of another matter, whatever its name; a copy with another name; one that nobody sees, or only who sees the marked one; somebody else's; and one that isn't here.
		'Work/plan.md': [OTHER, 'Basia'],
		'Work/plan of the year.md': [OTHER, 'Basia'],
		'Work/shop.md': [PLAN, 'Basia'],
		'Work/plans.md': [PLAN, 'Basia'],
		'Work/plan 3.md': [PLAN, 'nobody'],
		'Work/plan 6.md': [PLAN, 'Carl'],
		'Work/plan 4.md': [PLAN, 'theirs'],
		'Work/plan 5.md': [PLAN, 'Basia']
	}, ['Work/plan 5.md']);
	expect(found).toEqual(['In/plan 2.md', 'In/plan.md.bak', 'Mirror/2026-11-03 Plan.txt', 'Mirror/plan.md']);
});

test('what has no text: the same, or a backup’s name beside it', async () => {
	const { found } = await find({
		'In/budget.xlsx': ['PK34 the workbook of this year, as it is now', 'marked'],
		'In/budget.xlsx.bak': ['PK34 the workbook of this year, as it was before', 'Basia'],
		'In/budget 2.xlsx': ['PK34 the workbook of this year, as it was before', 'Basia'],
		'Else/budget 3.xlsx': ['PK34 the workbook of this year, as it is now', 'Basia'],
		'Else/budget.xlsx.bak': ['PK34 the workbook of somebody else, by the same name', 'Basia'],
		'In/budget.old.xlsx': ['a text that somebody called so, and not a workbook', 'Basia']
	});
	expect(found).toEqual(['Else/budget 3.xlsx', 'In/budget.xlsx.bak']);
});

test('notes of one template aren’t copies of each other, nor is one of a few words', async () => {
	const day = (what: string) => `# Meeting\n\n## Who was there and what was said\n\n${what}\n\n## What we agreed on and who does it until when\n\n`;
	// (All that were made from this one have a word of its name.)
	const short = (title: string, what: string) => `# ${title}\n\n## Wer war da und was wurde gesagt\n\n${what}\n\n## Was haben wir beschlossen und wer macht es bis wann\n\n`;
	const { found } = await find({
		'Work/Meeting.md': [day('Dan alone, about what he is paid from now on'), 'marked'],
		'Work/Meeting 2.md': [day('Carl and Eve were there, and the roof is to be mended'), 'Basia'],
		'Work/Meeting 3.md': [day('Eve told of the boat that she bought last year'), 'Basia'],
		'Work/Friday.md': [day('nobody had anything to tell of but the weather'), 'Basia'],
		'Work/Meeting 4.md': [day('Dan alone, about what he is paid from now on, and the year after that'), 'Basia'],
		'Tag/Team.md': [short('Team', 'Dan is paid more from now on'), 'marked'],
		...Object.fromEntries(['Team of Carl', 'Our Team', 'Team in May', 'Team notes'].map((name, i): [string, [string, 'Basia']] => [`Tag/${name}.md`, [short(name, `${['Carl', 'Eve', 'Bo', 'Anna'][i]} told of number${i}, place${i}, and what became${i} of thing${i} there${i}`), 'Basia']])),
		'Work/note.md': ['yes\n', 'marked'],
		'Else/note.md': ['yes\n', 'Basia']
	});
	expect(found).toEqual(['Work/Meeting 4.md']);
});

test('without a marked file nothing is read, and only files whose names go with one are', async () => {
	expect(await find({ 'a.md': [PLAN, 'Basia'], 'b/a.md': [PLAN, 'Basia'] })).toEqual({ found: [], read: [], isMore: false });
	const many = Object.fromEntries(Array.from({ length: 300 }, (_, i): [string, [string, 'Basia']] => [`Work/${i}.md`, [OTHER, 'Basia']]));
	expect(await find({ ...many, 'In/plan.md': [PLAN, 'marked'], 'In/plan.md.bak': [PLAN, 'Basia'] })).toEqual({ found: ['In/plan.md.bak'], read: [], isMore: false });
});

test('more than fifty: it says so, and the rest comes once those are left', async () => {
	const files = Object.fromEntries(Array.from({ length: 60 }, (_, i) => `plan${i} of the year`).flatMap((name): [string, [string, 'marked' | 'Basia']][] => [[`In/${name}.md`, [`${name}, ${PLAN}`, 'marked']], [`Keep/${name}.md`, [`${name}, ${PLAN}`, 'Basia']]]));
	const first = await find(files);
	expect([first.found.length, first.isMore]).toEqual([50, true]);
	const next = await find(files, [], first.found);
	expect([next.found.length, next.isMore, next.found.some((path) => first.found.includes(path))]).toEqual([10, false, false]);
});

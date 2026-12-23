import { expect, test } from 'bun:test';
import { ofAnyFiles, ofNewFiles, parseFilter, type Place } from './index';

/** 'yes', 'no', or 'either' when it can't be told. */
function says(filter: unknown, place: Place, of = ofNewFiles): string {
	const ast = parseFilter(filter, 'rule');
	if (!ast.ok) throw new Error(ast.error.error);
	const { yes, no } = of(ast.value, place);
	return yes && no ? 'either' : yes ? 'yes' : 'no';
}
const under = (folder: string, ...without: string[]): Place => ({ under: folder, without });

test('a rule about folders says what a new file in a folder, or anywhere below it, would get', () => {
	const cases: [unknown, string, string, string][] = [
		// filter, folder, a file in it, one anywhere below it
		['file.inFolder("Work")', 'Work', 'yes', 'yes'],
		['file.inFolder("work/")', 'Work/Site', 'yes', 'yes'],
		['file.inFolder("Work/Site")', 'Work', 'no', 'either'],
		['file.inFolder("Work")', 'Workshop', 'no', 'no'],
		['file.inFolder("Work")', '', 'no', 'either'],
		['file.inFolder("")', '', 'yes', 'yes'],
		['!file.inFolder("Shared")', 'Work', 'yes', 'yes'],
		['!file.inFolder("Shared")', '', 'yes', 'either'],
		['!file.inFolder("Shared", "Work/Out")', 'Work', 'yes', 'either'],
		['file.inFolder("Work") && !file.inFolder("Work/Out")', 'Work/Out', 'no', 'no'],
		[{ not: ['file.inFolder("Shared")', 'file.inFolder("Also")'] }, 'Also', 'no', 'no'],
		[{ or: ['file.inFolder("A")', { and: ['file.inFolder("B")'] }] }, 'B/C', 'yes', 'yes']
	];
	for (const [filter, folder, inside, below] of cases)
		expect([filter, folder, says(filter, { in: folder }), says(filter, under(folder))]).toEqual([filter, folder, inside, below]);
	// Said as text, a folder is as well known, but `file.folder` is that folder alone, spelled as it is.
	const asText: [string, string, string, string][] = [
		['!file.path.startsWith("Shared/")', 'Work', 'yes', 'yes'],
		['!file.path.startsWith("Shared/")', '', 'yes', 'either'],
		['file.folder != "Shared"', 'Work', 'yes', 'yes'],
		['file.folder != "Shared"', 'Shared/Deep', 'yes', 'yes'],
		['file.folder != "Shared"', '', 'yes', 'either'],
		['file.folder == "Shared"', 'Shared', 'yes', 'either'],
		['file.folder == ""', '', 'yes', 'either']
	];
	for (const [filter, folder, inside, below] of asText)
		expect([filter, folder, says(filter, { in: folder }), says(filter, under(folder))]).toEqual([filter, folder, inside, below]);
	expect(says('file.folder != "Shared/Mine"', under('', 'Shared'))).toBe('yes');
	// A folder left out isn't asked about, nor one in it.
	expect([says('!file.inFolder("Shared/Mine")', under('', 'Shared')), says('!file.inFolder("Shared")', under('', 'Shared/Mine'))]).toEqual(['yes', 'either']);
});

test('a new file has no tags or properties, and what goes by its name or type can’t be told', () => {
	const at: Place = { in: 'Work' };
	const cases: [string, string][] = [
		['file.hasTag("secret")', 'no'],
		['!file.hasTag("shared")', 'yes'],
		['status == "secret"', 'no'],
		['note.status != "open"', 'yes'],
		['file.tags.contains("secret")', 'no'],
		['!file.hasProperty("open") && file.inFolder("Work")', 'yes'],
		['file.name.contains("secret")', 'either'],
		['file.ext == "pdf"', 'either'],
		['file.path.startsWith("Work/")', 'yes'],
		['file.path.startsWith("work/deep/")', 'no'],
		['file.path.startsWith("Wor")', 'either'],
		['file.path.endsWith("Work/")', 'either'],
		['file.folder == "Work"', 'yes'],
		['"Shared" != file.folder', 'yes'],
		['file.folder == "work"', 'either'],
		['file.folder.contains("Work")', 'either'],
		['file.size > 10', 'either'],
		['file.inFolder("Work") == true', 'either'],
		['file.inFolder("Work") || file.name == "a.md"', 'yes'],
		['file.inFolder("Other") && file.name == "a.md"', 'no']
	];
	for (const [filter, answer] of cases) expect([filter, says(filter, at)]).toEqual([filter, answer]);
});

test('of files that are there already, what goes by their content can’t be told, and what goes by their folder can', () => {
	const cases: [string, string][] = [
		['file.hasTag("secret")', 'either'],
		['!file.hasTag("shared")', 'either'],
		['file.inFolder("Work")', 'yes'],
		['file.inFolder("Other") && file.hasTag("secret")', 'no'],
		['file.inFolder("Work") || file.hasTag("secret")', 'yes'],
		['file.folder == "Other"', 'no']
	];
	for (const [filter, answer] of cases) expect([filter, says(filter, { in: 'Work' }, ofAnyFiles)]).toEqual([filter, answer]);
});

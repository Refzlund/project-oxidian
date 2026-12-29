import { expect, test } from 'bun:test';
import { foldersInPlace, looksAtEachFully, type AtItsPlace, type KnownThere } from './where-it-was';

const file = (path: string, more: Partial<KnownThere> = {}): KnownThere => ({ path, missing: false, ...more });
const gone = (path: string): KnownThere => file(path, { missing: true });
/** Which of some folders are in place, and how many files were looked at for it. */
async function look(folders: string[], files: KnownThere[], at: (path: string) => AtItsPlace = () => 'same'): Promise<{ inPlace: string[]; looks: number }> {
	let looks = 0;
	const is = await foldersInPlace(folders, files, async ({ path }) => (looks++, at(path)));
	return { inPlace: folders.filter(is), looks };
}

test('one file that is as it was says it of its folder and of all above it, in any letter case', async () => {
	const files = [file('Mine/Diary/a.md'), file('Mine/b.md'), file('Work/c.md')];
	expect(await look(['mine/diary', 'Mine', 'Mine/Diary/new/deeper'], files)).toEqual({ inPlace: ['mine/diary', 'Mine', 'Mine/Diary/new/deeper'], looks: 2 });
	expect((await look(['Mine/Diary'], [gone('Mine/Diary/a.md'), file('Mine/b.md')])).inPlace).toEqual([]);
	expect((await look(['Mine/Diary'], [file('Mine/Diary/a.md')], () => 'other')).inPlace).toEqual([]);
});

test('a folder that nothing is known in is in place where the ones above it are', async () => {
	expect((await look(['New', 'Mine/New'], [file('Mine/b.md')])).inPlace).toEqual(['New', 'Mine/New']);
	expect((await look(['New', 'Mine/New'], [gone('Mine/b.md')])).inPlace).toEqual(['New']);
});

test('one file that is missing is enough for no, known already or found so now; one that was written in is not', async () => {
	const [a, b, c] = ['Mine/a.md', 'Mine/b.md', 'Mine/c.md'];
	expect((await look(['Mine', 'Mine/New'], [gone(a), file(b), file(c)])).inPlace).toEqual([]);
	expect((await look(['Mine'], [file(a), file(b), file(c)], (path) => (path === b ? 'nothing' : 'same'))).inPlace).toEqual([]);
	expect((await look(['Mine'], [file(a), file(b), file(c)], (path) => (path === b ? 'other' : 'same'))).inPlace).toEqual(['Mine']);
	expect((await look(['Mine/In'], [file('Mine/In/a.md'), gone(a)])).inPlace).toEqual([]);
	expect((await look(['Mine'], [file(a), gone('Work/b.md')])).inPlace).toEqual(['Mine']);
});

test('hidden files say nothing, of the folder they are in or of another', async () => {
	expect((await look(['Mine'], [gone('Mine/a.md'), file('Mine/.notes/x.md'), file('Mine/desktop.ini')])).inPlace).toEqual([]);
	expect((await look(['Mine/.notes', 'Mine/.notes/new'], [file('Mine/a.md'), gone('Mine/.notes/x.md'), file('Mine/.notes/y.md')])).inPlace).toEqual(['Mine/.notes', 'Mine/.notes/new']);
	expect((await look(['Mine/.notes'], [gone('Mine/a.md'), file('Mine/.notes/x.md')])).inPlace).toEqual([]);
});

test('up to 2000 files of a folder are all looked at; of more, and of many folders, some from either end and from all over', async () => {
	const named = (n: number) => Array.from({ length: n }, (_, i) => file(`Mine/${String(i).padStart(5, '0')}.md`));
	const without = (of: KnownThere[], ...gone: number[]) => look(['Mine'], of, (path) => (gone.some((i) => of[i].path === path) ? 'nothing' : 'same'));
	expect(await without(named(2000), 1234)).toEqual({ inPlace: [], looks: 2000 });
	expect(await without(named(5000))).toEqual({ inPlace: ['Mine'], looks: 2000 });
	for (const gone of [[0], [4999], Array.from({ length: 10 }, (_, i) => 2000 + i)]) expect((await without(named(5000), ...gone)).inPlace).toEqual([]);
	const many = Array.from({ length: 1500 }, (_, i) => Array.from({ length: 30 }, (_, j) => file(`${i}/${j}.md`))).flat();
	const all = await look(Array.from({ length: 1500 }, (_, i) => `${i}`), many);
	expect([all.inPlace.length, all.looks]).toEqual([1500, 30_000]);
});

test('so few folders that each is looked at as if it were alone: with one more, a file that is gone may be missed', async () => {
	const files = Array.from({ length: 1500 }, (_, i) => file(`Diary/${String(i).padStart(4, '0')}.md`));
	const isGone = (n: number) => (path: string): AtItsPlace => (path === files[n].path ? 'nothing' : 'same');
	const misses = async (folders: string[]) => {
		let missed = 0;
		for (let n = 0; n < files.length; n += 101) if ((await look(folders, files, isGone(n))).inPlace.includes('Diary')) missed++;
		return missed;
	};
	const few = ['Diary', 'diary', ...Array.from({ length: 9 }, (_, i) => `Other ${i}`)];
	expect([looksAtEachFully(few), await misses(few)]).toEqual([true, 0]);
	// (Those above count, too.)
	const more = ['Diary', ...Array.from({ length: 9 }, (_, i) => `Other/${i}`)];
	expect(looksAtEachFully(more)).toBe(false);
	expect(await misses([...more, ...Array.from({ length: 10 }, (_, i) => `More/${i}`)])).toBeGreaterThan(0);
	expect(looksAtEachFully(['Diary', ...Array.from({ length: 8 }, (_, i) => `Other/${i}`)])).toBe(true);
});

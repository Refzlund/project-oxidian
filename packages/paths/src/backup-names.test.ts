import { expect, test } from 'bun:test';
import { backedUp, isBackupOf, isCompanion } from './backup-names';

test('a whole name with something before or after it is a backup’s, a swap file’s or a lock’s', () => {
	for (const name of ['a.md.bak', 'a.md~', 'a.md.old', 'a.md.old.md', 'A.MD.BAK', 'a.md.2026-12-25', 'a.md.~1~', 'a.md.sb-1a2b-c3', 'a.md (1)', '.a.md.swp', '.a.md', '#a.md#', '.#a.md', '_a.md', 'backup-a.md', 'Backup of a.md', 'Copy of a.md', '.~lock.a.md#', 'a.md.tmp', 'a.md.tmp.1234']) expect([name, isBackupOf(name, 'a.md')]).toEqual([name, true]);
	expect(isBackupOf('~$a.xlsx', 'a.xlsx')).toBe(true);
	expect(isBackupOf('My notes.md.bak', 'My notes.md')).toBe(true);
	expect(isBackupOf('Makefile.bak', 'Makefile')).toBe(true);
	expect(isBackupOf('Makefile~', 'Makefile')).toBe(true);
	expect(isBackupOf('å.ø.md.bak', 'Å.ø.md')).toBe(true);
});

test('one in place of its ending', () => {
	for (const name of ['a.bak', 'a.old', 'a.backup', 'a.bak2', 'A.BAK', 'Backup of a.wbk', 'Sikkerhedskopi af a.xlk']) expect([name, isBackupOf(name, 'a.md')]).toEqual([name, true]);
	for (const name of ['a.old.md', 'a.bak.md', 'A.Backup2.MD', 'a.old 2.md', 'a_old.md', 'a-bak.md', 'a (backup).md']) expect([name, isBackupOf(name, 'a.md')]).toEqual([name, true]);
	for (const [name, of] of [['a.old.csv', 'a.md'], ['a.v2.md', 'a.md'], ['a.older.md', 'a.md'], ['a old.md', 'a.md'], ['a-older.md', 'a.md'], ['a (older).md', 'a.md']] as const) expect([name, isBackupOf(name, of)]).toEqual([name, false]);
	expect(isBackupOf('a.old', 'a.bak')).toBe(false);
	expect(isBackupOf('a.bak', 'b.md')).toBe(false);
});

test('any other name is another file’s', () => {
	for (const [name, of] of [['ba.md', 'a.md'], ['a.md', 'a'], ['a.md', 'a.md'], ['a.mdx', 'a.md'], ['b.md.bak', 'a.md'], ['Work plan.md', 'plan.md'], ['Team-plan.md', 'plan.md'], ['📅 plan.md', 'plan.md'], ['(draft) plan.md', 'plan.md'], ['Backup plan.md', 'plan.md'], ['a.csv', 'a.md'], ['a 2.md', 'a.md'], ['a.md', 'a.md.bak']] as const) expect([name, isBackupOf(name, of)]).toEqual([name, false]);
	// An ordinary name asks for no file at all.
	for (const name of ['plan.md', 'Work plan.md', '2026-12-25 Meeting.md', 'photo (2).png', '.gitignore', 'a']) expect([name, backedUp(name)]).toEqual([name, { names: [], stem: null }]);
});

test('the notes that Oxidian keeps beside a PDF', () => {
	for (const name of ['a.pdf.annotations.md', 'In/A.PDF.annotations 51-100.md']) expect([name, isCompanion(name)]).toEqual([name, true]);
	for (const name of ['a.annotations.md', 'a.pdf.md', 'a.pdf.annotations.md.bak', 'a.pdf.annotations 2.md']) expect([name, isCompanion(name)]).toEqual([name, false]);
	expect(isBackupOf('a.pdf.annotations 51-100.md', 'a.pdf')).toBe(true);
});

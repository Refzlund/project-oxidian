import { describe, expect, test } from 'bun:test'
import type { PathSetting, SharingTree } from '@oxidian/protocol'
import { moveWarning, newArrivals, ownerCss, privateFolderOf, theirsInPrivate } from './guards'

const settings: PathSetting[] = [
	{ kind: 'folder', target: 'Journal', level: 'hidden' },
	{ kind: 'folder', target: 'Journal/Deep', level: 'hidden' },
	{ kind: 'file', target: 'abc', level: 'hidden' }
]
const name = (id: string) => ({ basia: 'Basia', carl: 'Carl' })[id] ?? 'someone'

describe('which Private folder', () => {
	test('the nearest marked folder, in any letter case; never the folder itself or a lookalike', () => {
		expect(privateFolderOf('Journal/a.md', settings)).toBe('Journal')
		expect(privateFolderOf('journal/deep/b.md', settings)).toBe('Journal/Deep')
		expect(privateFolderOf('Journal', settings)).toBeNull()
		expect(privateFolderOf('Journalism/c.md', settings)).toBeNull()
	})
})

describe("other people's files in my Private folders", () => {
	const tree: SharingTree = {
		now: 0,
		settings,
		entries: [
			{ fileId: '1', path: 'Journal/Mine.md', owner: 'arthur', level: 'edit' },
			{ fileId: '2', path: 'Journal/Hers.md', owner: 'basia', level: 'edit' },
			{ fileId: '3', path: 'Journal/Deep/His.md', owner: 'carl', level: 'read' },
			{ fileId: '4', path: 'Open/Hers.md', owner: 'basia', level: 'edit' }
		]
	}
	const found = theirsInPrivate(tree, 'arthur')

	test('only theirs, only inside, with the nearest folder', () => {
		expect(found).toEqual([
			{ fileId: '2', path: 'Journal/Hers.md', owner: 'basia', folder: 'Journal' },
			{ fileId: '3', path: 'Journal/Deep/His.md', owner: 'carl', folder: 'Journal/Deep' }
		])
	})

	test('arrivals are announced per owner and folder, and the first look announces nothing', () => {
		expect(newArrivals(found, null)).toEqual([])
		expect(newArrivals(found, new Set(['3']))).toEqual([{ owner: 'basia', folder: 'Journal', count: 1 }])
		expect(newArrivals(found, new Set(found.map((f) => f.fileId)))).toEqual([])
		// Moved (a folder renamed): the same file, not news.
		const moved = found.map((f) => ({ ...f, path: f.path.replace('Journal', 'Diary'), folder: f.folder.replace('Journal', 'Diary') }))
		expect(newArrivals(moved, new Set(found.map((f) => f.fileId)))).toEqual([])
	})

	test('the labels are one CSS rule per file, for both explorers, with anything unusual hex-escaped', () => {
		const css = ownerCss([{ fileId: 'x', path: 'Journal/"Odd".md', owner: 'basia', folder: 'Journal' }], () => "Basia's · Shared")
		expect(css).toContain('.nav-file-title[data-path="Journal/\\22 Odd\\22 .md"]::after')
		expect(css).toContain('.nn-file[data-path="Journal/\\22 Odd\\22 .md"] .nn-file-name::after')
		expect(css).toContain('content: "Basia\\27 s \\b7  Shared"')
	})

	test("a name built to end the string can't add a rule of its own", () => {
		const evil = 'x"\r}[data-path^="Divorce"]{background:url(//her.site/d)}\f\\'
		const css = ownerCss([{ fileId: 'x', path: 'Journal/a.md', owner: 'basia', folder: 'Journal' }], () => evil)
		// One rule, one block: every brace, quote and line break of the name is inside the escaped string.
		expect(css.split('{').length).toBe(2)
		expect(css.split('}').length).toBe(2)
		expect(/[\r\f]/.test(css)).toBe(false)
		// Two selectors' two quotes each and the content's two: none from the name.
		expect(css.match(/"/g)?.length).toBe(6)
	})
})

describe('move warnings', () => {
	test('my file moved out of a Private folder', () => {
		expect(moveWarning('Journal/a.md', 'Open/a.md', 'arthur', 'arthur', settings, name)).toBe(
			'Moving a.md out of Journal will share it in 30 seconds. Move it back to keep it private.'
		)
		// Not knowing whose it is counts as mine: the warning errs towards saying it.
		expect(moveWarning('Journal/a.md', 'Open/a.md', null, 'arthur', settings, name)).not.toBeNull()
	})

	test("someone else's file moved into a Private folder", () => {
		expect(moveWarning('Open/b.md', 'Journal/b.md', 'basia', 'arthur', settings, name)).toBe(
			"b.md is Basia's: it stays theirs and stays shared, even in your Private folder Journal."
		)
	})

	test('moves inside, between Private folders, or of the folder itself say nothing', () => {
		expect(moveWarning('Journal/a.md', 'Journal/Deep/a.md', 'arthur', 'arthur', settings, name)).toBeNull()
		expect(moveWarning('Open/a.md', 'Other/a.md', 'arthur', 'arthur', settings, name)).toBeNull()
		expect(moveWarning('Journal/x/a.md', 'Diary/x/a.md', 'arthur', 'arthur', settings, name, new Map([['Journal', 'Diary']]))).toBeNull()
		// A different folder renamed at the same moment doesn't excuse leaving this one.
		expect(moveWarning('Journal/a.md', 'Diary/a.md', 'arthur', 'arthur', settings, name, new Map([['Other', 'Diary']]))).not.toBeNull()
	})
})

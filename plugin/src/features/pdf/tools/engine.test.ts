import { describe, expect, test } from 'bun:test'
import { corpusFile } from '../testing/corpus'
import { readEncryption } from '../write/load'
import { pageText, readWithPdfjs, testReencoder } from '../write/pdfjs-in-tests'
import * as engine from './engine'
import { checkInPlace, limitsOutcome } from './in-place'
import { passwordRole } from '../write/password-role'

/** Pages a PDF.js reader sees, opened with a password when given. */
async function pagesOf(bytes: Uint8Array, password?: string): Promise<number> {
	const pdf = await readWithPdfjs(bytes, password)
	const count = pdf.numPages
	await pdf.destroy()
	return count
}

describe('may a page tool rewrite the original?', () => {
	test('a plain PDF and one with form fields may', async () => {
		expect(await checkInPlace((await corpusFile('text')).bytes)).toMatchObject({ kind: 'allowed', limited: false })
		expect(await checkInPlace((await corpusFile('acroForm')).bytes)).toMatchObject({ kind: 'allowed' })
	})

	test('a signed PDF and an XFA form never may', async () => {
		expect(await checkInPlace((await corpusFile('signed')).bytes)).toMatchObject({ kind: 'refused', refusal: 'signed' })
		expect(await checkInPlace((await corpusFile('xfa')).bytes)).toMatchObject({ kind: 'refused', refusal: 'xfa' })
	})

	test('a protected PDF needs its password first, then may, with limits that need the owner password', async () => {
		const file = await corpusFile('encrypted')
		expect(await checkInPlace(file.bytes)).toMatchObject({ kind: 'needs-password', wrong: false })
		expect(await checkInPlace(file.bytes, 'nope')).toMatchObject({ kind: 'needs-password', wrong: true })
		expect(await checkInPlace(file.bytes, file.password!.user)).toMatchObject({ kind: 'allowed', limited: true })
		expect(await limitsOutcome(file.bytes, { user: file.password!.user })).toBe('lost')
		expect(await limitsOutcome(file.bytes, { user: file.password!.user, owner: 'wrong' })).toBe('wrong-owner')
		expect(await limitsOutcome(file.bytes, file.password!)).toBe('kept')
	})
})

describe('what a tool does about a password', () => {
	test('an open input says nothing; a protected one keeps its password unless asked to drop it', () => {
		expect(engine.passwordChoice(false, undefined, true)).toEqual({})
		expect(engine.passwordChoice(true, { user: 'u' }, true)).toEqual({ password: 'u', keepPassword: { user: 'u' } })
		expect(engine.passwordChoice(true, { user: 'u', owner: 'o' }, true)).toEqual({ password: 'o', keepPassword: { user: 'u', owner: 'o' } })
		expect(engine.passwordChoice(true, { user: 'u' }, false)).toEqual({ password: 'u', dropPassword: true })
		// An empty open password with no owner password: the limits can't be kept, so the copy is open (the dialog says so).
		expect(engine.passwordChoice(true, { user: '' }, true)).toEqual({ password: '', dropPassword: true })
		expect(engine.passwordChoice(true, { user: '', owner: 'o' }, true)).toEqual({ password: 'o', keepPassword: { user: '', owner: 'o' } })
	})

	test('a merge takes the first open password, else the first known owner password, else nothing to keep', () => {
		const limits = { printing: false, modifying: false, copying: false, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: true } as const
		const open = { encryption: { encrypted: false } }
		const limitedOnly = { encryption: { encrypted: true, permissions: limits }, passwords: { user: '' } }
		const limitedWithOwner = { encryption: { encrypted: true, permissions: limits }, passwords: { user: '', owner: 'o1' } }
		const locked = { encryption: { encrypted: true, permissions: limits }, passwords: { user: 'u2' } }
		const lockedWithOwner = { encryption: { encrypted: true, permissions: limits }, passwords: { user: 'u3', owner: 'o3' } }

		expect(engine.mergeProtection([open, open])).toEqual({})
		expect(engine.mergeProtection([open, limitedOnly])).toEqual({ dropPasswords: true })
		expect(engine.mergeProtection([limitedWithOwner, locked])).toEqual({ protect: { userPassword: 'u2' } })
		expect(engine.protectionSource([limitedWithOwner, locked])).toBe(locked)
		expect(engine.mergeProtection([limitedOnly, limitedWithOwner])).toEqual({ protect: { userPassword: '', ownerPassword: 'o1', permissions: limits } })
		expect(engine.mergeProtection([lockedWithOwner])).toEqual({ protect: { userPassword: 'u3', ownerPassword: 'o3', permissions: limits } })
	})
})

describe('the tools on the corpus, read back with PDF.js', () => {
	test('organising a protected PDF keeps it protected, with its limits when the owner password is known', async () => {
		const file = await corpusFile('encrypted')
		const output = await engine.organise(file.bytes, [{ kind: 'delete', pages: [1] }], engine.passwordChoice(true, file.password, true))
		expect(output.map).toEqual([null, 1, 2])
		const encryption = await readEncryption(output.bytes)
		expect(encryption).toMatchObject({ encrypted: true, permissions: { printing: false, copying: false } })
		expect(await pagesOf(output.bytes, file.password!.user)).toBe(2)
	})

	test('rotating turns only the chosen pages and keeps every page where it was', async () => {
		const file = await corpusFile('text')
		const output = await engine.rotate(file.bytes, [2], 90, {})
		expect(output.map).toEqual([1, 2, 3])
		const pdf = await readWithPdfjs(output.bytes)
		expect([(await pdf.getPage(1)).rotate, (await pdf.getPage(2)).rotate]).toEqual([0, 90])
		await pdf.destroy()
	})

	test('crop, then Remove crop with the box it kept, gives the page back its box', async () => {
		const file = await corpusFile('text')
		const cropped = await engine.crop(file.bytes, [1], [100, 100, 400, 500], {})
		const pdf = await readWithPdfjs(cropped.bytes)
		expect((await pdf.getPage(1)).view).toEqual([100, 100, 400, 500])
		await pdf.destroy()
		const restored = await engine.removeCrop(cropped.bytes, cropped.previous, {})
		const back = await readWithPdfjs(restored.bytes)
		expect((await back.getPage(1)).view).toEqual((await (await readWithPdfjs(file.bytes)).getPage(1)).view)
		await back.destroy()
	})

	test('split every four pages makes parts whose maps say where each page went', async () => {
		const file = await corpusFile('outline')
		const parts = await engine.split(file.bytes, { kind: 'every', size: 4 }, {})
		expect(parts.map((part) => part.pages)).toEqual([
			[1, 2, 3, 4],
			[5, 6]
		])
		expect(parts[1].map).toEqual([null, null, null, null, 1, 2])
		expect(await pageText(parts[1].bytes, 1)).toContain('Outline page 5')
	})

	test('the outline’s headings are what Split at headings splits at', async () => {
		const file = await corpusFile('outline')
		expect(await engine.pdfShape(file.bytes)).toEqual({
			pages: 6,
			headings: [
				{ title: 'Chapter 1', page: 1 },
				{ title: 'Chapter 2', page: 4 }
			]
		})
	})

	test('merge joins the chosen pages in order, each input with its map into the merged file', async () => {
		const text = await corpusFile('text')
		const outline = await corpusFile('outline')
		const { bytes, maps } = await engine.merge(
			[
				{ bytes: text.bytes, pages: [3, 1], title: 'Text' },
				{ bytes: outline.bytes, title: 'Outline' }
			],
			{}
		)
		expect(maps[0]).toEqual([2, null, 1])
		expect(maps[1]).toEqual([3, 4, 5, 6, 7, 8])
		expect(await pagesOf(bytes)).toBe(8)
	})

	test('compressing a scan makes it smaller and never touches the input', async () => {
		const file = await corpusFile('scanned')
		const before = file.bytes.slice()
		const result = await engine.compress(file.bytes, 'screen', await testReencoder(), {})
		expect(result.smaller).toBe(true)
		expect(result.after).toBeLessThan(result.before)
		expect(file.bytes).toEqual(before)
		expect(await pagesOf(result.bytes)).toBe(2)
	})

	test('page numbers and a watermark keep every page where it was, and show on the page', async () => {
		const file = await corpusFile('text')
		const numbered = await engine.pageNumbers(file.bytes, { format: 'page-of' }, {})
		expect(numbered.map).toEqual([1, 2, 3])
		expect(await pageText(numbered.bytes, 2)).toContain('Page 2 of 3')
		const marked = await engine.watermark(file.bytes, { text: 'DRAFT', pages: 'odd' }, {})
		expect(await pageText(marked.bytes, 1)).toContain('DRAFT')
		expect(await pageText(marked.bytes, 2)).not.toContain('DRAFT')
	})

	test('merging a protected PDF keeps its open password, its owner password and its limits', async () => {
		const file = await corpusFile('encrypted')
		const text = await corpusFile('text')
		const encryption = await readEncryption(file.bytes)
		const options = engine.mergeProtection([{ encryption: { encrypted: false } }, { encryption, passwords: file.password! }])
		const { bytes } = await engine.merge([{ bytes: text.bytes, title: 'Text' }, { bytes: file.bytes, password: file.password!.owner, title: 'Locked' }], options)
		await expect(pagesOf(bytes)).rejects.toThrow()
		expect(await pagesOf(bytes, file.password!.user)).toBe(6)
		expect(await passwordRole(bytes, file.password!.owner)).toBe('owner')
		expect((await readEncryption(bytes)).permissions).toMatchObject({ printing: false, copying: false })
	})

	test('a password added opens only with it; removing it leaves an open copy', async () => {
		const file = await corpusFile('text')
		const locked = await engine.protect(file.bytes, { userPassword: 'pw' })
		expect((await readEncryption(locked)).encrypted).toBe(true)
		await expect(pagesOf(locked)).rejects.toThrow()
		await expect(pagesOf(locked, 'wrong')).rejects.toThrow()
		expect(await pagesOf(locked, 'pw')).toBe(3)
		const open = await engine.unprotect(locked, 'pw')
		expect((await readEncryption(open)).encrypted).toBe(false)
	})
})

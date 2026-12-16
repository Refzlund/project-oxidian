import { describe, expect, test } from 'bun:test'
import { PDFDocument } from '@cantoo/pdf-lib'
import { corpusFile } from '../testing/corpus'
import { cipherOf, hasForms, hasXfa, isOwnerPassword, isSigned, openForWrite, PasswordError, permissionsFromP, readEncryption } from './load'

describe('loading pdf-lib', () => {
	test('load.ts reaches pdf-lib only through import(), so importing it at start-up evaluates nothing', async () => {
		const source = await Bun.file(new URL('./load.ts', import.meta.url)).text()
		const staticImports = source.match(/^import(?! type)[^\n]*['"]@cantoo\/pdf-lib['"]/gm) ?? []
		expect(staticImports).toEqual([])
		expect(source).toContain("import('@cantoo/pdf-lib')")
	})
})

describe('openForWrite', () => {
	test('a plain PDF opens and says it is not encrypted', async () => {
		const { bytes } = await corpusFile('text')
		const { doc, encryption } = await openForWrite(bytes)
		expect(doc.getPageCount()).toBe(3)
		expect(encryption).toEqual({ encrypted: false })
	})

	test('an encrypted PDF needs its password, refuses a wrong one, and reports cipher and limits', async () => {
		const { bytes, password } = await corpusFile('encrypted')
		await expect(openForWrite(bytes)).rejects.toMatchObject({ reason: 'needed' })
		await expect(openForWrite(bytes, 'nope')).rejects.toBeInstanceOf(PasswordError)
		const opened = await openForWrite(bytes, password!.user)
		expect(opened.doc.getPageCount()).toBe(3)
		expect(opened.encryption.cipher).toBe('AES-256')
		expect(opened.encryption.permissions).toMatchObject({ printing: false, copying: false, modifying: false })
		// The owner password opens it too.
		expect((await openForWrite(bytes, password!.owner)).doc.getPageCount()).toBe(3)
	})

	test('a file with an empty open password opens without one', async () => {
		const doc = await PDFDocument.load((await corpusFile('text')).bytes)
		doc.encrypt({ userPassword: '', ownerPassword: 'owner', permissions: { copying: false } })
		const { doc: opened, encryption } = await openForWrite(await doc.save())
		expect(opened.getPageCount()).toBe(3)
		expect(encryption.permissions?.copying).toBe(false)
	})

	test.each([
		['AES-128', {}],
		['RC4-128', { allowWeakCryptography: true }]
	] as const)('a %s file opens and names its cipher', async (algorithm, extra) => {
		const doc = await PDFDocument.load((await corpusFile('text')).bytes)
		doc.encrypt({ userPassword: 'pw', ownerPassword: 'owner', algorithm, ...extra })
		const saved = await doc.save()
		expect((await readEncryption(saved)).cipher).toBe(algorithm)
		expect((await openForWrite(saved, 'pw')).doc.getPageCount()).toBe(3)
	})

	test('the owner password is told from the open password and from a wrong one', async () => {
		const { bytes, password } = await corpusFile('encrypted')
		expect(await isOwnerPassword(bytes, password!.owner, password!.user)).toBe(true)
		expect(await isOwnerPassword(bytes, password!.user, password!.user)).toBe(false)
		expect(await isOwnerPassword(bytes, 'wrong', password!.user)).toBe(false)
	})
})

describe('what a PDF holds', () => {
	test('signed: only the file whose signature field holds a signature', async () => {
		for (const name of ['signed', 'text', 'acroForm', 'xfa'] as const) {
			const { doc } = await openForWrite((await corpusFile(name)).bytes)
			expect([name, isSigned(doc)]).toEqual([name, name === 'signed'])
		}
	})

	test('XFA: only the file whose AcroForm carries /XFA', async () => {
		for (const name of ['xfa', 'acroForm', 'text'] as const) {
			const { doc } = await openForWrite((await corpusFile(name)).bytes)
			expect([name, hasXfa(doc)]).toEqual([name, name === 'xfa'])
		}
	})

	test('forms: files with fields or field widgets, and not plain text', async () => {
		for (const name of ['acroForm', 'xfa', 'signed', 'text', 'mixed'] as const) {
			const { doc } = await openForWrite((await corpusFile(name)).bytes)
			expect([name, hasForms(doc)]).toEqual([name, name !== 'text' && name !== 'mixed'])
		}
	})
})

describe('encryption values', () => {
	test('/P bits become named permissions (ISO 32000-2 table 22)', () => {
		// Everything allowed: bits 3–6 and 9–12 set, the rest of the high bits set as the standard asks.
		expect(permissionsFromP(-4)).toEqual({
			printing: 'highResolution',
			modifying: true,
			copying: true,
			annotating: true,
			fillingForms: true,
			contentAccessibility: true,
			documentAssembly: true
		})
		// Only low-resolution printing (bit 3) and form filling (bit 9).
		expect(permissionsFromP(-3904 + (1 << 2) + (1 << 8))).toMatchObject({ printing: 'lowResolution', copying: false, fillingForms: true })
	})

	test('the cipher is read from /V, /Length and the crypt filter', () => {
		expect(cipherOf('Standard', 5, 256, 'AESV3')).toBe('AES-256')
		expect(cipherOf('Standard', 4, 128, 'AESV2')).toBe('AES-128')
		expect(cipherOf('Standard', 4, 128, 'V2')).toBe('RC4-128')
		expect(cipherOf('Standard', 2, 128, undefined)).toBe('RC4-128')
		expect(cipherOf('Standard', 1, undefined, undefined)).toBe('RC4-40')
		expect(cipherOf('Adobe.PubSec', 5, 256, 'AESV3')).toBe('unknown')
	})
})

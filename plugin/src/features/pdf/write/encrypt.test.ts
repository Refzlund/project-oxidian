import { describe, expect, test } from 'bun:test'
import { PDFDocument } from '@cantoo/pdf-lib'
import { corpusFile } from '../testing/corpus'
import { addPassword, keepsPermissions, OwnerPasswordNeededError, reencryptLike, removePassword, requirePasswordChoice } from './encrypt'
import { openForWrite, PasswordError, readEncryption } from './load'
import { readWithPdfjs } from './pdfjs-in-tests'

/** PDF.js's permission flags (`PermissionFlag`): what a reader with the open password may do. */
const print = 4
const copy = 16

/** What PDF.js says a reader may do (null means no limits at all). */
async function permissionsOf(bytes: Uint8Array, password: string): Promise<number[] | null> {
	const pdf = await readWithPdfjs(bytes, password)
	const permissions = await pdf.getPermissions()
	await pdf.destroy()
	return permissions
}

/** A tool's output from an encrypted original: decrypted and saved as pdf-lib does. */
async function toolOutput(name: 'encrypted'): Promise<Uint8Array> {
	const { bytes, password } = await corpusFile(name)
	const { doc } = await openForWrite(bytes, password!.user)
	doc.removePage(2)
	return doc.save()
}

describe('addPassword', () => {
	test('AES-256: other readers need the password, and the limits apply', async () => {
		const { bytes } = await corpusFile('text')
		const locked = await addPassword(bytes, { userPassword: 'open', ownerPassword: 'owner', permissions: { copying: false } })
		expect((await readEncryption(locked)).cipher).toBe('AES-256')
		await expect(readWithPdfjs(locked)).rejects.toThrow()
		await expect(readWithPdfjs(locked, 'nope')).rejects.toThrow()
		const allowed = await permissionsOf(locked, 'open')
		expect(allowed).toContain(print)
		expect(allowed).not.toContain(copy)
	})

	test('without an owner password nothing is limited (the open password would lift any limit)', async () => {
		const locked = await addPassword((await corpusFile('text')).bytes, { userPassword: 'open', permissions: { copying: false } })
		expect((await readEncryption(locked)).permissions?.copying).toBe(true)
	})

	test('re-protecting an already protected file needs its current password', async () => {
		const { bytes, password } = await corpusFile('encrypted')
		await expect(addPassword(bytes, { userPassword: 'new' })).rejects.toBeInstanceOf(PasswordError)
		const relocked = await addPassword(bytes, { userPassword: 'new' }, password!.user)
		expect((await readWithPdfjs(relocked, 'new')).numPages).toBe(3)
	})
})

describe('removePassword', () => {
	test('the copy opens without a password; a wrong password removes nothing', async () => {
		const { bytes, password } = await corpusFile('encrypted')
		const open = await removePassword(bytes, password!.user)
		expect((await readEncryption(open)).encrypted).toBe(false)
		expect((await readWithPdfjs(open)).numPages).toBe(3)
		await expect(removePassword(bytes, 'wrong')).rejects.toBeInstanceOf(PasswordError)
	})
})

describe('reencryptLike', () => {
	test('with the owner password: same open password, same limits', async () => {
		const { bytes, password } = await corpusFile('encrypted')
		const copy_ = await reencryptLike(bytes, await toolOutput('encrypted'), password!)
		expect(await keepsPermissions(bytes, password!)).toBe(true)
		await expect(readWithPdfjs(copy_)).rejects.toThrow()
		const allowed = await permissionsOf(copy_, password!.user)
		expect(allowed).not.toContain(print)
		expect(allowed).not.toContain(copy)
		expect((await readWithPdfjs(copy_, password!.owner)).numPages).toBe(2)
	})

	test('with only the open password: the open password stays and the limits go', async () => {
		const { bytes, password } = await corpusFile('encrypted')
		const passwords = { user: password!.user }
		expect(await keepsPermissions(bytes, passwords)).toBe(false)
		const copy_ = await reencryptLike(bytes, await toolOutput('encrypted'), passwords)
		await expect(readWithPdfjs(copy_)).rejects.toThrow()
		const info = await readEncryption(copy_)
		expect(info.cipher).toBe('AES-256')
		expect(info.permissions).toMatchObject({ printing: 'highResolution', copying: true, modifying: true })
	})

	test('a wrong owner password counts as not knowing it', async () => {
		const { bytes, password } = await corpusFile('encrypted')
		expect(await keepsPermissions(bytes, { user: password!.user, owner: 'guess' })).toBe(false)
	})

	test('a file that only limits what can be done keeps its limits only with the owner password', async () => {
		// Review, 2026-12-13: with no open password and no owner password, pdf-lib refused with its own error.
		const doc = await PDFDocument.load((await corpusFile('text')).bytes)
		doc.encrypt({ userPassword: '', ownerPassword: 'owner', permissions: { printing: false } })
		const original = await doc.save({ useObjectStreams: false })
		const output = await (await openForWrite(original)).doc.save()
		await expect(reencryptLike(original, output, { user: '' })).rejects.toThrow(OwnerPasswordNeededError)
		await expect(reencryptLike(original, output, { user: '', owner: 'wrong' })).rejects.toThrow(OwnerPasswordNeededError)
		const kept = await reencryptLike(original, output, { user: '', owner: 'owner' })
		expect((await readWithPdfjs(kept)).numPages).toBeGreaterThan(0)
		expect((await readEncryption(kept)).permissions?.printing).toBe(false)
		// Every tool says so before doing any work.
		expect(() => requirePasswordChoice({ encrypted: true }, { keepPassword: { user: '' } })).toThrow(OwnerPasswordNeededError)
	})

	test('an unencrypted original leaves the output as it is', async () => {
		const { bytes } = await corpusFile('text')
		const output = await (await PDFDocument.load(bytes)).save()
		expect(await reencryptLike(bytes, output, { user: '' })).toBe(output)
	})

	test('an RC4 original gets AES-256, an AES-128 one keeps AES-128', async () => {
		for (const [algorithm, expected] of [
			['RC4-128', 'AES-256'],
			['AES-128', 'AES-128']
		] as const) {
			const doc = await PDFDocument.load((await corpusFile('text')).bytes)
			doc.encrypt({ userPassword: 'pw', ownerPassword: 'owner', algorithm, allowWeakCryptography: true })
			// Without object streams, so only the cipher is tested here: the object-stream case has its own test below.
			const original = await doc.save({ useObjectStreams: false })
			const output = await (await openForWrite(original, 'pw')).doc.save()
			expect((await readEncryption(await reencryptLike(original, output, { user: 'pw', owner: 'owner' }))).cipher).toBe(expected)
		}
	})

	test('a file decrypted from an object-stream original reads back as unencrypted (pdf-lib defect worked around)', async () => {
		const doc = await PDFDocument.load((await corpusFile('text')).bytes)
		doc.encrypt({ userPassword: 'pw' })
		// Object streams put the trailer in a cross-reference stream: the case pdf-lib gets wrong (load.ts).
		const original = await doc.save({ useObjectStreams: true })
		const output = await removePassword(original, 'pw')
		expect((await readEncryption(output)).encrypted).toBe(false)
		expect((await openForWrite(output)).doc.getPageCount()).toBe(3)
		// Nothing of the old encryption is left in the copy.
		expect(new TextDecoder('latin1').decode(output)).not.toContain('/Encrypt')
		expect((await reencryptLike(original, output, { user: 'pw' })).length).toBeGreaterThan(0)
	})
})

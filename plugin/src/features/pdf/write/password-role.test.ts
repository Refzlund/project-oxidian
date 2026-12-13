import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { PDFDocument } from '@cantoo/pdf-lib'
import { corpusFile } from '../testing/corpus'
import { openForWrite } from './load'
import { md5, passwordRole, rc4, unlockingWith } from './password-role'

type Algorithm = 'AES-256' | 'AES-128' | 'RC4-128' | 'RC4-40'

/** The corpus text file protected with these passwords and cipher, limits on. */
async function protectedWith(algorithm: Algorithm, user: string, owner: string): Promise<Uint8Array> {
	const doc = await PDFDocument.load((await corpusFile('text')).bytes, { updateMetadata: false })
	doc.encrypt({ userPassword: user, ownerPassword: owner, algorithm, allowWeakCryptography: true, permissions: { printing: false, copying: false } })
	return doc.save({ useObjectStreams: false })
}

describe('which password was typed', () => {
	test('the corpus file (AES-256): its open password, its owner password, and neither', async () => {
		const file = await corpusFile('encrypted')
		expect(await passwordRole(file.bytes, file.password!.user)).toBe('user')
		expect(await passwordRole(file.bytes, file.password!.owner)).toBe('owner')
		expect(await passwordRole(file.bytes, 'nope')).toBe('unknown')
		expect(await passwordRole(file.bytes, '')).toBe('unknown')
	})

	for (const algorithm of ['AES-256', 'AES-128', 'RC4-128', 'RC4-40'] as const) {
		test(`${algorithm}: pdf-lib opens with both, and this tells them apart`, async () => {
			const bytes = await protectedWith(algorithm, 'öffnen', 'Besitzer-1')
			// The premise: both open the file, so pdf-lib alone can't say which was typed.
			await openForWrite(bytes, 'öffnen')
			await openForWrite(bytes, 'Besitzer-1')
			expect(await passwordRole(bytes, 'öffnen')).toBe('user')
			expect(await passwordRole(bytes, 'Besitzer-1')).toBe('owner')
			expect(await passwordRole(bytes, 'Besitzer-2')).toBe('unknown')
		})
	}

	test('a file that opens without a password: the empty password is its open password', async () => {
		const bytes = await protectedWith('AES-256', '', 'owner-only')
		expect(await passwordRole(bytes, '')).toBe('user')
		expect(await passwordRole(bytes, 'owner-only')).toBe('owner')
		const rc4Bytes = await protectedWith('RC4-128', '', 'owner-only')
		expect(await passwordRole(rc4Bytes, '')).toBe('user')
		expect(await passwordRole(rc4Bytes, 'owner-only')).toBe('owner')
	})

	test('the same password twice is the open password', async () => {
		expect(await passwordRole(await protectedWith('AES-256', 'same', 'same'), 'same')).toBe('user')
		expect(await passwordRole(await protectedWith('RC4-128', 'same', 'same'), 'same')).toBe('user')
	})

	test('an open PDF has no passwords to tell apart', async () => {
		expect(await passwordRole((await corpusFile('text')).bytes, 'anything')).toBe('unknown')
	})
})

describe('what a tool may write the PDF back with', () => {
	test('the open password unlocks; the owner password alone waits for it, then both are kept', async () => {
		const file = await corpusFile('encrypted')
		const { user, owner } = file.password!
		expect(await unlockingWith(file.bytes, user)).toEqual({ kind: 'unlocked', passwords: { user } })
		expect(await unlockingWith(file.bytes, owner)).toEqual({ kind: 'owner-only', owner })
		expect(await unlockingWith(file.bytes, user, owner)).toEqual({ kind: 'unlocked', passwords: { user, owner } })
	})

	test('the owner password of a file that opens without one is enough: it opens with the empty password', async () => {
		for (const algorithm of ['AES-256', 'AES-128', 'RC4-128'] as const) {
			const bytes = await protectedWith(algorithm, '', 'owner-only')
			expect(await unlockingWith(bytes, 'owner-only')).toEqual({ kind: 'unlocked', passwords: { user: '', owner: 'owner-only' } })
		}
	})

	for (const algorithm of ['AES-128', 'RC4-128', 'RC4-40'] as const) {
		test(`${algorithm}: the owner password alone is enough, the open password being kept inside the file`, async () => {
			for (const user of ['offnen 1!', 'a', '0123456789abcdef0123456789abcdef']) {
				const bytes = await protectedWith(algorithm, user, 'Besitzer-1')
				expect(await unlockingWith(bytes, 'Besitzer-1')).toEqual({ kind: 'unlocked', passwords: { user, owner: 'Besitzer-1' } })
			}
		})
	}

	test('an open password beyond ASCII is asked for, not guessed: which characters its bytes were typed as is unknown', async () => {
		const bytes = await protectedWith('RC4-128', 'öffnen', 'Besitzer-1')
		expect(await unlockingWith(bytes, 'Besitzer-1')).toEqual({ kind: 'owner-only', owner: 'Besitzer-1' })
		expect(await unlockingWith(bytes, 'öffnen', 'Besitzer-1')).toEqual({ kind: 'unlocked', passwords: { user: 'öffnen', owner: 'Besitzer-1' } })
	})
})

describe('the primitives', () => {
	test('MD5 agrees with node:crypto, across the padding boundaries', () => {
		for (const length of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000]) {
			const data = Uint8Array.from({ length }, (_, i) => (i * 37 + 11) & 255)
			expect(Buffer.from(md5(data)).toString('hex')).toBe(createHash('md5').update(data).digest('hex'))
		}
	})

	test('RC4 matches the published test vector and undoes itself', () => {
		const key = new TextEncoder().encode('Key')
		const out = rc4(key, new TextEncoder().encode('Plaintext'))
		expect(Buffer.from(out).toString('hex')).toBe('bbf316e8d940af0ad3')
		expect(new TextDecoder().decode(rc4(key, out))).toBe('Plaintext')
	})
})

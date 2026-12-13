import { describe, expect, test } from 'bun:test'
import { PDFDocument } from '@cantoo/pdf-lib'
import type { Companion } from '../core/types'
import { corpusFile } from '../testing/corpus'
import { buildCopy } from '../write/copy'
import { readEncryption } from '../write/load'
import { passwordRole } from '../write/password-role'
import { readWithPdfjs } from '../write/pdfjs-in-tests'
import { copyOptions, defaultChoices, passwordProblem, type CopyKind, type PasswordChoices } from './copy-choices'
import { sortPasswords } from './copy-passwords'

/*
	Review, 2026-12-13: the view's password was taken as the OPEN password, so a PDF opened with its owner
	password got a copy that opened only with the owner password. These follow the dialog's path: the
	passwords sorted, the choices made into options, the copy built, and the copy's own passwords read back.
*/

const empty: Companion = { header: { version: 1, pageMap: 0, remaps: [] }, annotations: [], broken: [] }
const deps = { colour: (stored: string) => stored, strokeOutline: () => [] }

/** The corpus text file protected with these passwords and cipher, printing refused. */
async function protectedWith(algorithm: 'AES-256' | 'AES-128' | 'RC4-128', user: string, owner: string): Promise<Uint8Array> {
	const doc = await PDFDocument.load((await corpusFile('text')).bytes, { updateMetadata: false })
	doc.encrypt({ userPassword: user, ownerPassword: owner, algorithm, allowWeakCryptography: true, permissions: { printing: false } })
	return doc.save({ useObjectStreams: false })
}

/** The copy the dialog would make with these passwords (sorted first, as the dialog sorts them). */
async function copyWith(bytes: Uint8Array, kind: CopyKind, password: PasswordChoices) {
	const choices = { ...defaultChoices(kind, 'Paper.pdf'), password: await sortPasswords(bytes, password) }
	return { sorted: choices.password, copy: (await buildCopy(bytes, empty, copyOptions(kind, choices, true), deps)).bytes! }
}

describe('a PDF opened with its owner password', () => {
	for (const algorithm of ['RC4-128', 'AES-128'] as const) {
		test(`${algorithm}: the copy opens with the original's open password; the owner password stays the owner's`, async () => {
			const bytes = await protectedWith(algorithm, 'open-me', 'boss')
			const { sorted, copy } = await copyWith(bytes, 'annotated', { keep: true, open: 'boss', owner: '' })
			expect(sorted).toEqual({ keep: true, open: 'open-me', owner: 'boss' })
			expect(await passwordRole(copy, 'open-me')).toBe('user')
			expect(await passwordRole(copy, 'boss')).toBe('owner')
			expect((await readWithPdfjs(copy, 'open-me')).numPages).toBe(3)
			// The limits came along too, as the owner password was known.
			expect((await readEncryption(copy)).permissions?.printing).toBe(false)
		})
	}

	test('RC4: an owner password typed in its own field gives the open password as well', async () => {
		const bytes = await protectedWith('RC4-128', 'open-me', 'boss')
		expect(await sortPasswords(bytes, { keep: true, open: '', owner: 'boss' })).toEqual({ keep: true, open: 'open-me', owner: 'boss' })
	})

	test('AES-256: the open password can’t be worked out, so a protected copy asks for it; an open copy or a print doesn’t', async () => {
		const file = await corpusFile('encrypted')
		const viewed: PasswordChoices = { keep: true, open: file.password!.owner!, owner: '' }
		const sorted = await sortPasswords(file.bytes, viewed)
		expect(sorted).toEqual({ keep: true, open: '', owner: file.password!.owner! })
		expect(passwordProblem('annotated', true, sorted)).toBe('That is its owner password. Type the password it opens with too, so the copy keeps it.')
		expect(passwordProblem('redacted', true, sorted)).not.toBeNull()
		expect(passwordProblem('print', true, sorted)).toBeNull()
		expect(passwordProblem('annotated', true, { ...sorted, keep: false })).toBeNull()

		// Written open, the owner password is enough to open the original.
		const open = await copyWith(file.bytes, 'annotated', { ...viewed, keep: false })
		expect((await readEncryption(open.copy)).encrypted).toBe(false)

		// Once the open password is typed too, the copy keeps both.
		const kept = await copyWith(file.bytes, 'annotated', { keep: true, open: file.password!.user, owner: file.password!.owner! })
		expect(await passwordRole(kept.copy, file.password!.user)).toBe('user')
		expect(await passwordRole(kept.copy, file.password!.owner!)).toBe('owner')
	})
})

test('a PDF opened with its open password: nothing moves', async () => {
	const bytes = await protectedWith('RC4-128', 'open-me', 'boss')
	expect(await sortPasswords(bytes, { keep: true, open: 'open-me', owner: '' })).toEqual({ keep: true, open: 'open-me', owner: '' })
	expect(await sortPasswords(bytes, { keep: true, open: 'open-me', owner: 'boss' })).toEqual({ keep: true, open: 'open-me', owner: 'boss' })
})

test('a PDF that opens without a password, with its owner password: the copy still opens without one, limits kept', async () => {
	const bytes = await protectedWith('RC4-128', '', 'boss')
	const { sorted, copy } = await copyWith(bytes, 'annotated', { keep: true, open: '', owner: 'boss' })
	expect(sorted).toEqual({ keep: true, open: '', owner: 'boss' })
	expect((await readWithPdfjs(copy)).numPages).toBe(3)
	expect((await readEncryption(copy)).permissions?.printing).toBe(false)
})

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { PDFDocument } from '@cantoo/pdf-lib'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { corpusFile } from '../testing/corpus'
import { readEncryption } from '../write/load'
import { FakeFile, fakeApp } from './fake-app'
import type * as InPlace from './in-place-state.svelte'
import { forgetPasswords, knownPasswords } from './passwords'
import type * as Session from './session.svelte'

let runes: CompiledRunes
let session: typeof Session
let inPlace: typeof InPlace

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['session', 'in-place-state'])
	session = await runes.load<typeof Session>('session')
	inPlace = await runes.load<typeof InPlace>('in-place-state')
})
afterAll(() => runes.remove())
// Passwords are remembered for the session by path; each case starts with none.
beforeEach(() => forgetPasswords())

/** The corpus text file protected with these passwords and cipher, limits on. */
async function protectedWith(algorithm: 'AES-256' | 'RC4-128', user: string, owner: string): Promise<Uint8Array> {
	const doc = await PDFDocument.load((await corpusFile('text')).bytes, { updateMetadata: false })
	doc.encrypt({ userPassword: user, ownerPassword: owner, algorithm, allowWeakCryptography: true, permissions: { printing: false, copying: false } })
	return doc.save({ useObjectStreams: false })
}

/** A tool's input for these bytes, as a dialog makes it. */
async function inputFor(bytes: Uint8Array, readOnly = false, path = 'Paper.pdf') {
	return new session.InputPdf(new FakeFile(path) as never, bytes, await readEncryption(bytes), readOnly)
}

describe('unlocking a protected input (AES-256: the open password can’t be worked out from the owner password)', () => {
	test('the owner password leaves it locked and asks for the open password; then both are kept', async () => {
		const file = await corpusFile('encrypted')
		const { user, owner } = file.password!
		const input = await inputFor(file.bytes)
		expect(await input.unlock(owner)).toBe(false)
		expect(input.locked).toBe(true)
		expect(input.wrong).toBe(false)
		expect(input.ownerOnly).toBe(owner)
		expect(input.prompt).toContain('owner password')
		expect(input.passwords).toBeUndefined()
		expect(knownPasswords('Paper.pdf')).toBeUndefined()

		expect(await input.unlock(user)).toBe(true)
		expect(input.passwords).toEqual({ user, owner })
		expect(input.pages).toBe(3)
		expect(knownPasswords('Paper.pdf')).toEqual({ user, owner })
	})

	test('a wrong password says so; the open password alone unlocks, owner unknown', async () => {
		const file = await corpusFile('encrypted')
		const input = await inputFor(file.bytes)
		expect(await input.unlock('nope')).toBe(false)
		expect(input.wrong).toBe(true)
		expect(input.prompt).toContain('isn’t right')
		expect(await input.unlock(file.password!.user)).toBe(true)
		expect(input.passwords).toEqual({ user: file.password!.user })
	})

	test('the password the PDF view opened it with is checked like a typed one: the owner password leaves it locked', async () => {
		const file = await corpusFile('encrypted')
		const v = fakeApp({ 'Paper.pdf': file.bytes })
		const input = await session.loadInput(v.app as never, v.file('Paper.pdf') as never, file.password!.owner)
		expect(input.locked).toBe(true)
		expect(input.ownerOnly).toBe(file.password!.owner)
		expect(input.wrong).toBe(false)
	})

	test('a tool that only reads it opens with the owner password alone, and remembers nothing a writer could use', async () => {
		const file = await corpusFile('encrypted')
		const v = fakeApp({ 'Paper.pdf': file.bytes })
		const input = await session.loadInput(v.app as never, v.file('Paper.pdf') as never, file.password!.owner, true)
		expect(input.locked).toBe(false)
		expect(input.password).toBe(file.password!.owner)
		expect(input.passwords).toBeUndefined()
		expect(input.pages).toBe(3)
		expect(knownPasswords('Paper.pdf')).toBeUndefined()
	})

	test('a file that opens without a password: its owner password is all there is to know', async () => {
		const bytes = await protectedWith('AES-256', '', 'owner-only')
		const v = fakeApp({ 'Paper.pdf': bytes })
		const given = await session.loadInput(v.app as never, v.file('Paper.pdf') as never, 'owner-only')
		expect(given.passwords).toEqual({ user: '', owner: 'owner-only' })
		forgetPasswords()
		// Without it, the empty open password opens it and the owner password stays unknown.
		const plain = await session.loadInput(v.app as never, v.file('Paper.pdf') as never)
		expect(plain.locked).toBe(false)
		expect(plain.passwords).toEqual({ user: '' })
		expect(plain.limitsAtRisk).toBe(true)
	})
})

test('an RC4 file’s owner password unlocks it fully: its open password is worked out from it', async () => {
	const bytes = await protectedWith('RC4-128', 'offnen', 'Besitzer')
	const input = await inputFor(bytes)
	expect(await input.unlock('Besitzer')).toBe(true)
	expect(input.passwords).toEqual({ user: 'offnen', owner: 'Besitzer' })
})

describe('the in-place check', () => {
	test('runs once per dialog, even when it fails', async () => {
		const input = new session.InputPdf(new FakeFile('Broken.pdf') as never, new TextEncoder().encode('not a PDF'), { encrypted: false })
		const state = new inPlace.InPlaceState(input as never)
		expect(state.due).toBe(true)
		await expect(state.load()).rejects.toThrow()
		expect(state.due).toBe(false)
		expect(state.check).toBeNull()
	})
})

describe('a dialog’s run', () => {
	test('a cancel before anything was written shows its message and logs nothing; a failure is logged', async () => {
		const { ToolCancelled } = await import('./cancelled')
		const logged: unknown[] = []
		const error = console.error
		console.error = (...args: unknown[]) => void logged.push(args)
		try {
			const run = new session.ToolRun()
			expect(await run.run('organising A.pdf', async () => Promise.reject(new ToolCancelled()))).toBe(false)
			expect(run.error).toBe('Nothing was changed.')
			expect(logged).toEqual([])
			expect(await run.run('organising A.pdf', async () => Promise.reject(new Error('disk full')))).toBe(false)
			expect(run.error).toBe('disk full')
			expect(logged).toHaveLength(1)
		} finally {
			console.error = error
		}
	})
})

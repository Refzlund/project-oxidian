import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileModule } from 'svelte/compiler'
import type { InkSession as Session } from './writer-session.svelte'

/*
	The real `InkSession`, compiled for bun as `format-painter.test.ts` compiles its painter: its `$state`
	only runs once Svelte's compiler has turned it into runtime calls. Its imports are made absolute, so
	the plan and pen modules are the ones the other tests load.
*/

const here = import.meta.dir
let InkSession: typeof Session
let folder = ''

beforeAll(async () => {
	folder = mkdtempSync(join(tmpdir(), 'oxidian-ink-session-'))
	const source = await Bun.file(join(here, 'writer-session.svelte.ts')).text()
	const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(source)
	const code = compileModule(javascript, { filename: 'writer-session.svelte.js', generate: 'client' }).js.code.replace(/from\s*["']([^"']+)["']/g, (_, specifier: string) => {
		const path = specifier.startsWith('.') ? join(here, specifier) : Bun.resolveSync(specifier, here)
		return `from ${JSON.stringify(path.replace(/\\/g, '/'))}`
	})
	await Bun.write(join(folder, 'writer-session.svelte.js'), code)
	InkSession = (await import(join(folder, 'writer-session.svelte.js'))).InkSession
})

afterAll(() => rmSync(folder, { recursive: true, force: true }))

/** A one-day writer 1000 × 600 px with one horizontal line drawn across its middle, saved as the start. */
function sessionWithLine(): Session {
	const session = new InkSession('2026-12-16', new Map(), new Map(), '2026-12-16')
	session.layout(1000, 600)
	session.penDown(10, 30, null, 0)
	session.penMove(90, 30, null, 10)
	session.penUp()
	return session
}

describe('the eraser, cut short', () => {
	test('a pinch begun with the eraser gives back what the first finger had cut, as one gesture never made', () => {
		const session = sessionWithLine()
		const drawn = session.page
		session.eraseStart()
		session.eraseAt(50, 30)
		// Cut in two by the first finger...
		expect(session.page).toHaveLength(2)
		// ...then a second finger lands: it was a pinch all along.
		session.cancelGesture()
		expect(session.page).toBe(drawn)
		// Nothing to undo but the line itself.
		session.undo()
		expect(session.page).toHaveLength(0)
		expect(session.canUndo).toBe(false)
	})

	test('an eraser gesture that ends normally is kept, as one undo step', () => {
		const session = sessionWithLine()
		const drawn = session.page
		session.eraseStart()
		session.eraseAt(50, 30)
		session.eraseEnd()
		expect(session.page).toHaveLength(2)
		session.undo()
		expect(session.page).toBe(drawn)
	})
})

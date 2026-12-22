import { afterAll, beforeAll, expect, test } from 'bun:test'
import { compileSvelte, type CompiledSvelte } from '../../../testing/rune-modules'
import { useTestDom, window } from '../../maths-editor/test-dom'
import type { Recognition, RecognitionBar } from './recognition.svelte'

useTestDom()

let svelte: CompiledSvelte
beforeAll(async () => {
	// Svelte's client runtime reads these of the page as it loads.
	const page = window as unknown as Record<string, unknown>
	Object.assign(globalThis, { Text: page.Text, Comment: page.Comment, HTMLTemplateElement: page.HTMLTemplateElement, HTMLMediaElement: page.HTMLMediaElement })
	svelte = await compileSvelte(import.meta.dir, { components: ['RecognitionBar'] })
	// (Compiling takes seconds while the whole suite loads: past bun's 5 s for a hook.)
}, 30_000)
afterAll(() => svelte.remove())

/** The bar showing `bar`: its words, and what its buttons ask for. */
function shown(bar: RecognitionBar | null) {
	const asked: string[] = []
	const recognition = { bar, start: async () => void asked.push('start'), stop: async () => void asked.push('stop'), dismiss: () => void asked.push('dismiss') } as unknown as Recognition
	const doc = window.document as unknown as Document
	const el = doc.body.appendChild(doc.createElement('div'))
	const end = svelte.mount('RecognitionBar', el, { recognition })
	const press = (name: string) => [...el.querySelectorAll('button')].find((button) => (button.getAttribute('aria-label') ?? button.textContent) === name)!.click()
	return { el, words: () => el.textContent!.replace(/\s+/g, ' ').trim(), asked, press, end: () => (end(), el.remove()) }
}

test('nothing is there until there is something to say', () => {
	const { el, end } = shown(null)
	expect(el.querySelector('*')).toBeNull()
	end()
})

test('the offer says what’s wrong, that it stays on the device, and what it downloads; yes and not now', () => {
	const offer = shown({ kind: 'offer', why: 'select', size: '8.8 MB' })
	expect(offer.words()).toContain('This page has no text to select')
	expect(offer.words()).toContain('on this device. The first time, it downloads 8.8 MB.')
	offer.press('Recognise text')
	offer.press('Not now')
	expect(offer.asked).toEqual(['start', 'dismiss'])
	offer.end()
	const find = shown({ kind: 'offer', why: 'find', size: null })
	expect(find.words()).toContain('This PDF has no text to search')
	expect(find.words()).not.toContain('downloads')
	find.end()
	const some = shown({ kind: 'offer', why: 'find-some', size: null })
	expect(some.words()).toContain('Some pages of this PDF weren’t searched, as they have no text')
	some.end()
})

test('reading shows how far it is, in words as well as the bar, and can be stopped; a problem can be tried again', () => {
	const reading = shown({ kind: 'reading', stage: 'Reading page 4', done: 3, pages: 12 })
	expect(reading.words()).toContain('Reading page 4… 3 of 12')
	expect(reading.el.querySelector('progress')?.getAttribute('max')).toBe('12')
	reading.press('Stop')
	expect(reading.asked).toEqual(['stop'])
	reading.end()
	const failed = shown({ kind: 'failed', problem: 'The download failed.' })
	expect(failed.words()).toContain('The download failed.')
	failed.press('Try again')
	failed.press('Close')
	expect(failed.asked).toEqual(['start', 'dismiss'])
	failed.end()
})

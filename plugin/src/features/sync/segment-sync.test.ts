import { describe, expect, test } from 'bun:test'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import { history, undo, redo } from '@codemirror/commands'
import * as Y from 'yjs'
import { applyChange, joinTexts, textOf } from '@oxidian/notes'
import { SegmentSync } from './segment-sync'

/** An editor without a screen: transactions update the state, and SegmentSync sees each as the view plugin would. */
class FakeEditor {
	state: EditorState
	sync!: SegmentSync
	constructor(text: string) {
		this.state = EditorState.create({ doc: text, extensions: [history()] })
	}
	dispatch(spec: TransactionSpec): void {
		const tr = this.state.update(spec)
		this.state = tr.state
		this.sync?.local(tr)
	}
	type(from: number, to: number, insert: string): void {
		this.dispatch({ changes: { from, to, insert }, userEvent: 'input' })
	}
	run(cmd: (t: { state: EditorState; dispatch: (tr: import('@codemirror/state').Transaction) => void }) => boolean): void {
		cmd({
			state: this.state,
			dispatch: (tr) => {
				this.state = tr.state
				this.sync.local(tr)
			}
		})
	}
	get text(): string {
		return this.state.doc.toString()
	}
}

/** A note in segments on two devices, each segment's documents kept in step (as the server would). */
function twoDevices(pieces: string[]) {
	const a = pieces.map(() => new Y.Doc())
	const b = pieces.map(() => new Y.Doc())
	pieces.forEach((p, i) => {
		textOf(a[i]).insert(0, p)
		Y.applyUpdate(b[i], Y.encodeStateAsUpdate(a[i]), 'remote')
	})
	a.forEach((d, i) => d.on('update', (u: Uint8Array, origin: unknown) => origin !== 'remote' && Y.applyUpdate(b[i], u, 'remote')))
	b.forEach((d, i) => d.on('update', (u: Uint8Array, origin: unknown) => origin !== 'remote' && Y.applyUpdate(a[i], u, 'remote')))
	const texts = (docs: Y.Doc[]) => () => docs.map((d) => textOf(d))
	return { a: texts(a), b: texts(b) }
}

function editorOn(texts: () => Y.Text[]): FakeEditor {
	const ed = new FakeEditor(joinTexts(texts()))
	ed.sync = new SegmentSync(texts, ed)
	return ed
}

const PIECES = ['---\ntitle: x\n---\nfirst segment line\n', 'second segment\nmore\n', 'third and last\n']

describe('an editor bound to a note in segments', () => {
	test('typing in the editor lands in the right segment and reaches the other editor at the same place', () => {
		const { a, b } = twoDevices(PIECES)
		const ea = editorOn(a)
		const eb = editorOn(b)
		const at = PIECES[0].length + 7
		ea.type(at, at, 'TYPED ')
		expect(a()[1].toString()).toBe('second TYPED segment\nmore\n')
		expect(eb.text).toBe(ea.text)
		expect(joinTexts(b())).toBe(ea.text)
	})

	test('an edit across a segment boundary takes from both, and both editors agree', () => {
		const { a, b } = twoDevices(PIECES)
		const ea = editorOn(a)
		const eb = editorOn(b)
		const boundary = PIECES[0].length
		ea.type(boundary - 5, boundary + 7, '<X>')
		const whole = PIECES.join('')
		const want = whole.slice(0, boundary - 5) + '<X>' + whole.slice(boundary + 7)
		expect(ea.text).toBe(want)
		expect(joinTexts(a())).toBe(want)
		expect(eb.text).toBe(want)
	})

	test('several changes in one transaction (multiple cursors) all land where they were', () => {
		const { a, b } = twoDevices(PIECES)
		const ea = editorOn(a)
		const eb = editorOn(b)
		const end = PIECES.join('').length
		ea.dispatch({ changes: [{ from: 0, insert: 'A' }, { from: PIECES[0].length + 1, insert: 'B' }, { from: end, insert: 'C' }] })
		expect(joinTexts(a())).toBe(ea.text)
		expect(eb.text).toBe(ea.text)
		expect(ea.text.startsWith('A---')).toBe(true)
		expect(ea.text.endsWith('last\nC')).toBe(true)
	})

	test('both typing at once in different segments: both kept, identical', () => {
		const { a, b } = twoDevices(PIECES)
		const ea = editorOn(a)
		const eb = editorOn(b)
		ea.type(3, 3, 'one ')
		eb.type(eb.text.length - 1, eb.text.length - 1, ' two')
		expect(ea.text).toBe(eb.text)
		expect(ea.text).toContain('one ')
		expect(ea.text).toContain(' two')
	})

	test("undo takes back only this person's typing, not the other's", () => {
		const { a, b } = twoDevices(PIECES)
		const ea = editorOn(a)
		const eb = editorOn(b)
		ea.type(0, 0, 'MINE ')
		eb.type(eb.text.length, eb.text.length, ' THEIRS')
		ea.run(undo)
		expect(ea.text).not.toContain('MINE')
		expect(ea.text).toContain('THEIRS')
		expect(eb.text).toBe(ea.text)
		ea.run(redo)
		expect(eb.text).toContain('MINE')
	})

	test('a remote change made by the disk or a widget appears in the editor', () => {
		const { a } = twoDevices(PIECES)
		const ea = editorOn(a)
		applyChange(a(), 0, 3, '+++', 'disk')
		expect(ea.text.startsWith('+++')).toBe(true)
		expect(ea.text).toBe(joinTexts(a()))
	})

	test('after the layout changes, the editor follows the new segments and keeps working', () => {
		const { a } = twoDevices(PIECES)
		let docs = a()
		const ea = new FakeEditor(joinTexts(docs))
		ea.sync = new SegmentSync(() => docs, ea)
		// Split differently, with a small change the rebase made meanwhile.
		const whole = joinTexts(docs) + 'appended by rebase\n'
		const fresh = [whole.slice(0, 10), whole.slice(10, 40), whole.slice(40)].map((p) => {
			const d = new Y.Doc()
			textOf(d).insert(0, p)
			return textOf(d)
		})
		docs = fresh
		ea.sync.observe()
		ea.sync.reconcile()
		expect(ea.text).toBe(whole)
		ea.type(12, 12, 'Z')
		expect(fresh[1].toString().startsWith('Z') || fresh[1].toString().includes('Z')).toBe(true)
		expect(joinTexts(fresh)).toBe(ea.text)
	})
})

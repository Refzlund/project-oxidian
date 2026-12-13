import { afterEach, expect, test } from 'bun:test'
import { attachView, commentHooks, extensionTools, menuItemsFor, registerPdfViewExtension, selectionItemsFor, type PdfViewContext } from './extensions'
import type { PdfTextSelection } from './text-selection'

const ctx = { file: null, pdf: null } as unknown as PdfViewContext
const selection: PdfTextSelection = { parts: [], text: 'Energy is conserved.' }
const removers: (() => void)[] = []
const register = (...args: Parameters<typeof registerPdfViewExtension>) => {
	const remove = registerPdfViewExtension(...args)
	removers.push(remove)
	return remove
}

afterEach(() => {
	for (const remove of removers.splice(0)) remove()
})

test('an extension mounts in views already open, in views opened later, and is cleaned up when it goes', () => {
	const log: string[] = []
	const detachFirst = attachView(ctx)
	const remove = register({ id: 'probe', mount: () => (log.push('mount'), () => log.push('cleanup')) })
	expect(log).toEqual(['mount'])
	const detachSecond = attachView(ctx)
	expect(log).toEqual(['mount', 'mount'])
	detachSecond()
	expect(log).toEqual(['mount', 'mount', 'cleanup'])
	remove()
	expect(log).toEqual(['mount', 'mount', 'cleanup', 'cleanup'])
	detachFirst()
	expect(log).toHaveLength(4)
})

test('registering an id again replaces the extension, cleaning up the old one first', () => {
	const log: string[] = []
	const detach = attachView(ctx)
	register({ id: 'same', mount: () => (log.push('old'), () => log.push('old gone')) })
	register({ id: 'same', mount: () => (log.push('new'), () => log.push('new gone')) })
	expect(log).toEqual(['old', 'old gone', 'new'])
	detach()
	expect(log).toEqual(['old', 'old gone', 'new', 'new gone'])
})

test('a mount that throws is reported and leaves the others mounted', () => {
	const errors: unknown[] = []
	const original = console.error
	console.error = (...args: unknown[]) => void errors.push(args)
	try {
		let mounted = false
		register({
			id: 'broken',
			mount: () => {
				throw new Error('boom')
			}
		})
		register({ id: 'fine', mount: () => void (mounted = true) })
		attachView(ctx)()
		expect(mounted).toBe(true)
		expect(errors).toHaveLength(1)
	} finally {
		console.error = original
	}
})

test('selection items come in their order, only when they apply; menu items likewise', () => {
	register({
		id: 'a',
		selectionItems: [
			{ id: 'search', label: 'Search vault', icon: 'lucide-search', order: 70, run() {} },
			{ id: 'redact', label: 'Redact', icon: 'lucide-eraser', order: 60, when: (s) => !s.highlight, run() {} }
		],
		moreMenu: [{ id: 'copy', title: 'Save a copy', run() {} }],
		displayMenu: [{ id: 'hidden', title: 'Never', when: () => false, run() {} }]
	})
	register({ id: 'b', selectionItems: [{ id: 'quote', label: 'Copy quote', icon: 'lucide-quote', order: 20, run() {} }] })
	expect(selectionItemsFor(selection, ctx).map((i) => i.id)).toEqual(['quote', 'redact', 'search'])
	expect(selectionItemsFor({ ...selection, highlight: {} as never }, ctx).map((i) => i.id)).toEqual(['quote', 'search'])
	expect(menuItemsFor('moreMenu', ctx).map((i) => i.id)).toEqual(['copy'])
	expect(menuItemsFor('displayMenu', ctx)).toEqual([])
})

test('tools are made per view; an extension whose tools fail is left out', () => {
	const original = console.error
	console.error = () => {}
	try {
		register({ id: 'tools', hostTools: () => [{ id: 'pdf-clear-area', icon: 'lucide-eraser', label: 'Clear area' }] })
		register({
			id: 'bad-tools',
			hostTools: () => {
				throw new Error('no')
			}
		})
		expect(extensionTools(ctx).map((t) => t.id)).toEqual(['pdf-clear-area'])
	} finally {
		console.error = original
	}
})

test('*Comment* has a hook only once the comments adapter gives one', () => {
	expect(commentHooks()).toEqual([])
	const seen: string[] = []
	register({ id: 'comments', onComment: (s) => void seen.push(s.text) })
	for (const hook of commentHooks()) hook(selection, ctx)
	expect(seen).toEqual(['Energy is conserved.'])
})

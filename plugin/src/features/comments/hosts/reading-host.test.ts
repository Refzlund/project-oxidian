import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { sourceLineOf, stampAnchors } from './reading-host'

/* The Reading view host's pure parts: which rendered anchors are this note's, and where a thread's source is. */

const document = new Window().document

describe('rendered anchors', () => {
	test('anchors get their thread id; those inside an embedded note are another note’s and do not', () => {
		const root = document.createElement('div')
		root.innerHTML =
			'<p>a <oc-k3a9x2m1>b</oc-k3a9x2m1> <o-1>c</o-1></p>' + '<div class="internal-embed"><p><oc-zz11yy22>d</oc-zz11yy22></p></div>'
		stampAnchors(root as unknown as HTMLElement)
		const stamped = Array.from(root.querySelectorAll('[data-oxidian-thread]')).map((el) => el.getAttribute('data-oxidian-thread'))
		expect(stamped).toEqual(['k3a9x2m1'])
	})
})

describe('a thread’s source line', () => {
	test('is the line of its first opening tag', () => {
		expect(sourceLineOf('one\ntwo <oc-k3a9x2m1>x</oc-k3a9x2m1>\nthree', 'k3a9x2m1')).toBe(1)
		expect(sourceLineOf('no tags', 'k3a9x2m1')).toBeNull()
	})
})

describe('a Reading view whose note is not read yet (its `data` is null)', () => {
	test('reads as empty text, and measuring does not throw (mutant: `view.data` read as is)', async () => {
		const { doc } = await import('../../../testing/obsidian-dom')
		const { ReadingHost } = await import('./reading-host')
		const container = doc.createElement('div')
		const view = { data: null as string | null, previewMode: { containerEl: container } }
		const ports = {
			app: { vault: { on: () => ({}), offref: () => {} } },
			settings: () => ({ enabled: true, side: 'right', highlight: true }),
			gate: () => null,
			color: () => '#000',
			writeUntracked: () => {},
			startUndoStep: () => {}
		}
		const errors: unknown[] = []
		const frames: (() => void)[] = []
		const saved = { raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame, observer: globalThis.MutationObserver }
		globalThis.requestAnimationFrame = ((run: () => void) => (frames.push(run), 1)) as never
		globalThis.cancelAnimationFrame = (() => {}) as never
		globalThis.MutationObserver ??= class {
			observe() {}
			disconnect() {}
		} as never
		try {
			const host = new ReadingHost(view as never, { path: 'Plan.md' } as never, ports as never)
			expect(host.text()).toBe('')
			try {
				for (const run of frames.splice(0)) run()
			} catch (error) {
				errors.push(error)
			}
			expect(errors).toEqual([])
			// Read later: what the view now holds.
			view.data = 'Plan'
			expect(host.text()).toBe('Plan')
			host.destroy()
		} finally {
			globalThis.requestAnimationFrame = saved.raf
			globalThis.cancelAnimationFrame = saved.caf
			globalThis.MutationObserver = saved.observer
		}
	})
})

describe('a Reading view with no editor behind it, whose note is only sync’s placeholder here', () => {
	test('refuses before writing the file on disk (mutant: the guard on the disk write dropped)', async () => {
		const { doc } = await import('../../../testing/obsidian-dom')
		const { ReadingHost } = await import('./reading-host')
		const { NotOnDevice } = await import('./note-comments')
		const container = doc.createElement('div')
		const view = { data: 'Plan\n', previewMode: { containerEl: container }, getMode: () => 'preview' }
		let writes = 0
		const ports = {
			app: { vault: { on: () => ({}), offref: () => {}, process: async () => void writes++ } },
			settings: () => ({ enabled: true, side: 'right', highlight: true }),
			gate: () => null,
			color: () => '#000',
			writeUntracked: () => {},
			startUndoStep: () => {},
			onDevice: async (path: string) => {
				throw new NotOnDevice(path)
			}
		}
		const saved = { raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame, observer: globalThis.MutationObserver }
		globalThis.requestAnimationFrame = (() => 1) as never
		globalThis.cancelAnimationFrame = (() => {}) as never
		globalThis.MutationObserver ??= class {
			observe() {}
			disconnect() {}
		} as never
		try {
			const host = new ReadingHost(view as never, { path: 'Plan.md' } as never, ports as never)
			await expect(host.write({ section: () => [{ from: 5, to: 5, insert: 'x' }], anchor: { kind: 'remove', thread: 't1' }, undoable: true } as never)).rejects.toBeInstanceOf(NotOnDevice)
			expect(writes).toBe(0)
			host.destroy()
		} finally {
			globalThis.requestAnimationFrame = saved.raf
			globalThis.cancelAnimationFrame = saved.caf
			globalThis.MutationObserver = saved.observer
		}
	})
})

describe('a comment written in Reading view', () => {
	test('reaches the file, not the hidden editor behind the view (nothing reads that, nor syncs it, in Reading mode)', async () => {
		const { doc } = await import('../../../testing/obsidian-dom')
		const { ReadingHost } = await import('./reading-host')
		const container = doc.createElement('div')
		let file = 'Plan\n'
		const dispatched: unknown[] = []
		const cm = { state: { doc: { toString: () => 'Plan\n' } }, dispatch: (spec: unknown) => void dispatched.push(spec) }
		const view = { data: 'Plan\n', previewMode: { containerEl: container }, editor: { cm }, mode: 'preview', getMode: () => view.mode }
		const ports = {
			app: { vault: { on: () => ({}), offref: () => {}, process: async (_f: unknown, edit: (text: string) => string) => void (file = edit(file)) } },
			settings: () => ({ enabled: true, side: 'right', highlight: true }),
			gate: () => null,
			color: () => '#000',
			writeUntracked: () => {},
			startUndoStep: () => {}
		}
		const saved = { raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame, observer: globalThis.MutationObserver }
		globalThis.requestAnimationFrame = (() => 1) as never
		globalThis.cancelAnimationFrame = (() => {}) as never
		globalThis.MutationObserver ??= class {
			observe() {}
			disconnect() {}
		} as never
		try {
			const host = new ReadingHost(view as never, { path: 'Plan.md' } as never, ports as never)
			await host.write({ section: () => [{ from: 5, to: 5, insert: 'a reply\n' }], undoable: false } as never)
			expect(file).toBe('Plan\na reply\n')
			expect(dispatched).toEqual([])
			host.destroy()
		} finally {
			globalThis.requestAnimationFrame = saved.raf
			globalThis.cancelAnimationFrame = saved.caf
			globalThis.MutationObserver = saved.observer
		}
	})
})

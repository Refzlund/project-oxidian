import { describe, expect, test } from 'bun:test'
import type { CalEvent } from '@oxidian/calendar'
import type { EventDraft } from './draft.svelte'
import { lingerSaved, SAVED_LINGER_MS, type DraftHolder, type LingerHooks } from './draft-linger'

/** Hooks with a clock that moves only when told, and a vault whose deletes the case sends. */
function fakeHooks() {
	let now = 0
	let nextId = 1
	const timers = new Map<number, { at: number; run: () => void }>()
	const watchers = new Set<{ path: string; run: () => void }>()
	const hooks: LingerHooks = {
		setTimeout(run, ms) {
			const id = nextId++
			timers.set(id, { at: now + ms, run })
			return id
		},
		clearTimeout: (id) => void timers.delete(id),
		onDelete(path, run) {
			const watcher = { path, run }
			watchers.add(watcher)
			return () => void watchers.delete(watcher)
		}
	}
	return {
		hooks,
		/** Moves the clock on, running the timers that fall due. */
		advance(ms: number) {
			now += ms
			for (const [id, timer] of [...timers]) {
				if (timer.at > now) continue
				timers.delete(id)
				timer.run()
			}
		},
		delete(path: string) {
			for (const watcher of [...watchers]) if (watcher.path === path) watcher.run()
		},
		get pending() {
			return timers.size + watchers.size
		}
	}
}

/** A new event's draft, as the editor writes it while open. */
const draftOf = (title: string): EventDraft => ({ event: { title } as CalEvent, replaces: null })

describe('the draft of a saved new event, lingering after its editor closed', () => {
	test('stands in as the saved note, and is gone after the cap even if no view ever lists it', () => {
		const fake = fakeHooks()
		const holder: DraftHolder = { current: draftOf('Coffee') }
		lingerSaved(holder, 'Calendar/Coffee.md', fake.hooks)
		expect(holder.current?.savedAs).toBe('Calendar/Coffee.md')
		expect(holder.current?.event.title).toBe('Coffee')
		fake.advance(SAVED_LINGER_MS - 1)
		expect(holder.current).not.toBeNull()
		fake.advance(1)
		expect(holder.current).toBeNull()
		expect(fake.pending).toBe(0)
	})

	test('ends at once when its note is deleted (Undo on "Added Coffee"), and stops watching', () => {
		const fake = fakeHooks()
		const holder: DraftHolder = { current: draftOf('Coffee') }
		lingerSaved(holder, 'Calendar/Coffee.md', fake.hooks)
		fake.delete('Calendar/Tea.md')
		expect(holder.current).not.toBeNull()
		fake.delete('Calendar/Coffee.md')
		expect(holder.current).toBeNull()
		expect(fake.pending).toBe(0)
	})

	test('never clears a newer draft (the next editor opened meanwhile)', () => {
		const fake = fakeHooks()
		const holder: DraftHolder = { current: draftOf('Coffee') }
		lingerSaved(holder, 'Calendar/Coffee.md', fake.hooks)
		const next = draftOf('Tea')
		holder.current = next
		fake.delete('Calendar/Coffee.md')
		fake.advance(SAVED_LINGER_MS)
		expect(holder.current).toBe(next)
	})

	test('without a draft (the editor drew none) there is nothing to linger', () => {
		const fake = fakeHooks()
		const holder: DraftHolder = { current: null }
		lingerSaved(holder, 'Calendar/Coffee.md', fake.hooks)
		expect(holder.current).toBeNull()
		expect(fake.pending).toBe(0)
	})
})

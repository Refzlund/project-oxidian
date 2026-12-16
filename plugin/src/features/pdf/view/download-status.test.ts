import { describe, expect, test } from 'bun:test'
import type { SyncProgress } from '@oxidian/sync-client'
import { downloadStatus as statusOf, showWhileDownloading, type DownloadStatus } from './download-status'

/*
	What the PDF view says while sync downloads a PDF it keeps on demand: the PDF's size and what sync does first
	(its one queue runs that before the download), then a bar once sync names the PDF as the file it downloads.
*/

/** Sync's progress, idle, with what a case changes. */
const progress = (changed: Partial<SyncProgress> = {}): SyncProgress => ({
	connected: true,
	state: 'syncing',
	scan: null,
	pull: null,
	log: { position: 10, head: 10 },
	current: null,
	file: null,
	uploaded: { files: 0, bytes: 0 },
	downloaded: { files: 0, bytes: 0 },
	synced: 100,
	lastSynced: null,
	lastError: null,
	incomplete: { failed: 0, notTried: 0, sample: [], pullFailed: null },
	conflictCap: null,
	...changed
})

const size = 40 * 1_048_576

/** What the view says, in words alone, where no bar is shown. */
const downloadStatus = (...args: Parameters<typeof statusOf>) => {
	const status = statusOf(...args)
	expect(status.fraction).toBeNull()
	return status.text
}

/** Shown statuses, as `text` or `text | fraction` when a bar is shown. */
const said = (status: DownloadStatus) => (status.fraction === null ? status.text : `${status.text} | ${status.fraction}`)

describe('what the view says while a PDF downloads', () => {
	test('its size, without sync to ask or while sync does nothing else', () => {
		expect(downloadStatus('Paper.pdf', size, null)).toBe('Downloading… (40 MB)')
		expect(downloadStatus('Paper.pdf', size, progress())).toBe('Downloading… (40 MB)')
		expect(downloadStatus('Paper.pdf', 3 * 1_048_576, progress())).toBe('Downloading… (3.0 MB)')
	})

	test('sync sending this device’s files first: how far it is', () => {
		expect(downloadStatus('Paper.pdf', size, progress({ scan: { done: 3, total: 12, bytesDone: 0, bytesTotal: 0 }, current: 'Notes/A.md' }))).toBe('Downloading… (40 MB) · first, sync sends this device’s changed files: 3 of 12')
		// A pass with nothing to send says nothing of it.
		expect(downloadStatus('Paper.pdf', size, progress({ scan: { done: 0, total: 0, bytesDone: 0, bytesTotal: 0 } }))).toBe('Downloading… (40 MB)')
	})

	test('sync receiving changes first, or busy with another file', () => {
		expect(downloadStatus('Paper.pdf', size, progress({ log: { position: 10, head: 15 }, current: 'Notes/A.md' }))).toBe('Downloading… (40 MB) · first, sync receives 5 changes from the server')
		expect(downloadStatus('Paper.pdf', size, progress({ log: { position: 10, head: 1245 }, current: 'Notes/A.md' }))).toBe('Downloading… (40 MB) · first, sync receives 1,235 changes from the server')
		expect(downloadStatus('Paper.pdf', size, progress({ log: { position: 10, head: 11 }, current: 'Notes/A.md' }))).toBe('Downloading… (40 MB) · first, sync receives 1 change from the server')
		// Behind, but nothing running (between pages, or the download itself): nothing said that may not be so.
		expect(downloadStatus('Paper.pdf', size, progress({ log: { position: 10, head: 15 } }))).toBe('Downloading… (40 MB)')
		expect(downloadStatus('Paper.pdf', size, progress({ current: 'Notes/Lecture.md' }))).toBe('Downloading… (40 MB) · first, sync finishes Lecture.md')
		// Its own path: the download itself.
		expect(downloadStatus('Paper.pdf', size, progress({ current: 'Paper.pdf' }))).toBe('Downloading… (40 MB)')
	})
})

describe('the bar, once sync downloads the PDF itself', () => {
	const downloading = (bytesDone: number, path = 'Paper.pdf', bytesTotal = size) => progress({ current: path, file: { path, bytesDone, bytesTotal } })

	test('how much is here, in megabytes and percent', () => {
		expect(statusOf('Paper.pdf', size, downloading(0))).toEqual({ text: 'Downloading… 0.0 MB of 40 MB (0%)', fraction: 0 })
		expect(statusOf('Paper.pdf', size, downloading(12 * 1_048_576))).toEqual({ text: 'Downloading… 12 MB of 40 MB (30%)', fraction: 0.3 })
		expect(statusOf('Paper.pdf', size, downloading(size))).toEqual({ text: 'Downloading… 40 MB of 40 MB (100%)', fraction: 1 })
		// By the size sync downloads, which may differ from what the placeholder recorded.
		expect(statusOf('Paper.pdf', size, downloading(1_048_576, 'Paper.pdf', 4 * 1_048_576))).toEqual({ text: 'Downloading… 1.0 MB of 4.0 MB (25%)', fraction: 0.25 })
	})

	test('only for this PDF: another file downloading is something sync does first', () => {
		expect(downloadStatus('Paper.pdf', size, downloading(5, 'Other.pdf'))).toBe('Downloading… (40 MB) · first, sync finishes Other.pdf')
		// A file of no size (a note sync brings down whole) has no bar to show.
		expect(downloadStatus('Paper.pdf', size, downloading(0, 'Paper.pdf', 0))).toBe('Downloading… (40 MB)')
	})

	test('the bar wins over a pass sync was making: the download runs now', () => {
		const both = { ...downloading(20 * 1_048_576), scan: { done: 3, total: 12, bytesDone: 0, bytesTotal: 0 } }
		expect(statusOf('Paper.pdf', size, both).fraction).toBe(0.5)
	})
})

/**
 * Sync's progress as the follower reads it, stepped by hand rather than by the clock: `step(next)` sets it and
 * resolves once a look has read it (and shown what it says: the look's own code runs to its end first). `reads`
 * counts the looks.
 */
function stepped(first: SyncProgress | null) {
	let now = first
	let reads = 0
	let waiting: (() => void) | null = null
	return {
		get reads() {
			return reads
		},
		progress: () => {
			reads++
			const read = now
			waiting?.()
			waiting = null
			return read
		},
		step(next: SyncProgress | null): Promise<void> {
			now = next
			return new Promise((resolve) => (waiting = resolve))
		}
	}
}

/** A few of the follower's 5 ms periods: long enough that a look still running would have read again. */
const periods = () => new Promise((resolve) => setTimeout(resolve, 25))

describe('following a download', () => {
	test('the words before, then the bar as the bytes come in', async () => {
		const shown: string[] = []
		const sync = stepped(progress({ current: 'Notes/A.md' }))
		let finish: (done: boolean) => void = () => {}
		const download = new Promise<boolean>((resolve) => (finish = resolve))
		const following = showWhileDownloading((status) => shown.push(said(status)), 'Paper.pdf', size, sync.progress, download, 5)
		await sync.step(progress({ current: 'Paper.pdf', file: { path: 'Paper.pdf', bytesDone: 0, bytesTotal: size } }))
		await sync.step(progress({ current: 'Paper.pdf', file: { path: 'Paper.pdf', bytesDone: size / 2, bytesTotal: size } }))
		finish(true)
		await following
		expect(shown).toEqual(['Downloading… (40 MB) · first, sync finishes A.md', 'Downloading… 0.0 MB of 40 MB (0%) | 0', 'Downloading… 20 MB of 40 MB (50%) | 0.5'])
	})

	test('says it at once, again as sync moves on, and stops when the download is done', async () => {
		const shown: string[] = []
		const sync = stepped(progress({ current: 'Notes/A.md' }))
		let finish: (done: boolean) => void = () => {}
		const download = new Promise<boolean>((resolve) => (finish = resolve))
		const following = showWhileDownloading((status) => shown.push(said(status)), 'Paper.pdf', size, sync.progress, download, 5)
		expect(shown).toEqual(['Downloading… (40 MB) · first, sync finishes A.md'])
		await sync.step(progress())
		// (Said again only when it changed: not once a look.)
		await sync.step(progress())
		expect(shown).toEqual(['Downloading… (40 MB) · first, sync finishes A.md', 'Downloading… (40 MB)'])
		finish(true)
		expect(await following).toBe(true)
		// (No look after the download: sync moving on is said no more. A wait can only miss a look, never invent one.)
		const reads = sync.reads
		void sync.step(progress({ current: 'Notes/B.md' }))
		await periods()
		expect(sync.reads).toBe(reads)
		expect(shown).toHaveLength(2)
	})

	test('a failed download stops it too, and its answer is passed on', async () => {
		const shown: string[] = []
		const sync = stepped(null)
		expect(await showWhileDownloading((status) => shown.push(said(status)), 'Paper.pdf', size, sync.progress, Promise.resolve(false), 5)).toBe(false)
		expect(shown).toEqual(['Downloading… (40 MB)'])
		const reads = sync.reads
		void sync.step(progress({ current: 'Notes/B.md' }))
		await periods()
		expect(sync.reads).toBe(reads)
		expect(shown).toEqual(['Downloading… (40 MB)'])
	})
})

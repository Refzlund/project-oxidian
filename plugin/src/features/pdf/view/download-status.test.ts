import { describe, expect, test } from 'bun:test'
import type { SyncProgress } from '@oxidian/sync-client'
import { downloadStatus, showWhileDownloading } from './download-status'

/*
	What the PDF view says while sync downloads a PDF it keeps on demand. Sync reports no progress for one
	file's download, so the view says the PDF's size and, honestly, what sync does first: its one queue runs that
	before the download.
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

describe('following a download', () => {
	test('says it at once, again as sync moves on, and stops when the download is done', async () => {
		const shown: string[] = []
		let now = progress({ current: 'Notes/A.md' })
		let finish: (done: boolean) => void = () => {}
		const download = new Promise<boolean>((resolve) => (finish = resolve))
		const following = showWhileDownloading((text) => shown.push(text), 'Paper.pdf', size, () => now, download, 5)
		expect(shown).toEqual(['Downloading… (40 MB) · first, sync finishes A.md'])
		now = progress()
		await new Promise((resolve) => setTimeout(resolve, 20))
		// (Said again only when it changed: not once a look.)
		expect(shown).toEqual(['Downloading… (40 MB) · first, sync finishes A.md', 'Downloading… (40 MB)'])
		finish(true)
		expect(await following).toBe(true)
		const count = shown.length
		// (Sync moving on after the download is said no more.)
		now = progress({ current: 'Notes/B.md' })
		await new Promise((resolve) => setTimeout(resolve, 20))
		expect(shown).toHaveLength(count)
	})

	test('a failed download stops it too, and its answer is passed on', async () => {
		const shown: string[] = []
		let now: SyncProgress | null = null
		expect(await showWhileDownloading((text) => shown.push(text), 'Paper.pdf', size, () => now, Promise.resolve(false), 5)).toBe(false)
		expect(shown).toEqual(['Downloading… (40 MB)'])
		now = progress({ current: 'Notes/B.md' })
		await new Promise((resolve) => setTimeout(resolve, 20))
		expect(shown).toEqual(['Downloading… (40 MB)'])
	})
})

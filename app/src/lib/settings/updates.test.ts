import { describe, expect, test } from 'bun:test'
import type { UpdateInfo } from '../native/contract'
import { installErrorText, progressText, sizeText, updateLine } from './updates'

/** An answer from the native updater, changed as a case needs. */
const info = (change: Partial<UpdateInfo> = {}): UpdateInfo => ({ enabled: true, source: 'github', current: '0.1.0', latest: null, checkedAt: 1, error: null, canInstall: true, downloading: false, ready: false, ...change })

describe('the Updates section', () => {
	test('says a newer version is there, and its size', () => {
		const line = updateLine(info({ latest: { version: '0.2.0', notes: '', page: 'https://github.com/x', size: 18_400_000 } }))
		expect(line).toEqual({ text: 'Version 0.2.0 is available (18.4 MB)', tone: 'available' })
	})

	test('says when it is up to date, and when it could not check', () => {
		expect(updateLine(info()).text).toBe('You have the latest version')
		expect(updateLine(info({ error: 'offline' })).tone).toBe('warning')
		// A release the app can't use is said, never taken for "you have the latest".
		expect(updateLine(info({ error: 'bad-release' })).text).toContain('can’t be installed by the app')
		// Never checked yet: no claim that it is the latest.
		expect(updateLine(info({ checkedAt: null })).text).toBe('Not checked yet')
		expect(updateLine(null).text).toBe('Checking for updates…')
	})

	test('an update found before going offline is still offered', () => {
		expect(updateLine(info({ error: 'offline', latest: { version: '0.2.0', notes: '', page: '', size: 1_000_000 } })).tone).toBe('available')
	})

	test('the download in percent, or in megabytes when its size is unknown', () => {
		expect(progressText({ received: 4_500_000, total: 10_000_000 })).toBe('Downloading… 45%')
		expect(progressText({ received: 10_000_000, total: 10_000_000 })).toBe('Downloading… 100%')
		expect(progressText({ received: 2_500_000, total: 0 })).toBe('Downloading… 2.5 MB')
		expect(sizeText(18_400_000)).toBe('18.4 MB')
	})

	test("a refused install shows the native side's words, without the method's name", () => {
		// As the bridge really writes it (seen on the emulator): the method, the code in brackets, the message.
		expect(installErrorText(new Error("installUpdate: [update-corrupt] - The download doesn't match the release's checksum, so it isn't installed."))).toBe("The download doesn't match the release's checksum, so it isn't installed.")
		expect(installErrorText(new Error('installUpdate: The update is already downloading.'))).toBe('The update is already downloading.')
		expect(installErrorText(new Error('installUpdate: [offline] - '))).toBe('The update couldn’t be installed.')
	})
})

test('Google Play’s answer names no version, and says when its download is ready', () => {
	expect(updateLine(info({ source: 'play', latest: { version: null, versionCode: 30, notes: '', page: '', size: 0 } }))).toEqual({ text: 'A newer version is available', tone: 'available' })
	expect(updateLine(info({ source: 'play', ready: true })).text).toBe('The update is downloaded: restart the app to install it')
	expect(updateLine(info({ source: 'play', error: 'unavailable' })).tone).toBe('warning')
})

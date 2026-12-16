import type { SyncProgress } from '@oxidian/sync-client'

/*
	──────────────────────────────
	   While sync downloads a PDF
	──────────────────────────────
	A PDF sync keeps on demand is downloaded when it's opened (`pdf-view.ts`), and the view says so: its size,
	and what sync does before it gets to the PDF.

	→ KEY: sync reports no progress for one file's download: `downloadNow` and the download under it set
	  neither `current` nor a count of their own, and `downloaded` counts every file and live note together.
	  So there is no bar. What is honest is what sync's one queue runs first: the download waits behind it.
	  A bar needs sync to report the file it downloads now with its bytes so far (`current` and a per-file
	  `{ bytesDone, bytesTotal }` set while `downloadPlaceholder` runs), or `downloadNow` to take a callback.
	→ NOTE: sync's `current` is set only while it applies a change from the server or looks at one file, both
	  tasks of that queue: while it names another file, the download hasn't started.
*/

/** How often what sync does is read again while the download waits (ms). */
const followEvery = 1000

/** A byte count as megabytes, for the download message. */
export function megabytes(bytes: number): string {
	return `${(bytes / 1_048_576).toFixed(bytes < 10_485_760 ? 1 : 0)} MB`
}

/** A count as sync's own status writes it (`1,234`). */
const count = (n: number) => n.toLocaleString('en-US')

/**
 * What the view says while a PDF downloads: `Downloading… (40 MB)`, and what sync does first, when it's
 * something else: sending this device's changed files (how far), receiving changes from the server (how
 * many), or another file.
 * @param path - the PDF's path, so sync working on the PDF itself isn't taken for something else
 * @param size - the PDF's size in bytes, as sync's placeholder records it
 * @param progress - sync's progress now; null without sync to ask
 */
export function downloadStatus(path: string, size: number, progress: SyncProgress | null): string {
	const base = `Downloading… (${megabytes(size)})`
	if (!progress) return base
	const { scan, current, log } = progress
	if (scan && scan.total > 0) return `${base} · first, sync sends this device’s changed files: ${count(scan.done)} of ${count(scan.total)}`
	if (!current || current === path) return base
	const behind = log.head - log.position
	if (behind > 0) return `${base} · first, sync receives ${count(behind)} ${behind === 1 ? 'change' : 'changes'} from the server`
	return `${base} · first, sync finishes ${current.split('/').pop()}`
}

/**
 * Says what's happening while a PDF downloads (`downloadStatus`): at once, and again whenever it changes,
 * until the download settles.
 * @param show - shows the text (only when it differs from the last shown)
 * @param progress - reads sync's progress now
 * @param download - the download (`downloadNow`): whether the PDF is here now
 * @param every - how often to look again (ms)
 * @returns the download's answer
 */
export async function showWhileDownloading(show: (text: string) => void, path: string, size: number, progress: () => SyncProgress | null, download: Promise<boolean>, every = followEvery): Promise<boolean> {
	let shown = ''
	const say = () => {
		const text = downloadStatus(path, size, progress())
		if (text === shown) return
		shown = text
		show(text)
	}
	say()
	const timer = setInterval(say, every)
	try {
		return await download
	} finally {
		clearInterval(timer)
	}
}

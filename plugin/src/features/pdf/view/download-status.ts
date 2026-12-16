import type { SyncProgress } from '@oxidian/sync-client'

/*
	──────────────────────────────
	   While sync downloads a PDF
	──────────────────────────────
	A PDF sync keeps on demand is downloaded when it's opened (`pdf-view.ts`), and the view says so: its size,
	and what sync does before it gets to the PDF; then, once sync downloads the PDF itself, a bar with how far.

	→ KEY: sync names the one file it downloads whole now, with its bytes so far (`SyncProgress.file`), and a
	  PDF's bytes climb chunk by chunk. While it names another file, or none, the download waits behind what
	  sync's one queue runs first, and that is what's said.
	→ NOTE: sync's `current` is set while it applies a change from the server, looks at one file, or downloads
	  one: while it names another file, the download hasn't started.
*/

/** How often what sync does is read again while the download runs (ms): often enough for the bar to move smoothly. */
const followEvery = 250

/** What the view shows while a PDF downloads. */
export interface DownloadStatus {
	/** What's happening, in words. */
	text: string
	/** How much of the PDF is here (0 to 1), once sync downloads it; null while it waits, or without sync. */
	fraction: number | null
}

/** A byte count as megabytes, for the download message. */
export function megabytes(bytes: number): string {
	return `${(bytes / 1_048_576).toFixed(bytes < 10_485_760 ? 1 : 0)} MB`
}

/** A count as sync's own status writes it (`1,234`). */
const count = (n: number) => n.toLocaleString('en-US')

/**
 * What the view says while a PDF downloads: `Downloading… 12 MB of 40 MB (30%)` with a bar once sync downloads the
 * PDF itself; before that, `Downloading… (40 MB)` and what sync does first: sending this device's changed files
 * (how far), receiving changes from the server (how many), or another file.
 * @param path - the PDF's path, so sync working on the PDF itself isn't taken for something else
 * @param size - the PDF's size in bytes, as sync's placeholder records it
 * @param progress - sync's progress now; null without sync to ask
 */
export function downloadStatus(path: string, size: number, progress: SyncProgress | null): DownloadStatus {
	const waiting = (text: string): DownloadStatus => ({ text, fraction: null })
	const base = `Downloading… (${megabytes(size)})`
	if (!progress) return waiting(base)
	const { scan, current, log, file } = progress
	if (file?.path === path && file.bytesTotal > 0) {
		const fraction = Math.min(1, file.bytesDone / file.bytesTotal)
		return { text: `Downloading… ${megabytes(file.bytesDone)} of ${megabytes(file.bytesTotal)} (${Math.floor(fraction * 100)}%)`, fraction }
	}
	if (scan && scan.total > 0) return waiting(`${base} · first, sync sends this device’s changed files: ${count(scan.done)} of ${count(scan.total)}`)
	if (!current || current === path) return waiting(base)
	const behind = log.head - log.position
	if (behind > 0) return waiting(`${base} · first, sync receives ${count(behind)} ${behind === 1 ? 'change' : 'changes'} from the server`)
	return waiting(`${base} · first, sync finishes ${current.split('/').pop()}`)
}

/**
 * Says what's happening while a PDF downloads (`downloadStatus`): at once, and again whenever it changes,
 * until the download settles.
 * @param show - shows the status (only when its words or its bar differ from the last shown)
 * @param progress - reads sync's progress now
 * @param download - the download (`downloadNow`): whether the PDF is here now
 * @param every - how often to look again (ms)
 * @returns the download's answer
 */
export async function showWhileDownloading(show: (status: DownloadStatus) => void, path: string, size: number, progress: () => SyncProgress | null, download: Promise<boolean>, every = followEvery): Promise<boolean> {
	let shown: DownloadStatus | null = null
	const say = () => {
		const status = downloadStatus(path, size, progress())
		if (status.text === shown?.text && status.fraction === shown.fraction) return
		shown = status
		show(status)
	}
	say()
	const timer = setInterval(say, every)
	try {
		return await download
	} finally {
		clearInterval(timer)
	}
}

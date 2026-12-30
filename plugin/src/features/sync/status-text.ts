import type { SyncProgress } from '@oxidian/sync-client'
import { missingText, missingWords } from './notice-text'
import { offCode, offText } from './stand'

const count = (n: number) => n.toLocaleString('en-US')

export function formatBytes(n: number): string {
	if (n < 1024) return `${n} B`
	const units = ['KB', 'MB', 'GB', 'TB']
	let v = n / 1024
	let i = 0
	while (v >= 1024 && i < units.length - 1) {
		v /= 1024
		i++
	}
	return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`
}

export function formatAgo(at: number, now: number): string {
	const s = Math.max(0, Math.round((now - at) / 1000))
	if (s < 10) return 'just now'
	if (s < 60) return `${s} seconds ago`
	const m = Math.round(s / 60)
	if (m < 60) return m === 1 ? 'a minute ago' : `${m} minutes ago`
	const h = Math.round(m / 60)
	if (h < 24) return h === 1 ? 'an hour ago' : `${h} hours ago`
	return new Date(at).toLocaleString()
}

/**
 * From how much work a sync run shows its count beside the status bar icon: fewer files than this, and smaller,
 * go by in a moment, and the icon alone (its tooltip has the count) says enough.
 */
export const LOTS = { files: 20, bytes: 50 * 1024 ** 2 }

/**
 * From how many files a download is announced where there's no status bar (drawings, spreadsheets, phones). More
 * than `LOTS`: there it's a notice over the person's work, so only for a long wait such as a first sync.
 */
export const BIG_DOWNLOAD = 200

export interface StatusText {
	connection: string
	/** What it's doing, in a sentence. */
	activity: string
	/** 0–1 while there's a measurable amount left, else null. */
	fraction: number | null
	transferred: string
	synced: string
	problem: string | null
	/** Short, for the status bar's tooltip. */
	short: string
	/** Shown beside the status bar icon while a run has `LOTS` to do (then the same as `short`); null: the icon alone. */
	beside: string | null
}

/** Whether a run of `total` files and `bytes` is long enough to show its count beside the status bar icon. */
const isLots = (total: number, bytes: number) => total >= LOTS.files || bytes >= LOTS.bytes

/**
 * The size of a download to announce where there's no status bar (drawings, spreadsheets, phones): its file count
 * while one of at least `BIG_DOWNLOAD` files runs online whose total is known (a first sync's is from its
 * start), else null. The count can still grow by a file or two made meanwhile: announce on whether there is one,
 * not on its count.
 */
export function bigDownload(p: SyncProgress): number | null {
	return p.state === 'syncing' && p.pull && !p.pull.more && p.pull.total >= BIG_DOWNLOAD ? p.pull.total : null
}

/** Of the parts of this device's vault that can't be looked at (`SyncProgress.unseen`), at most this many are named. */
const NAMED = 3

/** What can't be looked at on this device, and why: the first few by name. */
function unseenText(parts: NonNullable<SyncProgress['unseen']>): string {
	const named = parts.slice(0, NAMED).map(({ path, why }) => `"${path}" (${why})`)
	return [...named, ...(parts.length > NAMED ? [`${count(parts.length - NAMED)} more`] : [])].join(', ')
}

/** Everything the settings and the status bar say about sync, from one progress snapshot. */
export function describe(p: SyncProgress, server: string, now: number): StatusText {
	const host = server.replace(/^https?:\/\//, '').replace(/\/$/, '')
	const off = offCode(p)
	const connection = p.connected ? `Connected to ${host}` : `Not connected to ${host}.${off ? '' : ' Retrying; changes are kept on this device until then.'}`
	const behind = p.log.head - p.log.position
	const holds = (p.unseen ?? []).filter(({ files }) => files > 0)
	const empty = (p.unseen ?? []).filter(({ files }) => files === 0)
	let activity: string
	let fraction: number | null = null
	let short: string
	let beside: string | null = null
	const asks = p.incomplete.asks ?? 0
	const waits = `${count(asks)} file${asks === 1 ? ' waits' : 's wait'} for you`
	if (off) {
		// Whatever else it knows: none of it moves on.
		activity = offText(off)
		short = off === 'revoked' ? 'Not syncing: this device was removed from the vault' : 'Not syncing: see Oxidian settings'
	} else if (p.state === 'paused') {
		const missing = p.missing ? missingText(p.missing) : 'Many files are gone from this device.'
		const { back, them, until } = missingWords(p.missing?.files ?? 0)
		activity = `${missing} ${back}, or delete ${them} for everyone. ${until} Everything else keeps syncing.`
		short = 'Files are missing here: see Oxidian settings'
	} else if (p.scan && p.scan.total > 0) {
		// By size when there's any: one large video shouldn't look like one file's worth of the work.
		fraction = p.scan.bytesTotal > 0 ? p.scan.bytesDone / p.scan.bytesTotal : p.scan.done / p.scan.total
		const size = p.scan.bytesTotal > 0 ? `, ${formatBytes(p.scan.bytesDone)} of ${formatBytes(p.scan.bytesTotal)}` : ''
		activity = `Sending this device's new and changed files: ${count(p.scan.done)} of ${count(p.scan.total)}${size} (${Math.floor(fraction * 100)}%)`
		short = `Syncing: ${count(p.scan.done)} of ${count(p.scan.total)} files`
		if (isLots(p.scan.total, p.scan.bytesTotal)) beside = short
	} else if (p.pull && p.state === 'syncing') {
		// Only while syncing: offline, nothing comes down, and saying so matters more than the count.
		const { done, total, bytesDone, bytesTotal, more } = p.pull
		// By count: notes come with no size, so the bytes are the attachments' alone.
		const size = bytesTotal > 0 ? `, ${formatBytes(bytesDone)} of ${formatBytes(bytesTotal)}` : ''
		if (more) {
			// The total so far: the server's log is read a page at a time, so it can only grow.
			activity = `Receiving new and changed files from the server: ${count(done)} of ${count(total)}${size}, and more to come`
			short = `Syncing: ${count(done)} of ${count(total)}+ files`
		} else {
			fraction = done / total
			const what = p.comingBack ? 'Bringing your files back from the server' : 'Receiving new and changed files from the server'
			activity = `${what}: ${count(done)} of ${count(total)}${size} (${Math.floor(fraction * 100)}%)${p.comingBack ? `, ${count(total - done)} left` : ''}`
			short = `Syncing: ${count(done)} of ${count(total)} files`
		}
		if (isLots(total, bytesTotal)) beside = short
	} else if (p.comingBack && p.state === 'syncing') {
		activity = 'Bringing your files back from the server…'
		short = 'Syncing: bringing files back'
	} else if (behind > 0 && p.state === 'syncing') {
		activity = `Receiving changes from the server: ${count(behind)} left`
		short = 'Syncing: receiving changes'
	} else if (p.state === 'syncing') {
		activity = 'Syncing…'
		short = 'Syncing…'
	} else if (p.state === 'incomplete') {
		const { failed, notTried, sample, pullFailed, lookFailed, toCome } = p.incomplete
		const parts: string[] = []
		if (lookFailed !== undefined) parts.push(`couldn't look through all of this device's files (${lookFailed})`)
		if (holds.length) parts.push(`can't look at ${unseenText(holds)}, so nothing in there is sent or deleted`)
		if (pullFailed) parts.push(`couldn't fetch changes from the server (${pullFailed})`)
		// (They're among the failed ones as well. No try helps them, so what else failed is said apart.)
		if (asks) parts.push(`${waits}, as ${asks === 1 ? 'it keeps' : 'they keep'} clashing (Conflict copies, in Oxidian's settings)`)
		if (failed > asks) parts.push(`${count(failed - asks)} ${asks ? 'other ' : ''}file${failed - asks === 1 ? '' : 's'} couldn't be synced`)
		if (notTried) parts.push(`${count(notTried)} not tried yet`)
		if (toCome) parts.push(`${count(toCome)} file${toCome === 1 ? " hasn't" : "s haven't"} come down yet`)
		else if (toCome === null) parts.push('some files may still have to come down')
		const first = sample[0] ? ` First: ${sample[0].path}: ${sample[0].message}` : ''
		activity = `Sync incomplete: ${parts.join(', ')}. Tried again every minute.${first}`
		short = `Sync incomplete: ${parts.join(', ')}`
	} else if (p.state === 'offline') {
		activity = p.lastSynced ? `Offline. Last in sync ${formatAgo(p.lastSynced, now)}.` : 'Offline. Not synced yet.'
		// The server was reached, and says why it doesn't go on.
		if (p.refusal === 'rate-limited' || p.refusal === 'server-error') activity += ` ${p.incomplete.pullFailed}`
		short = 'Offline: changes are kept and sent when back online'
	} else {
		activity = p.lastSynced ? `Up to date (checked ${formatAgo(p.lastSynced, now)})` : 'Up to date'
		if (empty.length) activity += `, but for what this device can't look at: ${unseenText(empty)}`
		short = 'Synced'
	}
	// (While it syncs too: at every pass the words would go and come.)
	if (asks && !off) beside ??= waits
	if (p.current && !off) activity += ` · ${p.current}`
	const transferred = `Sent ${count(p.uploaded.files)} file${p.uploaded.files === 1 ? '' : 's'} (${formatBytes(p.uploaded.bytes)}) · received ${count(p.downloaded.files)} (${formatBytes(p.downloaded.bytes)})`
	const synced = `${count(p.synced)} file${p.synced === 1 ? '' : 's'} on this device in sync with the server`
	const problem = p.lastError ? `${p.lastError.path ? `${p.lastError.path}: ` : ''}${p.lastError.message} (${formatAgo(p.lastError.at, now)})` : null
	return { connection, activity, fraction, transferred, synced, problem, short, beside }
}

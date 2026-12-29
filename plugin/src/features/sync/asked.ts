/*
	──────────────────────────────
	   Other programs ask: is it on the server?
	──────────────────────────────
	Another program on this computer puts a question in `.oxidian/sync-status/` of the vault, and this answers it there.
	The exact shape, for whoever writes such a program, is docs/sync-status.md: change both together.

	→ KEY: files, not a local port. Any web page could call a port, which then needs a key, and a file to find both.
	→ KEY: an answer says only what the asker could find out from the disk, but for whether the server has it: never a word
	  of the engine's own messages (they can name the server or a person), only the reasons in `WhyNot` and `WhyUnknown`.
	  Asked for it, also whether anybody else in the vault sees a file: never who, nor how many; and whether one of the
	  person's own AI accesses gets it, or why none does: never which, and nothing of what the person themselves can't see.
	→ KEY: who may write in the vault may not write everywhere (an agent that is held to one folder), and an answer has some of
	  the asker's own words in it. So no link is followed in here: not the folder's, nor one that lies where an answer goes.
	→ KEY: nothing is written, and no folder made, until somebody asks. Until then this lists one folder that isn't there,
	  once a second.
	→ KEY: questions take turns (`Turns`): a large one is held after each half second of reading for whoever has had less, so one file is answered in
	  a moment also while a thousand are being read.
	→ `.oxidian/` never syncs, so questions and answers stay on this computer.
	→ NOTE: looked at by a timer, not by watching the folder: a watch needs the folder to be there, and misses changes on
	  some network drives. Obsidian's timers keep going when it's minimised (it says so to Chromium).
*/

import type { AgentsGet, OthersSee } from '@oxidian/protocol'
import { looksAtEachFully } from '@oxidian/sync-client'
import type { AskedAlong, AskedPath, AtServer, ByteHash, Read, SyncEngine } from '@oxidian/sync-client'

/** Where questions and answers lie, in the vault. */
export const ASK_FOLDER = '.oxidian/sync-status'

const ASK = /^([A-Za-z0-9_-]{1,64})\.ask\.json$/
const ANSWER = /^([A-Za-z0-9_-]{1,64})\.answer\.json(\.part)?$/
/** The most one question may be: paths, bytes; and how many are worked on at a time (more wait their turn). */
const MAX_PATHS = 1000
const MAX_BYTES = 1024 * 1024
const MAX_ASKS = 20
/** The longest path the server takes. */
const MAX_PATH = 1024
/** A question older than this is taken away, with its answer: whoever asked has gone. */
const FORGOTTEN_MS = 10 * 60_000
/** An answer that isn't the last is written again this often, so its time says that Obsidian is still there. */
const RENEW_MS = 4_000
/** A question that can't be read may still be being written. */
const HALF_WRITTEN_MS = 3_000
/** What isn't there yet is asked about again after a second, then two, and so on up to this. */
const AGAIN_AT_MOST_MS = 15_000
/** What a look at everything found is told only this soon after it: a folder may be moved outside Obsidian at any time. */
const LOOK_HOLDS_MS = 20_000
/** A file's time may be this much before it was written, by the clock that looks go by. */
const FILE_TIME_MS = 100

/** So long one question reads before another has its turn. A file that is read in less is a quick one. */
const PORTION_MS = 500
/** Whoever has waited this long for a turn is next, however much it had. (Longer than it takes until each of `MAX_ASKS` had one.) */
const OVERDUE_MS = 15_000
/** What was found so far is told after a second, then two more, and so on up to this: each time the server is asked. */
const TELL_AT_MOST_MS = 8_000
/** Questions about no more paths and bytes than this can share a request, for so many paths in all. */
const SMALL_PATHS = 10
const SMALL_BYTES = 1024 * 1024
const SHARED_PATHS = 50
/** A file that was written this lately may be written again without its times telling. */
const JUST_WRITTEN_MS = 3_000
/**
 * Only of files up to this size is it kept what was read. Programs that change a file without its times telling are those that hold a large one open (a
 * database) or put all of its times back (an encrypted container, none of which is this small); and reading a small one costs nearly as much as looking for it.
 */
const KNOWN_AT_MOST = 256 * 1024
/** Linux: the kinds of disk (`statfs`) that keep a time of their own for good. Others make one up from the time that programs set: at once, or later. */
const KEEP_TIMES: ReadonlySet<number> = new Set([
	0xef53, // ext4
	0x9123683e, // btrfs
	0x58465342, // xfs
	0xf2f52010, // f2fs
	0x2fc12fc1, // zfs
	0x01021994, // tmpfs
	0x794c7630 // overlay
])

/** What an answer file holds. */
export interface Answer {
	version: 1
	/** When this was so, in ms. */
	at: number
	/** Nothing more comes: this is the last answer to the question. */
	done: boolean
	/** Of one that isn't the last: all is said but for what something else on this device waits for. */
	looked?: true
	/** Of one that isn't the last: so many of the files were looked at. While it's fewer than all, `waiting` may also mean that a file's turn is still to come. */
	checked?: number
	/** Each path as it was asked. */
	files?: Record<string, FileAnswer & { others?: OthersSee } & AgentsSay>
	/** The question can't be read, or asks for too much. */
	error?: 'bad-ask'
}

/** Whether one of the person's AI accesses gets what is at a path; `agentsWhy`: why none does. Both left out: it isn't known. */
export interface AgentsSay {
	agents?: boolean
	agentsWhy?: Exclude<AgentsGet, true>
}

/** `folder`: only files are looked at. `bad-path`: no path inside the vault. */
export type FileAnswer = AtServer | { state: 'folder' } | { state: 'refused'; reason: 'bad-path' }

/** The disk, by paths in the vault. Node's own functions, as Obsidian's adapter can't replace a file in one step. */
export interface AskDisk {
	/** The names in a folder; none when it isn't there, or when it or a folder above it in the vault is a link. */
	list(folder: string): Promise<string[]>
	/** Of a plain file: null when there is none, or something else (a folder, a link, a pipe). `id`: another when it was made anew. */
	stat(path: string): Promise<{ size: number; mtime: number; id: string } | null>
	/**
	 * `stat`, with when anything about the file last changed by the disk's own clock, which a program that puts back `mtime` doesn't set. null also where the
	 * disk isn't known to keep such a time.
	 */
	times(path: string): Promise<{ size: number; mtime: number; id: string; changed: number } | null>
	/** Whether there is a folder at a path of the vault (a link to one counts, as it does for Obsidian). */
	isFolder(path: string): Promise<boolean>
	/** Whether a path of the vault is the place it names, spelled as on the disk and as Obsidian has it: no link on the way, no other name. */
	isItself(path: string): Promise<boolean>
	read(path: string): Promise<string>
	/** Writes a file anew, never through a link. */
	write(path: string, text: string): Promise<void>
	/** Over whatever is at `to`, in one step. */
	rename(from: string, to: string): Promise<void>
	/** Nothing happens when it isn't there. */
	remove(path: string): Promise<void>
}

/** What answering needs. */
export interface AskPorts {
	disk: AskDisk
	/** The engine, or null while there is none. */
	engine(): Pick<SyncEngine, 'atServer' | 'othersSee' | 'agentsGet' | 'othersAndAgents' | 'flush'> | null
	/** There is none yet, but there will be: Obsidian is only just starting. */
	starting(): boolean
	sha256(): ByteHash
	now(): number
}

/** One time that sync looked at everything for a question. */
interface Look {
	began: number
	ended: number
}

/** A question being answered. */
interface Asked {
	/** What it had of the disk so far. */
	turns: Turn
	/** Being worked on, or waiting for its turn. */
	busy: boolean
	/** Something failed as it shared a request: it shares none any more, so whatever it was holds up no other. */
	alone: boolean
	/** Which file it was read from: a new one of the same name is another question. */
	from: string
	paths: string[]
	/** What is known of its paths so far. */
	files: Map<string, FileAnswer>
	/** Those of them that were looked at. */
	checked: Set<string>
	/** Whether anybody else sees them: that somebody does as soon as a file has settled, that nobody does once all have; null: not asked. */
	others: Map<string, OthersSee> | null
	/** The paths that the server was asked about for that already, before all had settled. */
	sought: Set<string>
	/** The server's word on which of them the person's AI accesses get, once all have settled; null: not asked. */
	agents: Map<string, AgentsGet> | null
	/** The look at everything that it goes by; null: it waits for one. Until then nothing found in a file's way counts, as it may be old. */
	look: Look | null
	/** Something of this device waited when the server was asked last. */
	waits: boolean
	/** That nobody else sees any of it may still come out without a look at everything: nothing but this device was in the way so far. */
	mayBeClosed: boolean
	/** `Answer.looked`: sync looked at everything for it, and the server was asked about each path since. */
	looked: boolean
	/** How often the server was asked for it since, and no sooner than when it's asked again. */
	tries: number
	next: number
	/** What its answer says, and nothing more will come. */
	says: Pick<Answer, 'files' | 'looked' | 'checked' | 'error'>
	last: boolean
	/** What was written last, as text without its time, and when. */
	written: string
	writtenAt: number
}

/** A question, by its name. */
type Named = [id: string, asked: Asked]

/** What the server said of who sees some paths, for a question that shares the request: of those that are the places they name. */
interface Seen {
	all: AskedPath[]
	others: ReadonlyMap<string, OthersSee>
	agents: ReadonlyMap<string, AgentsGet>
}

/**
 * Keeps something that costs the server from being done all the time because a program asks all the time: the more often it
 * was done in the last ten minutes, the longer the next one waits. Up to an upper end, as a program may ask often for good reason; but who goes on all
 * the time waits longer again.
 */
class Pace {
	private times: number[] = []

	/**
	 * @param each - how much longer the next one waits for each of them
	 * @param free - so many come at once
	 * @param most - none waits longer than this...
	 * @param often - ...until there were so many
	 */
	constructor(
		private readonly each: number,
		private readonly free: number,
		private readonly most: number,
		private readonly often: number
	) {}

	mayGo(now: number): boolean {
		this.times = this.times.filter((at) => now - at < 10 * 60_000)
		return this.times.length < this.free || now - this.times[this.times.length - 1] >= this.wait(this.times.length)
	}

	/** How long the next one waits after so many. */
	private wait(times: number): number {
		return Math.min(this.most, this.each * (times - this.free + 1)) + this.each * Math.max(0, times - this.often)
	}

	went(now: number): void {
		this.times.push(now)
	}
}

/** What a question had of the disk: how long it read, and how long it waited for others meanwhile. */
export interface Turn {
	had: number
	waited: number
}

/**
 * Has one question at a time at work. The next is who has had least, so a small one goes before a large one, unless somebody has waited too long: then
 * they are.
 */
export class Turns {
	private at: Turn | null = null
	private since = 0
	private waiting: { turn: Turn; from: number; go(): void }[] = []

	constructor(private readonly now: () => number) {}

	/** Waits until it's this one's turn. `end` must follow. */
	async begin(turn: Turn): Promise<void> {
		if (this.at) await new Promise<void>((go) => this.waiting.push({ turn, from: this.now(), go }))
		else this.start(turn)
	}

	end(): void {
		if (this.at) this.at.had += Math.abs(this.now() - this.since)
		this.at = null
		const next = this.next()
		if (!next) return
		this.waiting = this.waiting.filter((one) => one !== next)
		this.start(next.turn)
		next.go()
	}

	/** Lets somebody else go first, once this one has had its portion. */
	async pause(turn: Turn): Promise<void> {
		// (Either way: a clock that was set back would have it go on for good.)
		if (!this.waiting.length || Math.abs(this.now() - this.since) < PORTION_MS) return
		const from = this.now()
		this.end()
		await this.begin(turn)
		turn.waited += this.now() - from
	}

	private start(turn: Turn): void {
		this.at = turn
		this.since = this.now()
	}

	private next() {
		const [first] = this.waiting
		if (!first || this.now() - first.from >= OVERDUE_MS) return first
		return this.waiting.reduce((least, one) => (one.turn.had < least.turn.had ? one : least))
	}
}

/** Answers other programs' questions, one look at the folder after the other. */
export class Asks {
	private readonly asked = new Map<string, Asked>()
	private running = false
	/** Sync is looking at everything for a question. */
	private looking = false
	/** The last one, for any question. */
	private lastLook: Look | null = null
	/** Whole looks: a program that puts one question after the other gets some 160 an hour... */
	private readonly looks = new Pace(2_000, 2, 10_000, 20)
	/**
	 * ...and to the server: some 750 times an hour for the first answer to a question, and as often for all that is asked again. (Whether a folder is closed
	 * takes four requests, so programs that ask all day long use most of the 100,000 that are free.) What a long reading has found so far is asked about besides
	 * (`TELL_AT_MOST_MS`): that takes at least a second of reading each time, and what is read again rests.
	 * → KEY: never one for both. Files that aren't there yet are asked about again and again, and a few programs that wait for some used up what there was: a
	 *   new question, answered at once by itself, then waited for minutes.
	 */
	private readonly requests = { first: new Pace(250, 20, 3_000, 120), again: new Pace(250, 20, 3_000, 120) }
	/** By path, of files that wait or take long to read: when one was last read, and how long that took (`rested`). */
	private readonly reads = new Map<string, { at: number; took: number }>()
	/** What was read, for files that needn't be read again while they are as they were; and since when: nothing in it is older than `FORGOTTEN_MS`. */
	private readonly known = new Map<string, Read>()
	private knownSince = 0
	private readonly turns: Turns
	/** Answers are written one after the other: never an older one over a newer. */
	private writes: Promise<void> = Promise.resolve()
	/** What failed last, so it's told once and not every second. */
	private told = ''

	constructor(private readonly ports: AskPorts) {
		this.turns = new Turns(ports.now)
	}

	/**
	 * Looks for questions, and answers what can be answered. Never throws. Those that an earlier look is still at are only kept fresh.
	 * @returns once it's through with those it took up itself
	 */
	async tick(): Promise<void> {
		for (const [id, asked] of this.asked) void this.write(id, asked)
		if (this.running) return this.writes
		this.running = true
		let shared: Named[][] = []
		try {
			await this.takeIn()
			shared = await this.share([...this.asked].filter(([, asked]) => !asked.busy))
		} catch (e) {
			this.failed('looking for questions', e)
		} finally {
			this.running = false
		}
		await Promise.all(shared.map((some) => this.alone(some.map(([id]) => id).join(), () => this.answer(some))))
		this.lookNow()
		await this.writes
	}

	/** Takes in new questions, and lets go of those that nobody waits for. */
	private async takeIn(): Promise<void> {
		const { disk, now } = this.ports
		// (Either way: a clock that was set back would have a file rest for good.)
		for (const [path, { at }] of this.reads) if (Math.abs(now() - at) > FORGOTTEN_MS) this.reads.delete(path)
		if (Math.abs(now() - this.knownSince) > FORGOTTEN_MS) {
			this.known.clear()
			this.knownSince = now()
		}
		const names = await disk.list(ASK_FOLDER)
		if (!names.length && !this.asked.size) return
		const there = new Set(names.flatMap((name) => ASK.exec(name)?.[1] ?? []))

		// Whoever asked is done with it (or it was left from before): the answer goes too.
		for (const id of this.asked.keys()) if (!there.has(id)) this.asked.delete(id)
		for (const name of names) {
			const id = ANSWER.exec(name)?.[1]
			if (id && !there.has(id)) await this.alone(name, () => disk.remove(`${ASK_FOLDER}/${name}`))
		}

		for (const id of there) await this.alone(id, () => this.take(id))
	}

	/** Does one step for one question: what fails in it is told, and stops none of the others. */
	private async alone(what: string, step: () => Promise<void>): Promise<void> {
		try {
			await step()
		} catch (e) {
			this.failed(what, e)
		}
	}

	/** REPORT, once until something else fails: whoever asked gets no answer, or an old one, and takes that for "can't be told". */
	private failed(what: string, e: unknown): void {
		const told = `${what}: ${e instanceof Error ? e.message : String(e)}`
		if (told === this.told) return
		this.told = told
		console.error(`Oxidian: couldn't answer a program that asked what is synced (${what})`, e)
	}

	/** Takes an answer away: after one that is just being written, which would be there again for whoever asks next by this name. */
	private unanswer(id: string): Promise<void> {
		const gone = this.writes.then(() => this.ports.disk.remove(`${ASK_FOLDER}/${id}.answer.json`))
		// (Whoever took it away hears when that fails; what is to be written goes on.)
		this.writes = gone.catch(() => {})
		return gone
	}

	/** Takes in a question that is new, and takes away one that is too old. */
	private async take(id: string): Promise<void> {
		const { disk, now } = this.ports
		const file = `${ASK_FOLDER}/${id}.ask.json`
		const stat = await disk.stat(file)
		if (!stat) return void this.asked.delete(id)
		// (Either way: a clock that was set back would keep one for good.)
		const age = Math.abs(now() - stat.mtime)
		if (age > FORGOTTEN_MS) {
			this.asked.delete(id)
			await disk.remove(file)
			await this.unanswer(id)
			return
		}
		const from = nameOf(stat)
		if (this.asked.get(id)?.from === from) return
		// Another question under the same name, or one from before: the answer that is there is none to this. Until it's gone, this one isn't taken in.
		this.asked.delete(id)
		await this.unanswer(id)
		if ([...this.asked.values()].filter((asked) => !asked.last).length >= MAX_ASKS) return

		const small = stat.size <= MAX_BYTES
		const ask = small ? askIn(await disk.read(file)) : null
		if (!ask && small && age < HALF_WRITTEN_MS) return
		const paths = ask?.paths ?? []
		const files = new Map(paths.map((path): [string, FileAnswer] => [path, { state: 'waiting' }]))
		const others = ask?.others ? new Map<string, OthersSee>() : null
		const agents = ask?.agents ? new Map<string, AgentsGet>() : null
		const says: Asked['says'] = ask ? { files: shown({ files, others, agents }) } : { error: 'bad-ask' }
		if (ask) says.checked = 0
		this.asked.set(id, { turns: { had: 0, waited: 0 }, busy: false, alone: false, from, paths, files, checked: new Set(), others, sought: new Set(), agents, look: null, waits: false, mayBeClosed: true, looked: false, tries: 0, next: 0, says, last: !ask, written: '', writtenAt: 0 })
	}

	/**
	 * Has sync look at everything now, hidden folders too, when a question waits for that: the same whole pass as every
	 * minute's, so nothing goes that wouldn't have gone then.
	 */
	private lookNow(): void {
		const { engine, now } = this.ports
		const sync = engine()
		if (!sync || this.looking || !this.looks.mayGo(now())) return
		const waiting = [...this.asked.values()].filter((asked) => !asked.last && !asked.look && asked.tries)
		if (!waiting.length) return

		this.looking = true
		const began = now()
		this.looks.went(began)
		sync
			.flush({ waitMs: 0 })
			.then(() => {
				this.lastLook = { began, ended: now() }
				for (const asked of waiting) Object.assign(asked, { look: this.lastLook, tries: 0, next: 0 })
			})
			// They keep waiting, and the next look tries again.
			.catch((e: unknown) => this.failed('having sync look', e))
			.finally(() => (this.looking = false))
	}

	/**
	 * Puts those together that one request will do for: small ones about files, and those that ask the same about folders. Each other one is by itself.
	 * → KEY: requests have a pace (`requests`), by which one may have to wait some seconds after the last. Of ten small questions, each with its own, the last
	 *   waited for all the others.
	 * → KEY: only so many folders as the engine still looks at each of as if it were asked about alone (where-it-was.ts). With more it looks at fewer files of
	 *   each, and could miss that one is gone: "nobody sees it" would be said because others asked at the same moment.
	 */
	private async share(all: Named[]): Promise<Named[][]> {
		const shared: { alike: string | null; some: Named[] }[] = []
		for (const one of all) {
			const [, asked] = one
			// (RECOVER: what can't be looked at is asked about by itself, and its answer says so.)
			const alike = this.isDue(asked) ? await this.alike(asked).catch(() => null) : null
			const fits = (some: Named[]) => {
				const paths = [...some, one].flatMap(([, { paths }]) => paths)
				return paths.length <= SHARED_PATHS && (!isAboutFolders(asked) || looksAtEachFully(paths.map((path) => path.replace(/\/$/, ''))))
			}
			const room = alike === null ? undefined : shared.find((group) => group.alike === alike && fits(group.some))
			if (room) room.some.push(one)
			else shared.push({ alike, some: [one] })
		}
		return shared.map(({ some }) => some)
	}

	/** The same for all that can share a request; null for one that can't. */
	private async alike(asked: Asked): Promise<string | null> {
		const { paths, others, agents } = asked
		if (asked.alone || paths.length > SMALL_PATHS) return null
		const pace = this.paceOf(asked) === this.requests.first ? 'first' : 'again'
		const asksWho = !!others || !!agents
		if (isAboutFolders(asked)) return asksWho ? `${pace} ${!!others} ${!!agents}` : null
		// (Who sees files is asked once they have settled, for each question by itself.)
		if (asksWho) return null
		let size = 0
		// (A link has no size of its own here: what it leads to may be large.)
		for (const path of openOf(asked).filter(isInside)) size += (await this.ports.disk.stat(path))?.size ?? ((await this.ports.disk.isItself(path)) ? 0 : Infinity)
		return size <= SMALL_BYTES ? pace : null
	}

	/**
	 * One step for some questions that share it, when there is one to do and it's their turn.
	 * → KEY: it keeps the turn until who sees something has been answered, too: that is never asked twice at a time. The engine reads on in the server's log for it
	 *   (`SyncEngine.movedThere`), and of two at once the slower would put a file's older place over its newer one: "nobody" of a folder that was moved.
	 */
	private async answer(some: Named[]): Promise<void> {
		const { turns } = some[0][1]
		if (some.some(([, asked]) => this.isDue(asked))) {
			for (const [, asked] of some) asked.busy = true
			await this.turns.begin(turns)
			try {
				// (Others had their turn meanwhile.)
				const due = some.filter(([id, asked]) => this.asked.get(id) === asked && this.isDue(asked))
				if (due.length) await this.step(due, turns)
			} catch (e) {
				for (const [, asked] of some) asked.alone = true
				throw e
			} finally {
				for (const [, asked] of some) asked.busy = false
				this.turns.end()
			}
		}
		for (const [id, asked] of some) await this.write(id, asked)
	}

	/** (Once for all of a step: what comes out of it makes it one that is asked again, and what it took would count there.) */
	private paceOf(asked: Asked): Pace {
		return asked.tries || asked.look ? this.requests.again : this.requests.first
	}

	private isDue(asked: Asked): boolean {
		const now = this.ports.now()
		if (asked.last || now < asked.next) return false
		const open = openOf(asked)
		return (!open.length || this.rested(open).length > 0) && this.paceOf(asked).mayGo(now)
	}

	private async step(some: Named[], turn: Turn): Promise<void> {
		const pace = this.paceOf(some[0][1])
		/** (Of now: one that ends later says nothing of what was found before.) */
		const { lastLook } = this
		const all = some.map(([id, asked]) => {
			const open = openOf(asked)
			return { id, asked, open, ready: this.rested(open), look: asked.look, isThere: () => this.asked.get(id) === asked }
		})
		const isWanted = () => all.some(({ isThere }) => isThere())

		const found = await this.find([...new Set(all.flatMap(({ ready }) => ready))], turn, pace, {
			goOn: async () => {
				if (isWanted()) await this.turns.pause(turn)
				return isWanted()
			},
			soFar: (answers) => {
				for (const { asked, ready, look } of all) {
					this.note(asked, only(answers, ready), look)
					asked.says = { checked: asked.checked.size, files: shown(asked) }
				}
			}
		})
		const seen = all.length > 1 && isWanted() ? await this.whoSees(all.map(({ asked }) => asked), found, pace) : null
		for (const { id, asked, open, ready, look, isThere } of all) {
			if (!isThere()) continue
			// → KEY: a look that ended meanwhile isn't in what the server said before, and the last word would go by it. So this one asks again, at once and with the
			//   others that do. Not here by itself: that takes a request for each, and "nobody" would be told to those after it when it's no longer so.
			if (all.length > 1 && isAboutFolders(asked) && asked.look !== look) continue
			await this.alone(id, async () => {
				const by = look ?? (ready.length === open.length ? await this.recentLook(only(found, ready), lastLook) : null)
				await this.conclude(asked, only(found, ready), look, by, pace, seen)
			})
		}
	}

	/** Who sees the folders of some questions that ask the same: in one request, when one of them would ask now. */
	private async whoSees(some: Asked[], found: ReadonlyMap<string, FileAnswer>, pace: Pace): Promise<Seen | null> {
		const { engine, now } = this.ports
		const sync = engine()
		const [{ others, agents }] = some
		const isRecent = (look: Look | null) => !!look && now() - look.ended <= LOOK_HOLDS_MS
		if (!sync || !(others || agents) || !some.some((asked) => !others || asked.waits || asked.mayBeClosed || isRecent(asked.look ?? this.lastLook))) return null
		// (What a folder is was found once and for all: it isn't looked for again.)
		const files = new Map([...some.flatMap((asked) => [...asked.files]), ...found])
		const all = await this.itself([...files.keys()], files, pace)
		if (!all.length) return { all, others: new Map(), agents: new Map() }
		if (others && agents) return { all, ...(await sync.othersAndAgents(all)) }
		return { all, others: others ? await sync.othersSee(all) : new Map(), agents: agents ? await sync.agentsGet(all) : new Map() }
	}

	/**
	 * Takes in what was found of a question's files, and finds the rest of its answer.
	 * @param look - what it went by when that was begun; `by`: what it goes by now
	 */
	private async conclude(asked: Asked, found: ReadonlyMap<string, FileAnswer>, look: Look | null, by: Look | null, pace: Pace, seen: Seen | null): Promise<void> {
		const { now } = this.ports
		const lookedMeanwhile = asked.look !== look
		this.note(asked, found, by)
		asked.look ??= by
		const { paths } = asked
		const next = await this.see(asked, pace, seen && { all: seen.all.filter(({ path }) => paths.includes(path)), others: only(seen.others, paths), agents: only(seen.agents, paths) })
		if (next === 'look' && !lookedMeanwhile) asked.look = null
		asked.looked ||= next === 'device'
		asked.last = next === 'nothing'
		asked.says = { ...(asked.last ? {} : { ...(asked.looked ? { looked: true } : {}), checked: asked.checked.size }), files: shown(asked) }
		// (Looked meanwhile: asked about at once.)
		if (!lookedMeanwhile) asked.next = now() + Math.min(1000 * 2 ** asked.tries++, AGAIN_AT_MOST_MS)
	}

	/** Notes what was found, as far as it counts by that look, or without one. */
	private note(asked: Asked, found: ReadonlyMap<string, FileAnswer>, by: Look | null): void {
		// (While Obsidian is only just starting, nothing was looked at.)
		const isLooked = !!this.ports.engine()
		for (const [path, is] of found) {
			asked.files.set(path, by || isSure(path, is) ? is : { state: 'waiting' })
			if (isLooked) asked.checked.add(path)
		}
	}

	/**
	 * That look, if it's a recent one and says all there is to say of a question that was put since: each of its files has settled by it, and none was
	 * written after it.
	 */
	private async recentLook(found: ReadonlyMap<string, FileAnswer>, look: Look | null): Promise<Look | null> {
		const { disk, now } = this.ports
		if (!look || now() - look.ended > LOOK_HOLDS_MS) return null
		for (const [path, is] of found) {
			if (!isLast(is)) return null
			const file = isSure(path, is) ? null : await disk.stat(path)
			if (file && file.mtime >= look.began - FILE_TIME_MS) return null
		}
		return look
	}

	/**
	 * Those of some files that may be read now. What would be read again rests first, for five times as long as reading it all took last time, so a large
	 * file that isn't there yet, or that is asked about all the time, doesn't keep the disk busy.
	 * → KEY: only what would be read AGAIN rests (`reads`), and never what is asked about for the first time beside it. A pause after every round held up all
	 *   questions, for minutes on a busy computer, also those with nothing to read; and the look they had waited for was too old by then (`LOOK_HOLDS_MS`),
	 *   so it was made once more.
	 */
	private rested(paths: string[]): string[] {
		const resting = new Set(paths.filter((path) => this.reads.has(path) && !this.known.has(path)))
		const before = [...resting].map((path) => this.reads.get(path)!)
		const took = before.reduce((sum, read) => sum + read.took, 0)
		const last = Math.max(...before.map(({ at }) => at))
		return this.ports.now() < last + 5 * took ? paths.filter((path) => !resting.has(path)) : paths
	}

	/** Has none of those rest that settled and were quick to read. */
	private restNone(found: ReadonlyMap<string, FileAnswer>): void {
		for (const [path, is] of found) if (isLast(is) && (this.reads.get(path)?.took ?? 0) < PORTION_MS) this.reads.delete(path)
	}

	/**
	 * What a file is like now, for `AskedAlong.sign`.
	 * → KEY: the size and the time that programs see aren't enough: some set the old time again after they wrote. So the disk's own time counts too, and where it
	 *   keeps none the file is read each time. And a time may stand for a while of up to two seconds, so nothing is said of a file that was only just written.
	 * → GOTCHA: a program that holds a small file open and writes the same size into it may have the disk tell the new time only later (through a memory map, say).
	 *   The answer then names the hash of what was there before, for ten minutes at most: whoever compares it, as docs/sync-status.md says, notices.
	 */
	private async sign(path: string): Promise<string | null> {
		// Obsidian reads these under another spelling: a file of that name may lie beside this one.
		if (path !== path.normalize('NFC') || /[\u00A0\u202F]/.test(path)) return null
		const file = await this.ports.disk.times(path)
		if (!file || file.size > KNOWN_AT_MOST || this.ports.now() - Math.max(file.mtime, file.changed) < JUST_WRITTEN_MS) return null
		return `${file.id} ${file.size} ${file.mtime} ${file.changed}`
	}

	/** Takes a file's SHA-256, and notes how long reading it takes, without what others had of that: at each piece, as one that fails halfway was read too. */
	private timed(path: string, turn: Turn): ByteHash {
		const { now, sha256 } = this.ports
		const hash = sha256()
		const began = now() - turn.waited
		return {
			update: (bytes) => {
				this.reads.set(path, { at: now(), took: now() - turn.waited - began })
				hash.update(bytes)
			},
			digest: () => hash.digest()
		}
	}

	/** What the answers for some paths are now. */
	private async find(paths: string[], turn: Turn, pace: Pace, along: Pick<AskedAlong, 'goOn' | 'soFar'>): Promise<Map<string, FileAnswer>> {
		const { disk, engine, now, starting } = this.ports
		const files = new Map(paths.map((path): [string, FileAnswer] => [path, { state: 'refused', reason: 'bad-path' }]))
		const inside = paths.filter((path) => isInside(path.replace(/\/$/, '')))
		const sync = engine()
		if (!sync) {
			for (const path of inside) files.set(path, starting() ? { state: 'waiting' } : { state: 'unknown', reason: 'sync-off' })
			return files
		}
		const names: string[] = []
		for (const path of inside) {
			const isFolder = await disk.isFolder(path.replace(/\/$/, ''))
			// (Said to be a folder, and none is there: no file is looked for.)
			if (isFolder || path.endsWith('/')) files.set(path, { state: isFolder ? 'folder' : 'missing' })
			else names.push(path)
		}
		if (!names.length) return files
		pace.went(now())
		// (By its own reading, not by what others had of the disk meanwhile: many large questions at once would ask at nearly every turn.)
		const own = () => now() - turn.waited
		let told = own()
		let wait = 1000
		const isDue = () => {
			if (own() - told < wait) return false
			told = own()
			wait = Math.min(wait * 2, TELL_AT_MOST_MS)
			return true
		}
		const found = await sync.atServer(names, (path) => this.timed(path, turn), { ...along, isDue, reads: this.known, sign: (path) => this.sign(path) })
		this.restNone(found)
		for (const [path, is] of found) files.set(path, is)
		return files
	}

	/**
	 * @description Finds whether anybody else sees what is at each path, or a new file there, and whether an AI access gets it, as was asked. What stays out
	 *   of either can't be told.
	 * → KEY: that somebody sees a file is said as soon as that file has settled, whatever the others wait for. That nobody does is said at the end alone:
	 *   all have settled. It needs no look at everything, which can take minutes while much is being sent: sync looks at the folders themselves as it's asked
	 *   (`SyncEngine.othersSee`), and says it of none that isn't certainly where the server has it.
	 * → KEY: with the last word, and as often as it's asked for, each path is asked about again: what was said before may have changed.
	 * @param seen - the server's word of just now, when it was asked for several questions; null: this one asks by itself
	 * @returns what the question waits for: `files`, those that haven't settled; `look`, one at everything; `device`, something here that is still to be
	 *   sent, moved or decided; or `nothing`: this was the last word
	 */
	private async see(asked: Asked, pace: Pace, seen: Seen | null): Promise<'files' | 'look' | 'device' | 'nothing'> {
		const { paths, files, others, agents, look, sought } = asked
		const { engine, now } = this.ports
		const settled = [...files.values()].every(isLast)
		const sync = engine()
		// (Nobody can be asked any more: what was said before doesn't stand as the last word.)
		if (!sync) others?.clear()
		if (!sync || (!others && !agents)) return settled ? 'nothing' : 'files'

		const isRecent = !!look && now() - look.ended <= LOOK_HOLDS_MS
		const unseen = () => (others ? paths.filter((path) => others.get(path) !== true) : [])
		/** Those that somebody sees by the server's word of just now. */
		const fresh = new Set<string>()
		// (Of any other the server knows only what the last look brought it: a folder may have been moved here since.)
		const isSynced = (path: string) => files.get(path)!.state === 'synced'
		/** The server said it of every path just now: nobody else sees what is there, but where a file is that somebody sees. (All have settled then.) */
		let isSaid = false
		const seeEarly = async (some: string[]) => {
			for (const path of some) sought.add(path)
			const says = seen?.others ?? (await sync.othersSee(await this.itself(some, files, pace)))
			isSaid = paths.every((path) => says.get(path) === false || (says.get(path) === true && isSynced(path)))
			if (isSaid) {
				for (const path of paths) others!.set(path, says.get(path)!)
				return false
			}
			if (settled) asked.mayBeClosed = paths.every((path) => says.has(path) && (says.get(path) !== true || isSynced(path)))
			for (const path of some) {
				// (A folder never settles: that somebody sees it was said after a look, and is only confirmed here.)
				const isSeen = says.get(path) === true && (isSynced(path) || others!.get(path) === true)
				others!.set(path, isSeen || 'unknown')
				if (isSeen) fresh.add(path)
			}
			return [...says.values()].includes('unknown')
		}

		if (!settled || !isRecent) {
			// (Another look says no more while something waits here: first it's asked whether that is over.)
			const early = settled ? (others && (asked.waits || asked.mayBeClosed) ? paths : []) : unseen().filter((path) => isSynced(path) && !sought.has(path))
			const waits = early.length > 0 && (seen || pace.mayGo(now())) && (await seeEarly(early))
			if (!settled) return 'files'
			if (isSaid && !agents) return 'nothing'
			if (!isSaid && unseen().length) return asked.waits && waits ? 'device' : 'look'
		}

		const isKnown = isRecent || isSaid
		const rest = others ? paths.filter((path) => !fresh.has(path)) : []
		const all = seen?.all ?? (await this.itself(agents ? paths : rest, files, pace))
		if (!all.length) {
			// (None is the place it names any more.)
			for (const path of rest) others!.set(path, 'unknown')
			return 'nothing'
		}
		// (Asked for both, in one request.)
		const says = seen ?? (agents && rest.length ? await sync.othersAndAgents(all) : { others: rest.length ? await sync.othersSee(all) : [], agents: agents ? await sync.agentsGet(all) : [] })
		const saw = new Map(says.others)
		asked.waits = isKnown && rest.some((path) => saw.get(path) === 'unknown')
		for (const path of rest) {
			const is = saw.get(path) ?? 'unknown'
			others!.set(path, is === false && (asked.waits || !isKnown) ? 'unknown' : is)
		}
		if (asked.waits) return 'device'
		// (Somebody saw it before, and nobody may by now: that is said after a look alone.)
		if (!isKnown && unseen().length) return 'look'
		for (const [path, get] of says.agents) agents!.set(path, get)
		return 'nothing'
	}

	/** Those of some paths that are the place they name, for the server to be asked about: that counts as a request. */
	private async itself(paths: readonly string[], files: ReadonlyMap<string, FileAnswer>, pace: Pace): Promise<AskedPath[]> {
		const asked: AskedPath[] = []
		for (const path of paths) {
			const is = files.get(path)!
			if (is.state === 'refused' && is.reason === 'bad-path') continue
			// (Through a link it lies somewhere else in the vault too, or outside it, where others may see it.)
			if (await this.ports.disk.isItself(path.replace(/\/$/, ''))) asked.push({ path, folder: is.state === 'folder' || path.endsWith('/') })
		}
		if (asked.length) pace.went(this.ports.now())
		return asked
	}

	/** Writes what a question's answer says by now, unless the one there says the same and is recent enough, or was the last. */
	private write(id: string, asked: Asked): Promise<void> {
		return (this.writes = this.writes.then(async () => {
			const { disk, now } = this.ports
			const { says, last } = asked
			const text = JSON.stringify([last, says])
			if (this.asked.get(id) !== asked || (text === asked.written && (last || now() - asked.writtenAt < RENEW_MS))) return
			const at = now()
			const file = `${ASK_FOLDER}/${id}.answer.json`
			try {
				// (Taken back meanwhile: nobody would take the answer away until the next question. Or it's the next one that is there, which this doesn't answer.)
				const ask = await disk.stat(`${ASK_FOLDER}/${id}.ask.json`)
				if (!ask || nameOf(ask) !== asked.from) return
				await disk.write(`${file}.part`, JSON.stringify({ version: 1, at, done: last, ...says } satisfies Answer) + '\n')
				await disk.rename(`${file}.part`, file)
			} catch (e) {
				// Written again at the next look. Windows refuses for as long as somebody reads the old one.
				this.failed(`writing ${id}`, e)
				return
			}
			Object.assign(asked, { written: text, writtenAt: at })
		}))
	}
}

/** What holds without a look at everything: the server's own word, and that it can't be told. */
const SURE_AT_ONCE: ReadonlySet<FileAnswer['state']> = new Set<FileAnswer['state']>(['synced', 'unknown', 'folder'])

/** Whether an answer needs no look: also of a path that can only be a folder, or that is none in the vault. */
const isSure = (path: string, is: FileAnswer): boolean => SURE_AT_ONCE.has(is.state) || path.endsWith('/') || (is.state === 'refused' && is.reason === 'bad-path')

/** By what a question's file is told from another of the same name. */
const nameOf = ({ id, mtime, size }: { id: string; mtime: number; size: number }): string => `${id} ${mtime} ${size}`

/** What is known of some paths alone. */
const only = <Is>(all: ReadonlyMap<string, Is>, paths: readonly string[]): Map<string, Is> => new Map(paths.flatMap((path) => (all.has(path) ? [[path, all.get(path)!] as const] : [])))

/** Whether a question is about folders alone, as docs/sync-status.md has them written. */
const isAboutFolders = ({ paths }: Asked): boolean => paths.every((path) => path.endsWith('/'))

/** The paths that a question still has to know more of. */
const openOf = ({ paths, files }: Asked): string[] => paths.filter((path) => !isLast(files.get(path)!))

/** Whether nothing will change an answer by itself. */
function isLast(answer: FileAnswer): boolean {
	return (
		answer.state !== 'waiting' &&
		(answer.state !== 'unknown' || answer.reason === 'sync-off' || answer.reason === 'old-server' || answer.reason === 'large-note')
	)
}

/**
 * An answer's files: with who else sees them only when that was asked, and `unknown` until it's known; with whether an AI access gets
 * them only when that was asked and is known.
 */
function shown({ files, others, agents }: Pick<Asked, 'files' | 'others' | 'agents'>): NonNullable<Answer['files']> {
	const say = (get: AgentsGet | undefined): AgentsSay => (get === undefined ? {} : get === true ? { agents: true } : { agents: false, agentsWhy: get })
	return Object.fromEntries([...files].map(([path, found]) => [path, { ...found, ...(others ? { others: others.get(path) ?? ('unknown' as const) } : {}), ...say(agents?.get(path)) }]))
}

/** What a question asks for, each path once; null when it isn't one, or asks for too many. */
function askIn(text: string): { paths: string[]; others: boolean; agents: boolean } | null {
	let ask: unknown
	try {
		ask = JSON.parse(text.replace(/^\uFEFF/, ''))
	} catch {
		// RECOVER: said to whoever asked, as `bad-ask`.
		return null
	}
	const { paths, others, agents } = (ask ?? {}) as { paths?: unknown; others?: unknown; agents?: unknown }
	if (!Array.isArray(paths) || paths.length > MAX_PATHS || !paths.every((p) => typeof p === 'string')) return null
	return { paths: [...new Set(paths as string[])], others: others === true, agents: agents === true }
}

/** Whether a path is one inside the vault, written as Obsidian writes them. */
function isInside(path: string): boolean {
	return path.length <= MAX_PATH && !/[\\\0]|^[A-Za-z]:/.test(path) && path.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

/** The computer's disk below the vault's folder `base`, by Node. */
export function askDisk(node: typeof import('node:fs').promises, base: string): AskDisk {
	const full = (path: string) => `${base}/${path}`
	const unlessGone =
		<T>(none: T) =>
		(e: NodeJS.ErrnoException): T => {
			if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return none
			throw e
		}
	const remove = (path: string) => node.unlink(full(path)).catch(unlessGone(undefined))
	let withTimes: Promise<number | null> | null = null
	/**
	 * The number of the vault's disk, when it keeps a time of its own; else null. Tried out with a file of our own, given an old time, as Windows doesn't say which
	 * kind of disk it is, and tells some time also of one that keeps none.
	 * → On a Mac it's always null: nothing here was tried on one.
	 */
	const diskWithTimes = () =>
		(withTimes ??= tryTimes().catch(() => {
			// RECOVER: files are read each time; tried again with the next one.
			withTimes = null
			return null
		}))
	const tryTimes = async () => {
		if (process.platform === 'linux' ? !KEEP_TIMES.has((await node.statfs(base)).type) : process.platform !== 'win32') return null
		// A drive in another computer: Windows tells what is written there only seconds later. (One with a letter of its own has its real path there.)
		if (process.platform === 'win32' && (await node.realpath(base)).startsWith('\\\\')) return null
		const file = `${ASK_FOLDER}/times.part`
		await remove(file)
		try {
			await node.writeFile(full(file), '', { flag: 'wx' })
			const old = new Date(Date.now() - 24 * 60 * 60_000)
			await node.utimes(full(file), old, old)
			const at = await node.lstat(full(file))
			// (Its old time too: another Obsidian on this folder may just have made one of its own there. Some disks tell time to two seconds.)
			return Math.abs(at.mtimeMs - old.getTime()) <= 2_000 && Math.abs(at.ctimeMs - Date.now()) < 60_000 ? at.dev : null
		} finally {
			await remove(file)
		}
	}
	const slashed = (path: string) => path.replace(/\\/g, '/').replace(/\/$/, '')
	return {
		list: async (folder) => {
			const parts = folder.split('/')
			for (let i = 1; i <= parts.length; i++) {
				const at = await node.lstat(full(parts.slice(0, i).join('/'))).catch(unlessGone(null))
				if (!at?.isDirectory()) return []
			}
			return node.readdir(full(folder)).catch(unlessGone<string[]>([]))
		},
		stat: async (path) => {
			const at = await node.lstat(full(path)).catch(unlessGone(null))
			return at?.isFile() ? { size: at.size, mtime: at.mtimeMs, id: String(at.ino) } : null
		},
		times: async (path) => {
			const disk = await diskWithTimes()
			const at = disk === null ? null : await node.lstat(full(path)).catch(unlessGone(null))
			return at?.isFile() && at.dev === disk ? { size: at.size, mtime: at.mtimeMs, id: String(at.ino), changed: at.ctimeMs } : null
		},
		isFolder: (path) =>
			node.stat(full(path)).then(
				(at) => at.isDirectory(),
				() => false
			),
		isItself: async (path) => {
			try {
				// Obsidian joins a letter and its accent, and so sync has no file by the other spelling.
				if (path !== path.normalize('NFC')) return false
				// Windows drops a dot or a space at a name's end, for most programs, and what follows a colon is no name of a file.
				if (process.platform === 'win32' && /:|[. ](\/|$)/.test(path)) return false
				const vault = slashed(await node.realpath(base))
				// What isn't there yet is where its nearest folder is.
				for (let at = path; at; at = at.slice(0, Math.max(0, at.lastIndexOf('/')))) {
					// (`lstat`: a link that leads nowhere yet is there all the same, and what is written to it lands where it leads.)
					if (await node.lstat(full(at)).catch(unlessGone(null))) return slashed(await node.realpath(full(at))) === `${vault}/${at}`
				}
				return true
			} catch {
				// RECOVER: what can't be looked up isn't sure.
				return false
			}
		},
		read: (path) => node.readFile(full(path), 'utf8'),
		write: async (path, text) => {
			await remove(path)
			// `wx`: refused when something is there again, a link too.
			await node.writeFile(full(path), text, { flag: 'wx' })
		},
		rename: (from, to) => node.rename(full(from), full(to)),
		remove
	}
}

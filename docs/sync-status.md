# Ask whether files have reached the server

For programmers. A program on the same computer, such as a backup, a build or a script, can ask Oxidian whether files of the vault are on the server, and have it look for new ones at once. Hidden folders that sync are included. Obsidian has to be open with the vault, on a computer: phones don't answer. The server has to be new enough to know the question, too.

You ask with a small file in `.oxidian/sync-status/` in the vault, and the answer comes beside it. Nothing in `.oxidian/` syncs. Oxidian writes nothing there until somebody asks.

## Ask

Ask only if the vault has `.oxidian/paired.json`: it's there while this computer syncs the vault. Only check that it exists.

1. Make the folder `.oxidian/sync-status/` if it isn't there.
2. Write the question under another name, then rename it to `<name>.ask.json`, so it's never read half written:

```json
{ "paths": ["Notes/Plan.md", ".scratch/run/out.json"] }
```

- `<name>` is 1 to 64 letters, digits, `_` or `-`. Take a new one for each question, or you may read the answer to the last one.
- Paths start at the vault's folder, with `/` between, spelled exactly as on the disk. Name files: a folder only tells you who would see or get a file in it (below). A question holds up to 1,000 paths and 1 MB.
- Ask once for many files, not once for each: many paths in one question cost hardly more than one. If you wait for one of them more than for the rest, ask about that one by itself as well: a small question doesn't wait until all files of a large one are read. (A large file that was only just read for another question is read again after a while.) If you ask often, an answer may take a few seconds longer; who asks all the time is answered later and later.

If any of the files isn't on the server yet, Oxidian looks through the whole vault at once and sends what's new, as it does every minute. If all of them have settled, a look for another question that's at most 20 seconds old will do, unless one of the files was written since. A file you change after asking needs a new question. So does one that isn't there after 10 minutes, such as a large film: questions are kept no longer.

## The answer

`<name>.answer.json`, replaced in one step whenever something changes:

```json
{
	"version": 1,
	"at": 1766480000000,
	"done": false,
	"checked": 2,
	"files": {
		"Notes/Plan.md": { "state": "synced", "hash": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08" },
		".scratch/run/out.json": { "state": "waiting" }
	}
}
```

- `at` is when it was written, in milliseconds since 1970.
- `done` says that nothing more will come. Until then the answer is written again at least every 5 seconds or so, with a new `at`.
- `checked` says how many of the paths have been looked at so far, in an answer that isn't `done`. Files have to be read for that, which takes a while when there are many or large ones, and what was found is told as it goes. While `checked` is less than the number of paths you asked about, `waiting` may also mean that a file's turn hasn't come. (An older Oxidian doesn't say it.) A small file that hasn't changed since it was read for a question often isn't read again for the next few minutes, but the server is asked about it each time.
- `looked: true` stands in an answer that isn't `done`, once Oxidian has looked through the vault for it and asked the server about each path, and only something else on this computer still waits (see `others` below). Don't wait any longer if what it says will do.
- `error: "bad-ask"` stands in place of `files` when the question can't be read or is too large.

| `state` | Meaning |
| --- | --- |
| `synced` | The server has exactly the content `hash` names: the SHA-256 of the file's bytes, in lower-case hex. It said so itself, for this question. |
| `waiting` | Not yet: it still has to be sent, something newer is still on its way here, or it hasn't been looked at (see `checked`). |
| `missing` | There's no such file, here or on the server. A file deleted here is `waiting` until the server knows. |
| `folder` | That's a folder. Only files are looked at. |
| `refused` | It won't get there as things are. `reason` says why. |
| `unknown` | It can't be told. `reason` says why. |

| `reason` of `refused` | Meaning |
| --- | --- |
| `too-large` | The server takes nothing this size. |
| `server-limit` | The server is over its requests for the day. It goes by itself when that starts anew. |
| `read-only` | The person may only read it. |
| `not-synced` | It never leaves this device: excluded in the settings, in a Git repository or `node_modules`, or a file each device has its own of. |
| `kept-off` | There's no file here because this device doesn't keep that folder. The server may have one. |
| `placeholder` | The file is on demand, and only a stand-in is here. The server has the file. |
| `not-exact` | A note that isn't plain UTF-8, such as one with a byte order mark. The server has its text, not these bytes. |
| `conflict-limit` | It keeps clashing, and waits for the person to allow more conflict copies. |
| `deletes-paused` | It was deleted with many others, and waits for the person to confirm. |
| `bad-path` | That's no path inside the vault. |
| `refused` | The server refused it for another reason. |

| `reason` of `unknown` | Meaning |
| --- | --- |
| `offline` | The server can't be reached. That goes for files that were sent long ago, too: somebody may have changed them. |
| `sync-off` | This computer doesn't sync the vault. |
| `unreadable` | Another program has the file. |
| `old-server` | The server is older than this question. |
| `large-note` | A note of more than 2 million characters: the server doesn't compare those. |

There may be more reasons later. Go by the `state` for one you don't know.

**Three things to hold to:**

1. **Compare the hash** with the content you mean. The file may have changed between your writing it and the answer. And each file is as it was when it was read for the answer, shortly before the server was asked about it: once it's `synced`, it isn't looked at again for this question.
2. **No answer after 90 seconds** means it can't be told: Obsidian is closed, or its Oxidian is older than this. (Right after Obsidian was opened, the first answer can take up to a minute on a busy computer.) So does an answer that isn't `done` and whose `at` is over 15 seconds old: Obsidian was closed meanwhile.
3. **Delete your question** when you're finished. Oxidian then removes the answer. Questions older than 10 minutes are removed with their answers.

Spell a path exactly as on the disk, capitals too. Windows and macOS open `plan.md` when the file is `Plan.md`, but the answer may stay `waiting`.

If another program copies the vault's folder to other computers, hidden files included, Oxidian on those may answer too.

## Does anybody else see it?

Before a program writes something personal into a folder, it can ask whether other people in the vault would see it. Add `others` to the question:

```json
{ "paths": ["Journal/", "Work/Report.md"], "others": true }
```

Each file in the answer then has `others` beside its `state`. It never says who, nor how many. `true` comes as soon as that file has settled itself, whatever the other files of the question still wait for. `false` comes only with the last answer, once all the files in the question have settled. If you ask about one folder alone and it's closed, that is a moment as a rule: a question about several waits for each of them. Until then it's `"unknown"` with `done: false`. Every answer but the last may still change, also a `true`: with the last one the server is asked about each path once more. For a folder, `true` comes only once `looked` or `done` stands there, too.

| `others` | Meaning |
| --- | --- |
| `true` | At least one other person sees it, or will by itself in a moment. |
| `false` | Nobody else does, or will: **the folder is closed**. |
| `"unknown"` | It isn't sure. Before writing something personal, take it for `true`. |

Ask about a path where nothing is yet, and it's about a new file there. Ask about a folder, with a `/` at its end, and it's about a new file right in it. A file that is there already may be somebody else's: before you write over one, ask about that file.

`false` is only said when all of this holds:

- The person marked the folder, or one above it, as Private. Or a sharing rule of theirs for everyone keeps all others out of whatever is in there, by the folder alone. A hidden folder at the top of the vault is their own anyway (further down, as in `Work/.scratch/`, it's shared like the rest). That holds for somebody who joins later, too. So with nobody else in the vault, a folder that isn't closed is `"unknown"`.
- The folder, and each one above it, is where the server has it, with all of its files that Oxidian knows. Oxidian looks at that on the disk as you ask, and in the server's list of changes. So it's `"unknown"` while any file in one of these folders is just being moved or deleted, here or on another device, or waits for the person because of that. It stays so for a folder from which another device moved a file to where this one syncs nothing, while that file is still here. It's `"unknown"`, too, while the only files known in the folder have just been written in. The answer waits for that to end. If you can't, go by the `"unknown"` as soon as it says `looked: true`. What waits to be sent doesn't matter, nor what else happens in other folders. Only while files are being renamed or moved one after the other, anywhere in the vault, an answer may take until that is over.
- The path is spelled exactly as on the disk, with no link on the way there, and accents are joined with their letter, as Obsidian writes them (`normalize('NFC')`).
- The folder syncs, and is kept on this device.

A file that is private only by its own `Private` property, or a picture only by the notes that show it, is `"unknown"`: the next change may open it. So is everything in Obsidian's settings folder, and what the server is too old for or can't be asked about. If you need a `false`, write into a folder that is closed as a whole.

A program that copies a file somewhere should ask about the file itself, and treat it as seen by others only when that says `true`. `"unknown"` includes a file that still waits for its person to share it.

What it can't know: if somebody made a link elsewhere in the vault that leads into the folder, Obsidian may list the files there, too, and they are shared as that place is. `false` is about the folder as it is now: the person may open it later. Their own AI accesses don't count as somebody else: ask for those as below.

## Does their AI get it?

A person can give AI agents access to folders of the vault (Settings → Oxidian → Sync → AI access). A program that wants an agent to work on a file can ask whether one of this person's accesses gets it. Add `agents` to the question:

```json
{ "paths": ["Work/Report.md", "Work/"], "agents": true }
```

Once it's known, a file in the answer has `agents` beside its `state`:

```json
{ "state": "synced", "hash": "9f86…0a08", "agents": false, "agentsWhy": "private" }
```

| `agents` | Meaning |
| --- | --- |
| `true` | At least one access gets it. |
| `false` | None does. `agentsWhy` says why. |
| left out | It isn't known: the answer isn't `done`, the server is older than this question, can't be asked or can't tell, or the path doesn't sync. Don't take it for either. |

| `agentsWhy` | Meaning |
| --- | --- |
| `no-folder` | No access has this folder, or there is no access. |
| `private` | It's marked Private, or others who see its folder are kept from it, and the access that has the folder isn't given Private files. The person can change that on its page. |
| `hidden` | It's never given: it's in a hidden folder that wasn't added to the access, or its name is known for logins (`.env`, `*.pem`…). |
| `new` | It was only just made and is held for a moment. Ask again later. |
| `not-there` | The person sees no such file on the server, or it isn't there yet. To ask about a new file, ask about its folder. |

There may be more reasons later. With several accesses it's the reason of the one closest to getting it. Ask about a folder, with a `/` at its end, and it's about a new file right in it. It's only about this person's own accesses: never which, nor anything of other people's.

This is the server's word at that moment. Whether an agent's computer has fetched the file already is another matter.

## Example

For Bun and Node. It answers with one entry per path. A file that changed since the question is `waiting`.

```js
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function sha256(file) {
	const hash = createHash('sha256')
	try {
		for await (const piece of createReadStream(file)) hash.update(piece)
	} catch {
		return null
	}
	return hash.digest('hex')
}

export async function has(vault, paths, waitMs = 120_000) {
	const unknown = (reason) => Object.fromEntries(paths.map((path) => [path, { state: 'unknown', reason }]))
	try {
		await access(join(vault, '.oxidian/paired.json'))
	} catch {
		return unknown('sync-off')
	}

	const file = join(vault, '.oxidian/sync-status', randomUUID())
	await mkdir(join(vault, '.oxidian/sync-status'), { recursive: true })
	await writeFile(`${file}.tmp`, JSON.stringify({ paths }))
	await rename(`${file}.tmp`, `${file}.ask.json`)

	try {
		const asked = Date.now()
		let answer = null
		while (Date.now() - asked < waitMs && !answer?.done) {
			await sleep(500)
			answer = await readFile(`${file}.answer.json`, 'utf8').then(JSON.parse, () => answer)
			if (!answer?.done && Date.now() - (answer?.at ?? asked) > (answer ? 15_000 : 90_000)) return unknown('closed')
		}
		if (!answer?.files) return unknown(answer?.error ?? 'closed')

		for (const [path, is] of Object.entries(answer.files))
			if (is.state === 'synced' && is.hash !== (await sha256(join(vault, path)))) answer.files[path] = { state: 'waiting' }
		return answer.files
	} finally {
		await rm(`${file}.ask.json`, { force: true })
	}
}
```

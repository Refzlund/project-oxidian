<!--
	Settings → Sync → what this device doesn't keep: every choice made on it, in a menu too, and a field for a folder's place. A hidden
	folder is in no menu, so this is the one way to choose for it. All words and counts are in `device-folders.ts`.

	→ KEY: the server's list of files is long in a large vault. It's asked for only when there is something to say of it, and counted once
	  (`sizesOf`): neither typing nor sync at work counts again. A choice does, and so does a file here that the count doesn't know.
	→ KEY: a button that acts is never put where the last press was, nor given the focus: a second press would change another folder. For the
	  same reason a finger's press counts only once the list has stood still (`moved`), and what is counted late has a line kept free for it.
	→ NOTE: the names are in any script and the sentences are English, so each goes its own way (`bdi`), also in a page that reads from right to left.
-->
<script module lang="ts">
	import type { SyncEngine } from '@oxidian/sync-client'

	/** How long a count of the vault is good enough. */
	const COUNTED_FOR_MS = 5 * 60_000
	const counted = new WeakMap<SyncEngine, { at: number; sizes: Promise<Sizes> }>()

	/** What is in each folder of the vault, counted anew when the last count is older than `age`. */
	function sizesFrom(engine: SyncEngine, age: number): Promise<Sizes> {
		const known = counted.get(engine)
		if (known && Date.now() - known.at < age) return known.sizes
		const sizes = engine.api.snapshot().then(({ files }) => sizesOf(files))
		counted.set(engine, { at: Date.now(), sizes })
		sizes.catch(() => counted.delete(engine))
		return sizes
	}
</script>

<script lang="ts">
	import { tick, untrack } from 'svelte'
	import { foldPath } from '@oxidian/paths'
	import { modeFor, type DeviceMode, type DeviceModeSetting } from '@oxidian/sync-client'
	import { ignoreHeldEnter } from '../../shared/held-enter'
	import SettingItem from '../../ui/SettingItem.svelte'
	import type { SyncController } from './index'
	import { BUTTONS, awaitedText, choiceFiles, choiceMeaning, choicesFor, chosenText, countIn, downloadedText, EXAMPLE, placeText, saysNothing, sizesOf, spelledAs, typedPlace, type FilesHere, type Known, type Sizes } from './device-folders'

	interface Props {
		sync: SyncController
	}

	let { sync }: Props = $props()

	/** How long sync's own news may gather before the list is read again. */
	const LOOK_EVERY_MS = 500
	/** How long the typing pauses before anything is said of it: a screen reader would otherwise begin anew with every letter. */
	const PAUSE_MS = 400
	/** How long the buttons rest after a choice, and after the list has moved: a press meant for one would land on another folder's. */
	const REST_MS = 600
	/** How old a count may be once something has changed. */
	const FRESH_MS = 10_000
	/** How long after a failed count the server is asked again. */
	const COUNT_AGAIN_MS = 15_000
	/** How often it's looked at whether files are still here that aren't to be kept. */
	const LEFT_EVERY_MS = 10_000
	/** How long something may take until it's said why the other buttons rest. */
	const LONG_MS = 3_000
	/** How often what is said of a place is looked at again, as long as sync hasn't gone through all files here. */
	const COUNTED_YET_MS = 2_000

	let isClosed = false
	/** The timers that are set, by what they are for: one of each. All end with the page. */
	const timers = new Map<string, number>()
	function later(what: string, ms: number, run: () => void) {
		if (isClosed) return
		window.clearTimeout(timers.get(what))
		timers.set(
			what,
			window.setTimeout(() => {
				timers.delete(what)
				run()
			}, ms)
		)
	}

	/** Why there is nothing to choose now, or '': until sync has loaded, it doesn't know its choices, nor what is here. */
	let awaited = $state('')
	const isLoading = $derived(awaited !== '')
	let connected = $state(false)
	/** This device's choices, and how many files of those on demand aren't downloaded. */
	let choices = $state.raw<DeviceModeSetting[]>([])
	let waiting = $state.raw<ReadonlyMap<string, number>>(new Map())
	function look() {
		const { engine } = sync
		awaited = !engine || sync.starting ? awaitedText(sync.stand, sync.starting) : ''
		connected = !!engine?.connected
		choices = engine?.deviceModes() ?? []
		const demanded = choices.filter(({ mode }) => mode === 'demand').map(({ path }) => path)
		waiting = countIn(demanded, demanded.length ? engine!.placeholders() : [])
	}

	/** How many files are still here of each folder that isn't to be kept, and whether that is all of them. */
	type Left = Pick<FilesHere, 'left' | 'isCounted'>
	const UNCOUNTED: Left = { left: 0, isCounted: false }
	let left = $state.raw<ReadonlyMap<string, Left>>(new Map())
	/** Counts them one folder at a time: each takes a look at every file on this device, and the page mustn't stand still for fifty. */
	function countLeft() {
		const paths = choices.filter(({ mode }) => mode === 'skip').map(({ path }) => path)
		const counts = new Map<string, Left>()
		const next = () => {
			const path = paths.pop()
			if (path === undefined) {
				left = counts
				// (Sync goes on beside the page: a file is closed, or sent.)
				if (counts.size) later('left', LEFT_EVERY_MS, countLeft)
				return
			}
			const here = sync.engine?.onDevice(path)
			counts.set(path, here ? { left: here.files, isCounted: here.isCounted } : UNCOUNTED)
			later('left', 0, next)
		}
		next()
	}

	let sizes = $state.raw<Sizes | null>(null)
	/** Asks how much is in each folder, unless that was counted within `age`. */
	function count(age = COUNTED_FOR_MS) {
		const { engine } = sync
		if (isClosed || !engine?.connected || isLoading || !isAsked || timers.has('count again')) return
		sizesFrom(engine, age).then(
			(now) => (sizes = now),
			(e: unknown) => {
				// RECOVER: until then the list says what each choice does, and not how much it is.
				console.debug('[Oxidian] Settings: could not ask how much is in each folder', e)
				later('count again', COUNT_AGAIN_MS, count)
			}
		)
	}

	look()
	$effect(() => {
		untrack(countLeft)
		const off = sync.onChange(() => {
			if (!timers.has('look'))
				later('look', LOOK_EVERY_MS, () => {
					const wasLoading = isLoading
					look()
					count()
					if (wasLoading && !isLoading) countLeft()
				})
		})
		return () => {
			off()
			isClosed = true
			for (const timer of timers.values()) window.clearTimeout(timer)
		}
	})

	let typed = $state('')
	/** What was typed as of the last pause. */
	let paused = $state('')
	$effect(() => {
		const text = typed
		later('pause', PAUSE_MS, () => (paused = text))
	})
	const isAsked = $derived(choices.length > 0 || typed.trim() !== '')
	$effect(() => {
		if (isAsked && connected && !isLoading) untrack(count)
	})

	/** What a typed text says: a place that can be chosen, or what there is to say of it instead. */
	function read(text: string): { place: string | null; instead: string } {
		const at = typedPlace(text, sync.sharing?.configDir ?? '.obsidian')
		if (!at) return { place: null, instead: '' }
		if ('problem' in at) return { place: null, instead: at.problem }
		const listed = choices.find(({ path }) => foldPath(path) === foldPath(at.place))
		return listed ? { place: null, instead: `${shown(listed.path)} is in the list below. Change it there.` } : { place: at.place, instead: '' }
	}
	/** A place as the vault spells it, as far as that is known. */
	const shown = (place: string): string => spelledAs(place, choices, sizes)

	/** @description What is known of a place, and its name here: without the vault's list an accent may be stored apart from its letter on this device. */
	function known(place: string): Known & { name: string } {
		const { engine } = sync
		const names = [shown(place), place.normalize('NFD')]
		const at = names.map((name) => ({ name, ...(engine?.filesIn(name) ?? { here: 0, waiting: 0, isCounted: false }) }))
		return { ...(at.find(({ here, waiting }) => here + waiting) ?? at[0]), sizes, connected }
	}

	const now = $derived(read(typed))
	/** What is said of the text once the typing pauses. */
	const heard = $derived.by(() => {
		const { place, instead } = read(paused)
		if (!place) return { problem: instead !== '', text: instead, unknown: null, isCounted: true }
		const at = known(place)
		return { problem: false, text: placeText(at.name, choices, at), unknown: at.here + at.waiting && sizes && !sizes.has(foldPath(place)) ? place : null, isCounted: at.isCounted }
	})
	// (Nothing says when it has: what it tells of is what changed.)
	$effect(() => {
		if (!heard.isCounted && !isLoading) later('counted yet', COUNTED_YET_MS, look)
	})
	/** A place with files here that the count doesn't know of: they came since. (Asked about once for each: some never get into the list.) */
	let missed = ''
	$effect(() => {
		const { unknown } = heard
		if (!unknown || unknown === missed) return
		missed = unknown
		untrack(() => count(FRESH_MS))
	})
	const offered = $derived<DeviceMode[]>(now.place ? choicesFor(shown(now.place), choices) : ['skip', 'demand'])
	/** On demand stays in its place where it can't be chosen, so that the buttons don't move as one types. */
	const buttons = $derived<DeviceMode[]>(offered.includes('keep') ? ['keep', ...(['skip', 'demand'] as const).filter((mode) => offered.includes(mode))] : ['skip', 'demand'])

	let isBusy = $state(false)
	/** What came of the last choice, until something is typed, and what stood in the field as it was made. */
	let said = $state.raw({ text: '', typed: '' })
	const say = (text: string) => (said = { text, typed: said.typed })
	/** The folder whose choice takes long, or '': all buttons rest meanwhile, also those of a folder that is typed then. */
	let long = $state('')
	/** All that is said at the field. What is typed while a choice is at work is told of beside what came of that. */
	const says = $derived([said.text, long && `Other folders can be changed once ${long} is done.`, awaited || (said.text && said.typed === typed ? '' : heard.text)].filter(Boolean).join(' '))
	let line = $state<HTMLElement>()
	/** Each folder's group of buttons, to put the focus on. */
	const groups = new Map<string, HTMLElement>()
	function rowGroup(node: HTMLElement, path: string) {
		groups.set(path, node)
		return { destroy: () => void (groups.get(path) === node && groups.delete(path)) }
	}

	/**
	 * Does something for a place in the list (null: for the one in the field), one thing at a time, and reads the list again. The button that
	 * was pressed can't keep the focus, so it goes to the folder's group, to the one that took its place, or to what is said. The page stays
	 * where it is, and somebody who has gone on to another part of it since isn't called back.
	 */
	async function run(place: string | null, action: () => Promise<unknown>) {
		if (isBusy || isLoading) return
		isBusy = true
		said = { text: '', typed }
		const hasGoneOn = watchPage()
		const at = choices.findIndex(({ path }) => path === place)
		// (Files may be on their way for minutes.)
		const name = shown(place ?? now.place ?? '')
		later('long', LONG_MS, () => (long = name))
		try {
			await action()
		} finally {
			window.clearTimeout(timers.get('long'))
			timers.delete('long')
			long = ''
			look()
			count(FRESH_MS)
			countLeft()
			await tick()
			const focused = document.activeElement
			if (!hasGoneOn() && (!focused || focused === document.body || !focused.isConnected || focused.matches(':disabled'))) {
				const next = place === null ? undefined : (groups.get(place) ?? groups.get(choices[Math.min(Math.max(at, 0), choices.length - 1)]?.path))
				;(next ?? line)?.focus({ preventScroll: true })
			}
			later('rest', REST_MS, () => (isBusy = false))
		}
	}

	/** Watches whether somebody touches or scrolls the page (a question stands beside it). Answers whether they have, and ends it. */
	function watchPage(): () => boolean {
		const page = section?.parentElement
		const signs = ['pointerdown', 'wheel', 'touchmove'] as const
		let has = false
		const note = () => (has = true)
		for (const sign of signs) page?.addEventListener(sign, note, { passive: true })
		return () => {
			for (const sign of signs) page?.removeEventListener(sign, note)
			return has
		}
	}

	/** The list has just moved. */
	let moved = false
	let section = $state<HTMLElement>()
	$effect(() => {
		const observer = new ResizeObserver(() => {
			moved = true
			later('moved', REST_MS, () => (moved = false))
		})
		observer.observe(section!)
		return () => observer.disconnect()
	})
	/**
	 * For a press on a button of the list: it does `act`, unless the press may be meant for what stood there a moment ago. (One by a key is meant
	 * for what has the focus: it counts no clicks. The buttons at the field don't move.)
	 */
	const inPlace = (act: () => void) => (press: MouseEvent) => {
		if (!moved || !press.detail) act()
	}

	/** Chooses for a place (null: nothing of its own any more) by the way that the menus go too: it asks before files leave. */
	async function choose(place: string, mode: DeviceMode | null): Promise<boolean> {
		const name = shown(place)
		const before = known(place)
		say(`${name}: working on it…`)
		const wentAhead = (await sync.sharing?.chooseDeviceMode(place, mode)) ?? false
		look()
		if (!wentAhead && isLoading) {
			// (Without its choices there's no telling which hold.)
			say(`${name}: sync was stopped or started again meanwhile, so see in the list what holds now.`)
			return false
		}
		// (A choice may hold though something failed on the way: what it takes is then done later. And one taken back stays in the list where
		// the folder around it was chosen otherwise since.)
		const holds = mode ? modeFor(place, choices) === mode : wentAhead
		const listed = mode ?? choices.find(({ path }) => path === place)?.mode
		say(!holds ? `${name}: nothing was changed.` : listed ? chosenText(name, listed, { ...before, connected }) : `${name} is off the list.`)
		return holds
	}

	/** "Download now" for a place on demand. */
	async function download(place: string): Promise<void> {
		say(`${shown(place)}: downloading…`)
		await sync.onDemand?.downloadAll(place)
		look()
		// (Nothing is known to wait then, and that isn't all of it.)
		if (isLoading) return void say(`${shown(place)}: sync was stopped or started again meanwhile, so some of it may not be downloaded yet.`)
		say(downloadedText(shown(place), waiting.get(place) ?? 0))
	}

	const add = (mode: DeviceMode) => {
		const { place } = now
		if (!place) return
		const text = typed
		void run(null, async () => {
			// (By then the field may hold the next one.)
			if ((await choose(known(place).name, mode)) && typed === text) typed = paused = ''
		})
	}

	const id = $props.id()
	let adding = $state<HTMLElement>()
</script>

{#snippet action(label: string, isOffered: boolean, act: (press: MouseEvent) => void)}
	<button disabled={isBusy || isLoading || !isOffered} onkeydown={ignoreHeldEnter} onclick={act}>{label}</button>
{/snippet}

<SettingItem
	name="Folders and files not kept on this device"
	heading
	description="This counts for this device only: nothing changes on the server or on your other devices. The list also has what you chose in a file's or folder's menu. A hidden folder (its name begins with a dot) is in no menu: choose it here."
/>
<div bind:this={section}>
	<div class="oxidian-device-folder" bind:this={adding}>
		<label class="setting-item-name" for={`${id}-place`}>Where the folder is in the vault</label>
		<div class="oxidian-device-folder-add">
			<input
				id={`${id}-place`}
				type="text"
				dir="auto"
				spellcheck="false"
				autocapitalize="off"
				autocomplete="off"
				placeholder={EXAMPLE}
				aria-describedby={`${id}-says`}
				aria-invalid={heard.problem && now.instead !== ''}
				bind:value={typed}
				oninput={() => say('')}
				onkeydown={(e) => {
					// (It chooses nothing by itself: there are two ways to go on, and one takes files away.)
					if (e.key !== 'Enter' || e.isComposing) return
					// (Else the same press goes on to the button that has the focus by then.)
					e.preventDefault()
					if (e.repeat) return
					paused = typed
					adding?.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
				}}
			/>
			{#each buttons as mode (mode)}
				{@render action(BUTTONS[mode], !!now.place && offered.includes(mode), () => add(mode))}
			{/each}
		</div>
		<p class={['oxidian-device-folder-says', { 'is-warning': !said.text && heard.problem }]} id={`${id}-says`} role="status" tabindex="-1" bind:this={line}><bdi dir="ltr">{says}</bdi></p>
	</div>
	{#each choices as choice, i (choice.path)}
		{@const { path } = choice}
		{@const missing = waiting.get(path) ?? 0}
		<div class="setting-item">
			<div class="setting-item-info">
				<div class="setting-item-name"><bdi>{shown(path)}</bdi></div>
				<div class="setting-item-description" id={`${id}-${i}-does`}><bdi dir="ltr">{choiceMeaning(choice, choices)}</bdi></div>
				<div class="setting-item-description" id={`${id}-${i}-files`}><bdi dir="ltr">{choiceFiles(choice, sizes, { waiting: missing, ...(left.get(path) ?? UNCOUNTED) }) || '\u00a0'}</bdi></div>
			</div>
			<div class="setting-item-control">
				<div class="oxidian-device-folder-row" role="group" aria-label={shown(path)} aria-describedby={`${id}-${i}-does ${id}-${i}-files`} tabindex="-1" use:rowGroup={path}>
					{#if missing}
						{@render action('Download now', true, inPlace(() => void run(path, () => download(path))))}
					{/if}
					{#if saysNothing(choice, choices)}
						{@render action('Take off the list', true, inPlace(() => void run(path, () => choose(path, null))))}
					{/if}
					{#each choicesFor(path, choices) as mode (mode)}
						{@render action(BUTTONS[mode], true, inPlace(() => void run(path, () => choose(path, mode))))}
					{/each}
				</div>
			</div>
		</div>
	{/each}
</div>

<style>
	.oxidian-device-folder {
		padding-bottom: var(--size-4-3);
	}
	.oxidian-device-folder-add {
		display: flex;
		flex-wrap: wrap;
		gap: var(--size-4-2);
		margin-block: var(--size-4-2);
	}
	/* The place gets a line of its own where the buttons leave it too little. */
	.oxidian-device-folder-add input {
		flex: 1 1 14em;
		min-width: 0;
	}
	.setting-item-name,
	.setting-item-description {
		overflow-wrap: anywhere;
	}
	.oxidian-device-folder-says {
		margin: 0;
		color: var(--text-muted);
		font-size: var(--font-ui-smaller);
		overflow-wrap: anywhere;
	}
	.oxidian-device-folder-says.is-warning {
		color: var(--text-warning);
	}
	.oxidian-device-folder-row {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: var(--size-4-2);
	}
	:global(body.is-mobile) .oxidian-device-folder-add button,
	:global(body.is-mobile) .oxidian-device-folder-row button {
		flex: 1 1 auto;
		min-height: 44px;
	}
	:global(body.is-mobile) .oxidian-device-folder-row {
		width: 100%;
	}
</style>

<script lang="ts">
	import { Notice } from 'obsidian'
	import { onMount } from 'svelte'
	import { LIMITS, olderVersion, SyncError, type PathSetting, type Person } from '@oxidian/protocol'
	import { SHARING_SERVER } from './sharing/modal'
	import Dropdown from '../../ui/Dropdown.svelte'
	import SettingItem from '../../ui/SettingItem.svelte'
	import TextInput from '../../ui/TextInput.svelte'
	import type { SyncController } from './index'
	import { checkRule, describeInvitePreview, describeWho, LEVELS, newDraft, previewRule, ruleTrouble, toDraft, toggleWho, toInput, type NoteText, type RuleDraft } from './rules'
	import { holdsWork } from '../../shared/held-work'

	interface Props {
		sync: SyncController
		me: string
	}

	let { sync, me }: Props = $props()

	let drafts = $state<RuleDraft[] | null>(null)
	let saved = $state('')
	let people = $state<Person[]>([])
	let notes = $state<NoteText[]>([])
	let busy = $state(false)
	/** Private marks set in the Sharing view: listed here so all of a person's sharing is in one place. */
	let marks = $state<PathSetting[]>([])

	const others = $derived(people.filter((p) => p.personId !== me && !p.removed))
	const errors = $derived((drafts ?? []).map(checkRule))
	const dirty = $derived(drafts !== null && JSON.stringify(drafts.map(toInput)) !== saved)
	$effect(() => holdsWork('sharing rules being changed', () => dirty))
	let newcomer = $state<string | null>(null)
	/**
	 * How long this person's new empty notes are held from others while they type (ms, one of
	 * `LIMITS.noteHoldChoices`), as a string for the dropdown; null for a server without the choice.
	 */
	let noteHold = $state<string | null>(null)
	const NOTE_HOLD_OPTIONS = LIMITS.noteHoldChoices.map((ms) => ({ value: String(ms), label: ms ? `${ms / 1000} seconds` : 'Off' }))

	/**
	 * Reads the person's choice, shown without waiting for the rules. Asked of the server rather than judged by its
	 * version: one without the choice answers `not-found`, and the setting stays hidden.
	 */
	async function loadNoteHold() {
		const engine = sync.engine
		if (!engine) return
		try {
			noteHold = String(await engine.api.noteHold())
		} catch (e) {
			if (e instanceof SyncError && e.code === 'not-found') return
			// REPORT: the setting stays hidden; the rest of the section works without it.
			console.error('Oxidian: reading how long new notes are held from others failed', e)
		}
	}
	onMount(() => void loadNoteHold())

	/** Saves the person's choice; the dropdown goes back to what it was if the server refuses. */
	async function setNoteHold(value: string) {
		const before = noteHold
		noteHold = value
		try {
			await sync.engine!.api.setNoteHold(Number(value))
		} catch (e) {
			noteHold = before
			new Notice(`Sync: ${e instanceof Error ? e.message : String(e)}`)
		}
	}
	async function loadPreview() {
		try {
			newcomer = describeInvitePreview(await sync.engine!.api.invitePreview())
		} catch {
			newcomer = null // only admins may ask
		}
	}

	async function load() {
		busy = true
		try {
			const api = sync.engine!.api
			// Servers before 0.1.23 have no marks.
			const version = sync.engine!.serverVersion
			const hasMarks = !version || !olderVersion(version, SHARING_SERVER)
			const [rules, list, texts, settings] = await Promise.all([api.rules(), api.people(), sync.noteTexts(), hasMarks ? api.pathSettings() : []])
			marks = settings
			people = list.people
			notes = texts
			drafts = rules.map(toDraft)
			saved = JSON.stringify(drafts.map(toInput))
			await loadPreview()
		} catch (e) {
			new Notice(`Sync: ${e instanceof Error ? e.message : String(e)}`)
		} finally {
			busy = false
		}
	}

	async function save() {
		if (!drafts) return
		busy = true
		try {
			await sync.engine!.api.setRules(drafts.map(toInput))
			saved = JSON.stringify(drafts.map(toInput))
			for (const draft of drafts) draft.unread = undefined
			new Notice('Sharing rules saved. Hiding applies at once; sharing more waits 30 quiet seconds.')
			await loadPreview()
		} catch (e) {
			new Notice(`Sync: ${e instanceof Error ? e.message : String(e)}`)
		} finally {
			busy = false
		}
	}

	function move(i: number, by: number) {
		if (!drafts) return
		const j = i + by
		if (j < 0 || j >= drafts.length) return
		;[drafts[i], drafts[j]] = [drafts[j], drafts[i]]
	}

	function previewText(d: RuleDraft, error: string | null): string {
		const trouble = ruleTrouble(d, error, people)
		if (trouble) return trouble
		const p = previewRule(d, notes)
		if ('error' in p) return p.error
		const level = LEVELS.find((l) => l.value === d.level)!.label.toLowerCase()
		const eg = p.sample.length ? `, e.g. ${p.sample.join(', ')}` : ''
		return `${level} for ${describeWho(d.who, people)} · matches ${p.count} note${p.count === 1 ? '' : 's'}${eg}`
	}
</script>

<SettingItem
	name="Sharing rules"
	heading
	description="Which of your files others see. The strictest matching rule wins; a file no rule matches can be edited by everyone, and Private: true hides a note from everyone else and their AIs."
>
	<button onclick={() => sync.sharing?.open(null)}>Open the Sharing view</button>
	<button disabled={busy} onclick={load}>{drafts ? 'Reload' : 'Show'}</button>
</SettingItem>

{#if noteHold !== null}
	<SettingItem
		name="Hold my new notes from others while I type their name"
		description="A note you make empty is kept from others this long after you last type in it or rename it (a title you type counts once you press Enter or leave the title), or until you close its tab, so there's time to add Private: true. Switching it to Reading view, or opening another note in the same tab, doesn't end the wait. Notes made with text, and attachments, are shared after about a second."
	>
		<Dropdown label="Hold my new notes" value={noteHold} options={NOTE_HOLD_OPTIONS} onchange={setNoteHold} />
	</SettingItem>
{/if}

{#if drafts}
	{#each drafts as draft, i (i)}
		<SettingItem name={`Rule ${i + 1}`} description={previewText(draft, errors[i])}>
			<TextInput label={`Rule ${i + 1} filter`} value={draft.filter} placeholder={'file.inFolder("Private")'} onchange={(v) => (draft.filter = v)} />
			<Dropdown label={`Rule ${i + 1} level`} value={draft.level} options={LEVELS} onchange={(v) => (draft.level = v)} />
			<button aria-label="Move up" disabled={i === 0} onclick={() => move(i, -1)}>↑</button>
			<button aria-label="Move down" disabled={i === drafts.length - 1} onclick={() => move(i, 1)}>↓</button>
			<button class="mod-warning" aria-label="Delete rule" onclick={() => drafts!.splice(i, 1)}>✕</button>
		</SettingItem>
		<div class="oxidian-rule-who" role="group" aria-label={`Rule ${i + 1} applies to`}>
			<label><input type="checkbox" checked={draft.who === 'everyone'} onchange={() => (draft.who = toggleWho(draft.who, 'everyone'))} /> Everyone</label>
			{#each others as person (person.personId)}
				<label>
					<input
						type="checkbox"
						checked={draft.who === 'everyone' || draft.who.includes(person.personId)}
						disabled={draft.who === 'everyone'}
						onchange={() => (draft.who = toggleWho(draft.who, person.personId))}
					/>
					{person.name}
				</label>
			{/each}
		</div>
	{/each}

	{#each marks as mark (mark.kind + mark.target)}
		<SettingItem
			name={mark.kind === 'folder' ? `Private folder: ${mark.target}` : `Private file: ${sync.engine?.pathOfFile(mark.target) ?? 'a file not on this device'}`}
			description="Set in Sharing and Sync settings: hidden from everyone else, combined with these rules (the strictest wins)."
		>
			<button onclick={() => sync.sharing?.open(mark.kind === 'folder' ? mark.target : (sync.engine?.pathOfFile(mark.target) ?? null))}>Show</button>
		</SettingItem>
	{/each}

	<SettingItem name="" description={newcomer ? (dirty ? `${newcomer} (As saved; save to update.)` : newcomer) : ''}>
		<button onclick={() => drafts!.push(newDraft())}>Add rule</button>
		<button class="mod-cta" disabled={busy || !dirty || errors.some(Boolean)} onclick={save}>Save rules</button>
	</SettingItem>
{/if}

<style>
	.oxidian-rule-who {
		display: flex;
		flex-wrap: wrap;
		gap: var(--size-4-3);
		padding: 0 0 var(--size-4-3) var(--size-4-4);
		font-size: var(--font-ui-small);
	}
</style>

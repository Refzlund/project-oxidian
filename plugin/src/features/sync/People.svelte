<!--
	Settings' People list: one row per person (yours first), with their devices, their unused join links, and
	what this device's person may do there — a join link for a new device (an admin for anyone, anyone for
	themselves), shut a device out, remove a person (admins). Invite a person sits above the list.
	The list itself is built by `peopleList` (people-rows.ts); this file only fetches and wires it.
-->
<script lang="ts">
	import { Notice } from 'obsidian'
	import { onMount } from 'svelte'
	import SettingItem from '../../ui/SettingItem.svelte'
	import { isOldServer } from './agents/wording'
	import type { SyncController } from './index'
	import { linkLifetime } from './invite'
	import JoinLink from './JoinLink.svelte'
	import { AgentApi } from '@oxidian/sync-client'
	import type { DeviceRow, LinkRow, PeopleList, PersonRow } from './people-rows'
	import { describeInvitePreview } from './rules'

	interface Props {
		sync: SyncController
	}
	let { sync }: Props = $props()

	let list = $state<PeopleList | null>(null)
	let busy = $state(false)
	/** The link on show: under Invite a person ('new'), or on a person's row (their id). */
	let shown = $state<{ at: string; link: string } | null>(null)

	/** Runs an action, showing its error as a notice rather than losing it. */
	async function run(action: () => Promise<void>) {
		busy = true
		try {
			await action()
		} catch (e) {
			// REPORT: shown to the person; the action changed nothing.
			new Notice(`Sync: ${e instanceof Error ? e.message : String(e)}`)
		} finally {
			busy = false
		}
	}

	const load = () => run(async () => void (list = await sync.people()))
	onMount(() => void load())

	/** Makes a join link, copies it, and shows it with its QR code where it belongs. */
	async function makeLink(kind: 'person' | 'device', person?: PersonRow) {
		await run(async () => {
			if (kind === 'person') {
				// Before the link exists, what the newcomer would get.
				const preview = describeInvitePreview(await sync.engine!.api.invitePreview())
				if (!confirm(`${preview}\n\nCreate the join link?`)) return
			}
			const link = await sync.invite(kind, person?.personId)
			shown = { at: person?.personId ?? 'new', link }
			// RECOVER: the clipboard can refuse (the window lost focus to the confirm); the link is on screen with Copy.
			const copied = await navigator.clipboard.writeText(link).then(
				() => true,
				() => false
			)
			const forWhom = !person ? 'the new person' : person.me ? 'your new device' : `${person.name}'s new device`
			new Notice(`Join link ${copied ? 'copied' : 'made'}. Open it on ${forWhom}, or scan its QR code there. It works once, for ${linkLifetime(kind)}.`)
			list = await sync.people()
		})
	}

	async function cancel(link: LinkRow) {
		if (!confirm('Cancel this join link? It stops working at once.')) return
		await run(async () => {
			await sync.cancelInvite(link.id)
			if (link.code && shown?.link === sync.openLink(link.code)) shown = null
			list = await sync.people()
		})
	}

	async function revoke(d: DeviceRow) {
		if (!confirm(`Shut out "${d.name}"? It stops syncing at once and can't sign in again. Files already on it stay there.`)) return
		await run(async () => {
			const { api } = sync.engine!
			await api.revokeDevice(d.deviceId)
			await endAgentsOf(d, new AgentApi(api))
			list = await sync.people()
		})
	}

	/** Offers to end the AI agents added on a device that was shut out: whoever has it may have their keys. */
	async function endAgentsOf(d: DeviceRow, agents: AgentApi) {
		const all = await agents.list().catch((e: unknown) => {
			// RECOVER: a server from before agents has none.
			if (isOldServer(e)) return []
			throw e
		})
		const made = all.filter((a) => a.madeOn === d.deviceId && a.ended === null && a.expires > Date.now())
		if (!made.length) return
		const names = made.map((a) => `"${a.name}"`).join(', ')
		const [who, keys, them] = made.length === 1 ? ['An AI agent was', 'its key, which still works', 'it'] : [`${made.length} AI agents were`, 'their keys, which still work', 'them']
		if (!confirm(`${who} added on "${d.name}": ${names}. Whoever has that device may have ${keys}.\n\nEnd ${them} too?`)) return
		for (const a of made) await agents.end(a.agentId)
		new Notice(`Ended ${names}.`)
	}

	async function remove(person: PersonRow) {
		if (!confirm(`Remove ${person.name}? Their devices stop syncing at once, and their shared files become yours.`)) return
		await run(async () => {
			await sync.engine!.api.removePerson(person.personId)
			list = await sync.people()
		})
	}

	const personText = (p: PersonRow) =>
		p.me
			? `${p.admin ? 'Admin. ' : ''}Your devices are below. For a new computer or phone of yours, make a join link and open it there (or scan its QR code): it joins as you, with everything you can see and do. Lost a device, or joined back with your recovery link? Shut the old one out here.`
			: p.admin
				? 'Admin'
				: ''
	const kindText = { 'this device': 'This device', 'phone app': 'Phone app', device: 'Device' } as const
	const deviceText = (d: DeviceRow) => (d.lastSeen ? `${kindText[d.kind]} · last seen ${d.lastSeen}` : kindText[d.kind])
	const linkName = (l: LinkRow) => (l.kind === 'widget' ? 'Unused phone app pairing' : 'Unused join link')
</script>

{#snippet linkRows(links: LinkRow[], at: string)}
	{#each links as l (l.id)}
		<SettingItem name={linkName(l)} description={l.expires}>
			<!-- Only its maker gets the code back: an admin can cancel someone else's link but not show it. -->
			{#if l.code && l.kind !== 'widget'}
				{@const code = l.code}
				<button disabled={busy} onclick={() => (shown = { at, link: sync.openLink(code) })}>Show</button>
			{/if}
			<button class="mod-warning" disabled={busy} onclick={() => cancel(l)}>Cancel</button>
		</SettingItem>
	{/each}
{/snippet}

<SettingItem name="People" heading description="Who shares this vault, and their devices. A join link works once; opening it never uses it up, only joining does.">
	<button disabled={busy} onclick={load}>Refresh</button>
</SettingItem>
<SettingItem name="Invite a person" description={`A join link for someone new (admins only). It works once, for ${linkLifetime('person')}.`}>
	<button disabled={busy || list?.admin === false} onclick={() => makeLink('person')}>Join link</button>
</SettingItem>
<div class="oxidian-person-sub">
	{@render linkRows(list?.newPersonLinks ?? [], 'new')}
</div>
{#if shown?.at === 'new'}
	<JoinLink link={shown.link} onclose={() => (shown = null)} />
{/if}
{#each list?.rows ?? [] as person (person.personId)}
	<SettingItem name={person.me ? `${person.name} (you)` : person.name} description={personText(person)}>
		{#if person.canLink}
			<button disabled={busy} onclick={() => makeLink('device', person)}>Join link</button>
		{/if}
		{#if person.canRemove}
			<button class="mod-warning" disabled={busy} onclick={() => remove(person)}>Remove</button>
		{/if}
	</SettingItem>
	{#if person.detailed}
		<div class="oxidian-person-sub">
			{#each person.devices as d (d.deviceId)}
				<SettingItem name={d.name} description={deviceText(d)}>
					{#if d.canRevoke}
						<button class="mod-warning" disabled={busy} onclick={() => revoke(d)}>Shut out</button>
					{/if}
				</SettingItem>
			{/each}
			{@render linkRows(person.links, person.personId)}
		</div>
	{/if}
	{#if shown?.at === person.personId}
		<JoinLink link={shown.link} onclose={() => (shown = null)} />
	{/if}
{/each}

<style>
	.oxidian-person-sub {
		padding-left: var(--size-4-6);
	}
</style>

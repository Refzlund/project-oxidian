<!--
	@component
	The start screen's card about Oxidian in the vault on this phone (oxidian-care.ts words it): it was repaired, or it is
	missing, with Repair. Its X closes it: until something new happens to Oxidian there.
-->
<script lang="ts">
	import Button from '../components/Button.svelte'
	import IconButton from '../components/IconButton.svelte'
	import { call, failureText } from '../native'
	import { notices } from '../notices.svelte'
	import { app } from '../state.svelte'
	import { careCard, repairNotice, type CareCard } from './oxidian-care'

	const card = $derived(careCard(app.status?.oxidian))
	let repairing = $state(false)

	/** "Repair": the native side asks for the folder when it must, then puts Oxidian back. */
	async function repair() {
		repairing = true
		try {
			const { state, status } = await call('repairOxidian', {})
			app.status = status
			const notice = repairNotice(state)
			if (notice) notices.show(notice)
		} catch (error) {
			// REPORT: the native side's words (another folder, no connection, no room); the card stays.
			console.error('[oxidian-companion] repairing Oxidian in the vault failed', error)
			notices.show(failureText(error), { tone: 'error' })
		} finally {
			repairing = false
		}
	}

	/** @description Closes the card. */
	async function close(what: CareCard['kind']) {
		try {
			app.status = await call('dismissOxidian', { what })
		} catch (error) {
			// REPORT: the card stays, and says why.
			console.error('[oxidian-companion] closing the card about Oxidian failed', error)
			notices.show(failureText(error), { tone: 'error' })
		}
	}
</script>

{#if card}
	<div class="card" role="status">
		<div class="head">
			<p class="title">{card.title}</p>
			<IconButton icon="close" label={card.repair ? 'Not now' : 'Close'} onclick={() => void close(card.kind)} />
		</div>
		<p>{card.text}</p>
		{#if card.repair}<Button icon="refresh" wide onclick={() => void repair()} disabled={repairing}>{repairing ? 'Repairing…' : 'Repair'}</Button>{/if}
	</div>
{/if}

<style>
	.card {
		margin: 0 12px 6px;
		padding: 14px 16px;
		display: flex;
		flex-direction: column;
		gap: 10px;
		background: var(--primary-container);
		color: var(--on-primary-container);
		border-radius: var(--radius-m);
	}
	/* The title, with the X at its end; the X's 48 px target reaches into the card's padding (as VaultBar's). */
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin: -12px -12px -6px 0;
	}
	p {
		margin: 0;
	}
	.title {
		font-weight: 600;
	}
</style>

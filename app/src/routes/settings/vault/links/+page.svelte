<!--
	Settings · Vault and sync · Links: set up a computer of yours, invite someone (admins), pair another phone. Each link
	is made right after "Confirm it's you", then shown as text with Copy and Share, and as a QR code.
-->
<script lang="ts">
	import Button from '#lib/components/Button.svelte'
	import QrCode from '#lib/components/QrCode.svelte'
	import { LINK_ACTIONS } from '#lib/settings/links-text.ts'
	import { LinksScreen } from '#lib/settings/links.svelte.ts'
	import SettingRow from '#lib/settings/ui/SettingRow.svelte'
	import SettingsGroup from '#lib/settings/ui/SettingsGroup.svelte'
	import SettingsPage from '#lib/settings/ui/SettingsPage.svelte'

	const links = new LinksScreen()
</script>

<SettingsPage title="Links">
	<SettingsGroup footer="A link works once; opening it never uses it up, only joining does. You confirm it’s you before each one.">
		{#each LINK_ACTIONS as action (action.kind)}
			<SettingRow label={action.title} detail={action.detail} onclick={links.busy ? undefined : () => void links.make(action.kind)} />
		{/each}
	</SettingsGroup>

	{#if links.noLock}
		<section class="card">
			<p class="warn" role="alert">This phone has no screen lock. Set one first: making a link needs it, so only you can.</p>
			<Button icon="settings" wide onclick={() => void links.setLock()} disabled={links.busy}>Set a screen lock</Button>
		</section>
	{/if}

	{#if links.shown}
		{@const shown = links.shown}
		{@const action = LINK_ACTIONS.find((a) => a.kind === shown.kind)}
		<section class="card">
			<h2>{action?.title}</h2>
			<p>{action?.explain}</p>
			<QrCode text={shown.qr} label="QR code: {action?.title}" />
			<p class="link">{shown.url}</p>
			<div class="actions">
				<Button variant="tonal" onclick={() => void links.copy()} disabled={links.busy}>Copy</Button>
				<Button icon="link" onclick={() => void links.share()} disabled={links.busy}>Share</Button>
			</div>
		</section>
	{/if}

	{#if links.error}<p class="error card" role="alert">{links.error}</p>{/if}
</SettingsPage>

<style>
	.card {
		margin: 0 16px 16px;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	h2,
	p {
		margin: 0;
	}
	h2 {
		font-size: 18px;
	}
	.link {
		font-family: var(--font-mono, monospace);
		font-size: 13px;
		overflow-wrap: anywhere;
		color: var(--muted);
		user-select: all;
	}
	.actions {
		display: flex;
		gap: 8px;
		justify-content: flex-end;
	}
	.warn,
	.error {
		padding: 12px 14px;
		border-radius: var(--radius-s);
		background: var(--danger-container);
		color: var(--danger);
	}
</style>

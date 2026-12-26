<!--
	Install your vault (vault/install/InstallFlow.kt): where it goes (with "Change"), what it installs and how big it is,
	Install (Wi-Fi, or mobile data on a metered network) after "Confirm it's you", then a checklist that ticks off as the
	native job works, also while the app is closed. Done: "Open Obsidian", the first time after a short guide to
	Obsidian's own one-time taps.
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import Button from '#lib/components/Button.svelte'
	import Field from '#lib/components/Field.svelte'
	import Row from '#lib/components/Row.svelte'
	import TopBar from '#lib/components/TopBar.svelte'
	import InstallChecklist from '#lib/vault/install/InstallChecklist.svelte'
	import { confirmButtons, confirmSentence, guideSteps, keepSummary, leftNotes, phaseTitle, typedPath, waitingLine } from '#lib/vault/install/install-text.ts'
	import { install } from '#lib/vault/install/install.svelte.ts'
	import { app } from '#lib/state.svelte.ts'

	$effect(() => install.follow())

	const s = $derived(install.state)
	const started = $derived(s !== null && (s.phase === 'waiting' || s.phase === 'running' || s.phase === 'done' || s.phase === 'failed'))
	/** Another folder for the vault; back to the start screen when the vault turned out to be in it already. */
	async function pick() {
		await install.pickFolder()
		if (install.state?.found) await goto('/')
	}

	/** The guide shows when "Open Obsidian" is tapped the first time. */
	let guide = $state(false)

	/** "Open Obsidian": the guide first, the first time; Obsidian itself after. */
	async function openObsidian() {
		if (s && !s.guideSeen && !guide) return void (guide = true)
		if (await install.openObsidian()) {
			guide = false
			await app.reload(false)
		}
	}

	/** The vault folder's name as typed; it follows the native name whenever that changes (a new pick, a rename). */
	let name = $state('')
	const named = $derived(s?.vaultName ?? '')
	$effect(() => {
		name = named
	})

	/** Install: the typed name first (if it changed), then "Confirm it's you" and the start. */
	async function start(mobileData: boolean) {
		// Always through `rename`: it waits for a rename still running, and an unchanged name returns at once.
		if (s && !s.inPlace && !(await install.rename(name))) return
		await install.install(mobileData)
	}

	/** "Choose what to keep": its screen, once the vault's file list could be read. */
	async function chooseKeep() {
		if (await install.openChoices()) await goto('/vault/install/keep')
	}

	/** "Try again" after a failure: checked again, on the network chosen before. */
	function retry() {
		if (s) void install.install(s.network === 'mobile')
	}
</script>

<TopBar title={s ? phaseTitle(s) : 'Install your vault'} onback={() => (history.length > 1 ? history.back() : void goto('/'))} />

<main class="install">
	{#if !s}
		<p class="small">Loading…</p>
	{:else if s.phase === 'idle'}
		<section>
			<h2>Vault not on your phone</h2>
			<p>The app puts your vault in a folder on this phone, with Oxidian and your files in it, ready for Obsidian. <strong>Documents</strong> is a good place.</p>
			<Button icon="folder" wide onclick={() => void pick()} disabled={install.busy}>Install your vault</Button>
		</section>
	{:else if !started}
		<section>
			<h2>Your vault goes in</h2>
			<Row icon="folder" label={s.inPlace ? (s.location ?? s.vaultName) : s.parent ? typedPath(s.parent, name) : (s.location ?? s.vaultName)} trailing={change} />
			{#if s.inPlace}
				<p class="small">Your vault is the folder you chose, “{s.vaultName}”. To use another name, make a new empty folder in the folder picker. If you rename this folder outside the app, choose it again here.</p>
				{#if s.nameWarning}<p class="small" role="note">{s.nameWarning}</p>{/if}
			{:else}
				<Field label="Folder name" bind:value={name} error={install.nameError} onchange={() => void install.rename(name)} autocomplete="off" disabled={install.busy} />
			{/if}
			{#if !s.olderServer}
				<Row icon="list" label="What to keep on this phone" detail={keepSummary(s.keep)} onclick={() => void chooseKeep()} />
			{/if}
			<p>{confirmSentence(s.size, s.olderServer)}</p>
			{#if install.block === 'no-lock'}
				<p class="warn" role="alert">This phone has no screen lock. Set one first: installing your vault needs it, so only you can.</p>
				<Button icon="settings" wide onclick={() => void install.setLock()} disabled={install.busy}>Set a screen lock</Button>
			{:else}
				{#each confirmButtons(s) as button (button.label)}
					<Button variant={button.main ? 'filled' : 'outline'} wide onclick={() => void start(button.mobileData)} disabled={install.busy}>{button.label}</Button>
				{/each}
			{/if}
		</section>
	{:else}
		<section>
			{#if s.location}<Row icon="folder" label={s.location} />{/if}
			<InstallChecklist state={s} busy={install.busy} ongetobsidian={() => void install.getObsidian()} />
			{#if waitingLine(s)}<p class="small">{waitingLine(s)}</p>{/if}
			{#if s.phase === 'running'}<p class="small">You can leave the app: the install goes on, and the notification shows how far it is.</p>{/if}
			{#if s.phase === 'waiting' || s.phase === 'running'}
				<Button variant="text" onclick={() => void install.cancel()} disabled={install.busy}>Cancel install</Button>
			{/if}
		</section>
		{#if s.phase === 'failed'}
			<section>
				<p class="error" role="alert">{s.error}</p>
				{#if install.block === 'no-lock'}
					<Button icon="settings" wide onclick={() => void install.setLock()} disabled={install.busy}>Set a screen lock</Button>
				{:else}
					<Button icon="refresh" wide onclick={retry} disabled={install.busy}>Try again</Button>
				{/if}
				<Button variant="text" onclick={() => void pick()} disabled={install.busy}>Choose another folder</Button>
			</section>
		{:else if s.phase === 'done'}
			<section>
				{#each leftNotes(s) as note (note)}<p class="small">{note}</p>{/each}
				{#if guide}
					<h3>In Obsidian, the first time</h3>
					<ol>
						{#each guideSteps(s.location ?? s.vaultName) as step (step)}<li>{step}</li>{/each}
					</ol>
				{/if}
				{#if s.obsidian}
					<Button icon="open" wide onclick={() => void openObsidian()} disabled={install.busy}>Open Obsidian</Button>
				{/if}
			</section>
		{/if}
	{/if}
	{#if install.error}<p class="error" role="alert">{install.error}</p>{/if}
</main>

{#snippet change()}
	<Button variant="text" onclick={() => void pick()} disabled={install.busy}>Change</Button>
{/snippet}

<style>
	.install {
		max-width: 560px;
		margin: 0 auto;
		padding: 8px 20px calc(var(--safe-bottom) + 24px);
		display: flex;
		flex-direction: column;
		gap: 24px;
	}
	section {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	h2,
	h3,
	p,
	ol {
		margin: 0;
	}
	h2 {
		font-size: 20px;
	}
	h3 {
		font-size: 16px;
	}
	ol {
		padding-left: 22px;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.small {
		font-size: 14px;
		color: var(--muted);
	}
	.warn,
	.error {
		padding: 12px 14px;
		border-radius: var(--radius-s);
		background: var(--danger-container);
		color: var(--danger);
	}
</style>

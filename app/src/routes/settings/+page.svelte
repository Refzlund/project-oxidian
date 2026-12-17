<!--
	Settings' main menu: the bull alone at the top, shrinking into the top bar as the page scrolls, with search
	at the top right; the paired vault; the most important problem Android is causing, if any, with its one
	fix; then the five sub-pages, each with a line on where it stands.
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import AppLogo from '#lib/components/AppLogo.svelte'
	import Icon from '#lib/components/Icon.svelte'
	import IconButton from '#lib/components/IconButton.svelte'
	import type { IconName } from '#lib/components/icons.ts'
	import { call } from '#lib/native/index.ts'
	import type { WidgetKind } from '#lib/native/contract.ts'
	import { askPermission } from '#lib/settings/actions.ts'
	import { COLLAPSE, HERO, heroAt } from '#lib/settings/hero.ts'
	import { aboutSummary, calendarSummary, remindersSummary, suggestionToShow, syncedText, vaultSummary, widgetsSummary } from '#lib/settings/home.ts'
	import { updates } from '#lib/settings/updates.svelte.ts'
	import SettingRow from '#lib/settings/ui/SettingRow.svelte'
	import SettingsGroup from '#lib/settings/ui/SettingsGroup.svelte'
	import { app } from '#lib/state.svelte.ts'

	const status = $derived(app.status)

	/* ─────────────── The shrinking header ─────────────── */

	let scrollY = $state(0)
	let width = $state(384)
	/** The title's width at its current size, measured. */
	let titleWidth = $state(0)
	const layout = $derived.by(() => {
		// Text width grows with its size, so the measured width gives the width at the bar's 20 px.
		const size = heroAt(scrollY, width, 0).title.size
		return heroAt(scrollY, width, (titleWidth * 20) / size)
	})

	/* ─────────────── "Not now" ─────────────── */

	/** Where "Not now" keeps when each problem was put off (this phone's webview only). */
	const NOT_NOW_KEY = 'oxidian-settings-not-now'

	/** @description When each problem was last put off; a broken entry counts as never. */
	function readNotNow(): Record<string, number> {
		try {
			return JSON.parse(localStorage.getItem(NOT_NOW_KEY) ?? '{}') as Record<string, number>
		} catch (error) {
			// RECOVER: a broken entry only shows a put-off problem again.
			console.warn('[oxidian-companion] the "Not now" list was unreadable; showing every problem.', error)
			return {}
		}
	}

	let notNow = $state(readNotNow())
	const suggestion = $derived(status ? suggestionToShow(status, notNow, app.now) : null)

	/** @description Puts a problem off for a while (NOT_NOW_MS). */
	function putOff(key: string) {
		notNow = { ...notNow, [key]: Date.now() }
		localStorage.setItem(NOT_NOW_KEY, JSON.stringify(notNow))
	}

	/* ─────────────── The entries' lines ─────────────── */

	/** The widgets on the home screen, for the Widgets entry's line. */
	let placed = $state<WidgetKind[] | null>(null)

	/** @description Reads which widgets are on the home screen, for the Widgets line. */
	function loadPlaced() {
		call('placedWidgets', {}).then(
			(answer) => (placed = answer.widgets.map((w) => w.kind)),
			// REPORT: the Widgets line only goes without the list; the widgets themselves are unaffected.
			(error) => console.error('[oxidian-companion] placedWidgets failed', error)
		)
	}

	// On opening, and on coming back (a widget may have been placed or removed meanwhile).
	$effect(() => {
		loadPlaced()
		const shown = () => document.visibilityState === 'visible' && loadPlaced()
		document.addEventListener('visibilitychange', shown)
		return () => document.removeEventListener('visibilitychange', shown)
	})

	const synced = $derived(syncedText(status?.lastSync ?? null, app.today, app.clock))

	/** The sub-pages in the main menu's two cards. */
	const entries = $derived.by((): { to: string; icon: IconName; title: string; line: string }[][] => {
		if (!status) return []
		return [
			[
				{ to: 'reminders', icon: 'bell', title: 'Reminders', line: remindersSummary(status, app.prefs.snoozeMinutes) },
				{ to: 'calendar', icon: 'calendar', title: 'Calendar', line: calendarSummary(app.prefs) },
				{ to: 'widgets', icon: 'month', title: 'Widgets', line: placed ? widgetsSummary(placed) : '' }
			],
			[
				{ to: 'vault', icon: 'folder', title: 'Vault and sync', line: vaultSummary(status, synced) },
				{ to: 'about', icon: 'info', title: updates.info?.enabled || status.flavor === 'direct' ? 'Updates and about' : 'About', line: aboutSummary(status, updates.info) }
			]
		]
	})
</script>

<svelte:window bind:scrollY />

<header class="hero" style:height="{layout.height}px" bind:clientWidth={width}>
	<div class="logo" style:left="{layout.logo.left}px" style:top="{layout.logo.top}px" style:width="{layout.logo.size}px" style:height="{layout.logo.size}px">
		<AppLogo tiled={false} size={layout.logo.size} />
	</div>
	<h1 class="title" style:left="{layout.title.centre}px" style:top="{layout.title.top}px" style:font-size="{layout.title.size}px" bind:offsetWidth={titleWidth}>Settings</h1>
	{#if layout.caption.opacity > 0 && status}
		<p class="caption" class:supporter={app.supporter} style:top="{layout.caption.top}px" style:opacity={layout.caption.opacity}>
			{app.supporter ? 'Thank you for supporting Project Oxidian!' : `Project Oxidian Companion · ${status.version}`}
		</p>
	{/if}
	<div class="divider" style:opacity={layout.divider}></div>
	<!-- Search stays at the top right however far the header has collapsed (centred in the bar). -->
	<div class="search"><IconButton icon="search" label="Search settings" onclick={() => void goto('/settings/search')} /></div>
</header>

<!-- Tall enough to scroll the header fully into the bar, however few entries show (as One UI does). -->
<main class="menu" style:padding-top="{HERO.bottom + 8}px" style:min-height="calc(100dvh + {COLLAPSE}px)">
	{#if status?.pairing}
		{@const pairing = status.pairing}
		<div class="card">
			<button type="button" class="vault" onclick={() => void goto('/settings/vault')}>
				<span class="avatar" aria-hidden="true">{pairing.personName.trim().charAt(0).toUpperCase() || '?'}</span>
				<span class="who">
					<span class="name">{pairing.personName}</span>
					<span class="line">Paired vault · {synced}</span>
				</span>
			</button>
		</div>
	{/if}

	{#if suggestion}
		<section class="card suggestion" aria-label={suggestion.title}>
			<div class="problem">
				<span class="warning" aria-hidden="true"><Icon name="warning" /></span>
				<span>
					<strong>{suggestion.title}</strong>
					<span class="line">{suggestion.text}</span>
				</span>
			</div>
			<div class="answers">
				<button type="button" class="not-now" onclick={() => putOff(suggestion.key)}>Not now</button>
				<button type="button" class="fix" onclick={() => void askPermission(suggestion.fix)}>{suggestion.action}</button>
			</div>
		</section>
	{/if}

	{#each entries as card, i (i)}
		<SettingsGroup>
			{#each card as entry (entry.to)}
				<SettingRow icon={entry.icon} label={entry.title} detail={entry.line} onclick={() => void goto(`/settings/${entry.to}`)} />
			{/each}
		</SettingsGroup>
	{/each}
</main>

<style>
	/* The header stays put while the page scrolls under it; its height shrinks with the scroll (hero.ts). */
	.hero {
		position: fixed;
		top: var(--safe-top);
		left: var(--safe-left);
		right: var(--safe-right);
		z-index: 10;
		overflow: hidden;
		background: var(--bg);
	}
	.logo {
		position: absolute;
	}
	.title {
		position: absolute;
		margin: 0;
		transform: translateX(-50%);
		font-weight: 700;
		line-height: 1.3;
		white-space: nowrap;
	}
	.caption {
		position: absolute;
		left: 0;
		right: 0;
		margin: 0;
		padding: 0 16px;
		text-align: center;
		font-size: 13px;
		color: var(--muted);
	}
	.caption.supporter {
		color: #f2cf73;
		font-weight: 600;
	}
	.search {
		position: absolute;
		top: 6px;
		right: 4px;
	}
	.divider {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		border-top: 1px solid color-mix(in srgb, var(--outline) 70%, transparent);
	}
	.menu {
		max-width: 720px;
		margin: 0 auto;
		padding: 0 12px calc(32px + var(--safe-bottom));
	}
	.card {
		margin-top: 12px;
		border-radius: 26px;
		background: var(--surface);
		overflow: hidden;
	}
	.menu > :global(.group) {
		margin-top: 12px;
	}
	.vault {
		display: flex;
		align-items: center;
		gap: 16px;
		width: 100%;
		padding: 18px;
		border: none;
		background: transparent;
		text-align: left;
		cursor: pointer;
	}
	.vault:active {
		background: var(--surface-2);
	}
	.avatar {
		display: grid;
		place-items: center;
		flex: none;
		width: 56px;
		height: 56px;
		border-radius: 50%;
		background: #b48cff;
		color: #16161a;
		font-size: 24px;
		font-weight: 700;
	}
	.who {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.name {
		font-size: 19px;
		font-weight: 600;
	}
	.line {
		display: block;
		font-size: 14px;
		color: var(--muted);
	}
	.problem {
		display: flex;
		gap: 14px;
		padding: 20px 22px 0;
	}
	.problem strong {
		display: block;
		font-size: 17px;
		font-weight: 600;
	}
	.warning {
		flex: none;
		color: var(--warning);
	}
	.answers {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		padding: 8px 12px 10px;
	}
	.answers button {
		min-height: 44px;
		padding: 0 14px;
		border: none;
		border-radius: 999px;
		background: transparent;
		font-size: 15px;
		font-weight: 600;
		cursor: pointer;
	}
	.not-now {
		color: var(--muted);
	}
	.fix {
		color: var(--primary);
	}
</style>

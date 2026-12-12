<!--
	A join link as a QR code (a phone scans it off this screen) and as text to copy.
-->
<script lang="ts">
	import { Notice } from 'obsidian'
	import { qrSvg } from './qr'

	interface Props {
		/** The link: a join page address, or an `obsidian://oxidian-invite` link on older servers. */
		link: string
		/** Hides the link again. */
		onclose: () => void
	}
	let { link, onclose }: Props = $props()

	const svg = $derived(qrSvg(link))
</script>

<div class="oxidian-join-link">
	<!-- The SVG comes from qrcode-generator, built from our own link only. -->
	{@html svg}
	<code>{link}</code>
	<div class="oxidian-join-link-buttons">
		<button onclick={() => navigator.clipboard.writeText(link).then(() => new Notice('Join link copied'))}>Copy</button>
		<button onclick={onclose}>Hide</button>
	</div>
</div>

<style>
	.oxidian-join-link {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: var(--size-4-2);
		padding: var(--size-4-3);
	}
	.oxidian-join-link :global(svg) {
		width: 260px;
		height: 260px;
		/* QR codes need a light background to scan, whatever the theme. */
		background: #fff;
		border-radius: var(--radius-m);
	}
	.oxidian-join-link code {
		user-select: text;
		word-break: break-all;
		text-align: center;
		font-size: var(--font-ui-smaller);
	}
	.oxidian-join-link-buttons {
		display: flex;
		gap: var(--size-4-2);
	}
</style>

<!--
	@component
	A QR code of a text, on white whatever the theme (QR codes need a light background to scan).
-->
<script lang="ts">
	import { qrSvg } from './qr'

	interface Props {
		text: string
		/** What it is, for a screen reader ("QR code to pair another phone"). */
		label: string
	}

	let { text, label }: Props = $props()

	const svg = $derived(qrSvg(text))
</script>

<!-- The SVG comes from qrcode-generator, built from our own link only. -->
<div class="qr" role="img" aria-label={label}>{@html svg}</div>

<style>
	.qr {
		width: min(260px, 70vw);
		aspect-ratio: 1;
		align-self: center;
		background: #fff;
		border-radius: var(--radius-m);
	}
	.qr :global(svg) {
		width: 100%;
		height: 100%;
	}
</style>

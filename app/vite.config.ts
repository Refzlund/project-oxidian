import adapter from '@sveltejs/adapter-static'
import { sveltekit } from '@sveltejs/kit/vite'
import { defineConfig } from 'vite'

/** TAURI_DEV_HOST is set by `tauri android dev` so the phone can reach the dev server. */
const host = process.env.TAURI_DEV_HOST

export default defineConfig({
	plugins: [
		sveltekit({
			// A single-page app: Tauri serves the built files, and every route falls back to index.html.
			adapter: adapter({ fallback: 'index.html' }),
			compilerOptions: { runes: true }
		})
	],
	clearScreen: false,
	server: {
		port: 5173,
		strictPort: true,
		host: host || false,
		hmr: host ? { protocol: 'ws', host, port: 5174 } : undefined
	}
})

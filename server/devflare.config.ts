import { defineConfig } from 'devflare/config';

// The Oxidian sync server: one Worker, one Durable Object per vault (SQLite), and an R2 bucket for chunks.
// A deployed server needs no secrets: it makes its own signing secret, and its setup page offers a one-time claim
// code for its first hour. SESSION_SECRET and SETUP_KEY can still be set as secrets. Tests (OXIDIAN_LOCAL=1) get
// fixed throwaway values.
const local = process.env.OXIDIAN_LOCAL === '1';

export default defineConfig({
	name: 'oxidian-sync',
	compatibilityDate: '2026-06-28',
	files: {
		fetch: 'src/worker/fetch.ts',
		durableObjects: 'src/worker/do.*.ts'
	},
	bindings: {
		durableObjects: { VAULT: 'VaultRoom' },
		r2: { CHUNKS: 'oxidian-chunks' }
	},
	vars: local ? { SESSION_SECRET: 'local-session-secret', SETUP_KEY: 'local-setup-key', OXIDIAN_REPO: 'someone/oxidian-sync' } : {},
	migrations: [{ tag: 'v1', new_sqlite_classes: ['VaultRoom'] }]
});

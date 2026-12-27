import { SyncError, type CommitOp, type Principal } from '@oxidian/protocol';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';
import { noteOf } from './agent-harness';

export const PRIVATE = '---\nprivate: true\n---\n';

/** A vault right after an update, asked itself: who gets the files that notes embed (src/core/embed-access.ts), worked out in steps. */
export interface UpdatedVault {
	readonly core: VaultCore;
	readonly sql: ReturnType<typeof bunSql>;
	arthur: Principal;
	/** Null in the vault of somebody alone. */
	basia: Principal | null;
	/** An access of Arthur's to all of his vault. */
	agent(name: string): Principal;
	/** Makes files, a note with this text or a picture of this content, and leaves them alone for a while. */
	put(files: Record<string, string>, by?: Principal): void;
	/** The same, and time goes on by itself (`wait`). */
	add(files: Record<string, string>, by?: Principal): void;
	/** A note has this text from now on. */
	write(path: string, text: string, by?: Principal): void;
	/** Everything is left alone for a while. */
	wait(): void;
	/** Moves the file at a path, or deletes it, and leaves it alone for a while. */
	move(path: string, to: string | null): void;
	/** The server starts again as after an update: it works out every file anew. */
	update(): void;
	/** The server starts again: nothing in memory, the same database. */
	restart(): void;
	/** One step, that ends once it has asked for `enough`. Returns how much it asked for; null: there was nothing to do. */
	step(enough?: number): number | null;
	/** The pictures somebody gets, by their paths. */
	pictures(who: Principal): string[];
}

export function updatedVault(alone = false): UpdatedVault {
	const sql = bunSql();
	let now = 1_800_000_000_000;
	const boot = () => new VaultCore(sql, { conns: () => [], now: () => now });
	let core = boot();
	const as = (made: { personId: string; deviceId: string }): Principal => ({ vault: 'v', person: made.personId, device: made.deviceId });
	const arthur = as(core.setup('Arthur', 'Laptop', 'A'));
	const basia = alone ? null : as(core.claim(core.invite(arthur, 'person'), 'Basia', 'Basia', 'B'));
	const commit = (by: Principal, op: CommitOp) => {
		const [made] = core.commit(by, [op]);
		if (!made.ok) throw new SyncError(made.code);
	};
	const wait = () => {
		for (let i = 0; i < 3; i++) {
			now += 31_000;
			core.tick();
		}
	};
	const v: UpdatedVault = {
		get core() {
			return core;
		},
		sql, arthur, basia,
		agent(name) {
			const { agentId } = core.agentCreate(arthur, { name, folders: [{ path: '', level: 'edit' }], includePrivate: false, hidden: [], hiddenExact: false, days: 30 }, `key of ${name}`);
			const { person, device } = core.agentSignIn(agentId, `key of ${name}`, { name: 'cloud' });
			return { vault: 'v', person, device };
		},
		wait,
		put(files, by) {
			v.add(files, by);
			wait();
		},
		write(path, text, by = arthur) {
			const { fileId } = core.snapshot(by).files.find((f) => f.path === path)!;
			(core as unknown as { setNoteText(p: Principal, id: string, text: string): void }).setNoteText(by, fileId, text);
		},
		add(files, by = arthur) {
			for (const [path, text] of Object.entries(files)) {
				if (path.endsWith('.md')) commit(by, { op: 'note', path, update: noteOf(text), mtime: 1 });
				else {
					core.chunkPresent(by, `chunk of ${text}`, text.length);
					commit(by, { op: 'put', path, base: null, hash: text, size: text.length, mtime: 1, chunks: [{ hash: `chunk of ${text}`, size: text.length }] });
				}
			}
		},
		move(path, to) {
			const { fileId, version } = core.snapshot(arthur).files.find((f) => f.path === path)!;
			commit(arthur, to === null ? { op: 'delete', fileId, base: version } : { op: 'rename', fileId, base: version, to });
			wait();
		},
		update() {
			sql.run('DELETE FROM embed_access');
			sql.run("DELETE FROM meta WHERE key = 'embed_access'");
			core = boot();
		},
		restart: () => void (core = boot()),
		step(enough) {
			const { meter, sharing } = core as unknown as { meter: { asked: number }; sharing: { embedAccess: { step(meter: { asked: number }, enough?: number): boolean } } };
			const before = meter.asked;
			return sharing.embedAccess.step(meter, enough) ? meter.asked - before : null;
		},
		pictures: (who) => core.snapshot(who).files.map((f) => f.path).filter((path) => path.endsWith('.png')).sort()
	};
	return v;
}

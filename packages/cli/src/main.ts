import { EXIT } from './index';

/** The release it was built with, the server's own (`scripts/build.ts`); a run from source has none. */
declare const OXIDIAN_VERSION: string | undefined;

/** This program's version, for `--version` and for telling the server (`AgentSessionRequest.build`). */
export const VERSION = typeof OXIDIAN_VERSION === 'string' ? OXIDIAN_VERSION : '0.0.0-dev';

// → TODO(owner, program): the commands. Until then it only says which version it is.
if (process.argv.includes('--version')) console.log(VERSION);
else {
	console.error('oxidian: this version has no commands yet.');
	process.exitCode = EXIT.usage;
}

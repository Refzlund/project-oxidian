/*
	──────────────────────────────
	   The maths worker's entry point
	──────────────────────────────
	Never imported by the plugin. `scripts/math-worker.ts` bundles this file, with every job in
	`engines/jobs/` and the libraries they use, into one string (`virtual:math-worker`), which the
	host starts as a Blob-URL worker, or evaluates on the main thread as `new Function('self', source)`
	when workers are unavailable. Either way `self` is the scope to serve.
*/

import tables from 'math-worker:jobs'
import type { JobScope } from './protocol'
import { jobTable, serve } from './serve'

serve(self as unknown as JobScope, jobTable(tables))

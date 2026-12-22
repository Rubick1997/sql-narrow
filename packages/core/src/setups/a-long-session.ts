import { makeGeneralist } from './b-fresh.js';
import type { Setup } from './types.js';

/**
 * Setup A: the same generalist prompt as B, but the whole earlier transcript of the session
 * (questions, SQL, results, errors) is serialised into every call. The session stops before a
 * question when history + reserve would exceed `contextBudgetChars`; that question comes back
 * with `sessionStop` set and the runner records the stop position.
 */
export const makeLongSession = (): Setup => makeGeneralist({ name: 'A', session: true });

import { makeGeneralist } from './b-fresh.js';
import type { Setup } from './types.js';

/** Setup C: B plus the full playbook (every rule and pattern for the dialect) in the system prompt. */
export const makePlaybook = (): Setup => makeGeneralist({ name: 'C', playbook: true });

import { makeLongSession } from './a-long-session.js';
import { makeFresh } from './b-fresh.js';
import { makePlaybook } from './c-playbook.js';
import { makeSpecialist, specialistName, type SpecialistOptions } from './d-specialist.js';
import type { Setup } from './types.js';

export * from './types.js';
export { DbPool } from './common.js';
export { makeLongSession, makeFresh, makePlaybook, makeSpecialist, specialistName };
export type { SpecialistOptions };

export const ABLATIONS: Record<string, SpecialistOptions> = {
  'D-nopicker': { noPicker: true },
  'D-nogate': { noGate: true },
  'D-nochecks': { noChecks: true },
};

/** Build a setup from its row name: A, B, C, D, D-nopicker, D-nogate, D-nochecks (or combinations). */
export function setupByName(name: string): Setup {
  switch (name) {
    case 'A': return makeLongSession();
    case 'B': return makeFresh();
    case 'C': return makePlaybook();
    case 'D': return makeSpecialist();
  }
  if (name.startsWith('D-')) {
    const flags = name.slice(2).split('-');
    const o: SpecialistOptions = {};
    for (const f of flags) {
      if (f === 'nopicker') o.noPicker = true;
      else if (f === 'nogate') o.noGate = true;
      else if (f === 'nochecks') o.noChecks = true;
      else throw new Error(`unknown setup ${name}`);
    }
    return makeSpecialist(o);
  }
  throw new Error(`unknown setup ${name}`);
}

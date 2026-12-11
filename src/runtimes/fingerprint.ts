// Model-set fingerprint (W8, spec section 11): a hash of every model a run can use, by slot, as
// "<runtime>:<model>". Scores, the outcome cache and promotions only compare within one fingerprint, so
// evolve never mixes results from different model sets. Phase 2 records it; phase 7 groups by it.

import { createHash } from 'node:crypto';
import { DEFAULT_PROVIDER, resolveModel, runtimeForModel } from '../models.ts';
import type { ProjectConfig, Role } from '../types.ts';
import type { RuntimeId } from './types.ts';

export interface ModelSet {
  fingerprint: string; // first 12 hex chars of sha256 over the sorted refs
  refs: Record<string, string>; // slot -> "<runtime>:<model>"
}

export function modelSet(cfg: ProjectConfig, models: Record<Role, string>, provider: string | undefined, primary: RuntimeId): ModelSet {
  const ref = (name: string) => {
    const model = resolveModel(name, provider ?? DEFAULT_PROVIDER);
    return `${runtimeForModel(model) ?? primary}:${model}`;
  };
  const refs: Record<string, string> = {};
  for (const role of Object.keys(models) as Role[]) refs[role] = ref(models[role]);
  if (cfg.planner?.cascade.enabled) refs['planner.draft'] = ref(cfg.planner.cascade.draftModel);
  if (cfg.judgeTiers?.enabled) refs['judge.cheap'] = ref(cfg.judgeTiers.cheapModel);
  const panel = cfg.verification?.panel;
  if (panel?.enabled) {
    panel.judges.forEach((j, i) => (refs[`panel.${i}`] = ref(j.model)));
    refs['panel.escalate'] = ref(panel.escalateModel ?? models.judge);
  }
  const oracles = cfg.verification?.oracles;
  if (oracles?.enabled && oracles.model) refs.oracles = ref(oracles.model);
  const sorted = Object.fromEntries(Object.keys(refs).sort().map((k) => [k, refs[k]]));
  return { fingerprint: createHash('sha256').update(JSON.stringify(sorted)).digest('hex').slice(0, 12), refs: sorted };
}

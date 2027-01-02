import { mayStart, runtimeUse, type Org } from './project.ts';
import type { QuotaRow } from './quota.ts';
import { runtimes, specOf } from './runtimes/catalog.ts';
import type { Happened } from './talk.ts';
import { brokenWhy, canLead, hasModel, isSignedIn, listSubscriptions, vendorOf } from './subscriptions.ts';

// Which subscription the main agent runs on. The CEO may have chosen one; without that it is the one on top of
// the list. When that one cannot do it now (switched off, signed out, at its limit) the next one takes over, and
// hands back once it can. Which tools can carry a main agent at all they say themselves.

// All that could, the one that should first.
export function mainOrder(org: { director: Pick<Org['director'], 'runtime'> }): string[] {
  const all = listSubscriptions().map((s) => s.id).filter(canLead);
  const chosen = org.director.runtime;
  return chosen && all.includes(chosen) ? [chosen, ...all.filter((id) => id !== chosen)] : all;
}

// The subscription that the others of a new team start on: the first in that order that is on for all work, signed in
// and can carry an agent. With none of them it is the first of all.
type Rules = Pick<Org, 'disabled_runtimes' | 'review_only_runtimes'> & { permissions: Pick<Org['permissions'], 'access'>; director: Pick<Org['director'], 'runtime'> };
export function firstFor(org: Rules): string {
  const { access } = org.permissions;
  const on = mainOrder(org).filter((id) => runtimeUse(org, id) === 'full' && !brokenWhy(id));
  return on.find((id) => isSignedIn(id, access)) ?? on.find((id) => isSignedIn(id, access) === undefined) ?? on[0] ?? listSubscriptions()[0].id;
}

// Whether any of them is signed in, as far as they have said. Without one there is no team.
export const someoneLeads = (): boolean => mainOrder({ director: {} }).some((id) => isSignedIn(id, 'full') !== false);

// Why it cannot go on with this one; null: it can.
export function whyNotOn(org: Org, runtime: string, quota: Map<string, QuotaRow>): 'off' | 'signed-out' | 'broken' | 'limit' | null {
  if (runtimeUse(org, runtime) !== 'full' || !canLead(runtime)) return 'off';
  if (isSignedIn(runtime, org.permissions.access) === false) return 'signed-out';
  if (brokenWhy(runtime)) return 'broken';
  return mayStart(org, runtime, quota.get(runtime)) ? null : 'limit';
}

// The one it should run on now; null: none can, so it waits where it is.
export const mainNow = (org: Org, quota: Map<string, QuotaRow>): string | null => mainOrder(org).find((id) => !whyNotOn(org, id, quota)) ?? null;

export const whyHandedOver = (org: Org, from: string, quota: Map<string, QuotaRow>): Extract<Happened, { what: 'handover' }>['why'] => whyNotOn(org, from, quota) ?? 'choice';

// The model and the effort the org file names were chosen for one vendor: with another one they count only if it has them, too.
export function mainSettings(org: Org, runtime: string): { model: string | null; effort: string | null } {
  const { model, effort } = org.director;
  const rt = specOf(vendorOf(runtime));
  const elsewhere = Object.keys(runtimes()).some((v) => hasModel(v, model ?? ''));
  const its = vendorOf(org.director.runtime ?? listSubscriptions()[0].id) === vendorOf(runtime);
  return {
    model: model && (hasModel(vendorOf(runtime), model) || (its && !elsewhere)) ? model : null,
    effort: effort && rt.efforts.includes(effort) ? effort : null,
  };
}

// Pure helpers for the trainer sidebar (no React, no network) so behaviour is testable.
import type { TrainerService, TrainerView } from '../../server/trainer';

export type TrainerState = ReturnType<TrainerService['state']>;
export type { TrainerView };
export type Action = 'hint' | 'deeper' | 'direction';
export const MAX_DEPTH = 3;

export const isActiveStatus = (s: string) => s === 'PENDING' || s === 'RUNNING';
export const activeInteraction = (s: TrainerState | null) => s?.interactions.find((i) => isActiveStatus(i.status)) ?? null;

export interface Availability { enabled: boolean; reason?: string }

/**
 * Which trainer buttons are usable. Nothing here ever sends a request; it only drives `disabled`.
 * `locked` = final submission/review in progress.
 */
export function availability(s: TrainerState | null, o: { locked: boolean; requesting: boolean }): Record<Action, Availability> & { cancel: boolean } {
  const no = (reason: string): Availability => ({ enabled: false, reason });
  const off = !s ? no('Loading…')
    : !s.authorized ? no('Allow the trainer for this interview first.')
      : o.locked ? no('Unavailable while your design is being submitted or reviewed.')
        : o.requesting || activeInteraction(s) ? no('A request is already running.')
          : s.counts.successful >= s.limits.maxSuccessful ? no('Trainer limit reached for this interview.')
            : s.counts.attempts >= s.limits.maxAttempts ? no('Attempt limit reached for this interview.')
              : null;
  const base: Availability = off ?? { enabled: true };
  const deeper: Availability = off ?? (!s?.current ? no('Get a hint first.') : !s.current.deeperAvailable ? no('This topic is at maximum depth.') : { enabled: true });
  return { hint: base, direction: base, deeper, cancel: !!activeInteraction(s) || o.requesting };
}

/** Stale = drawing changed since this response was produced (server-saved comparison or local live edit). */
export const isStale = (i: Pick<TrainerView, 'id' | 'stale' | 'status'>, local: { requestSig?: string; currentSig: string }) =>
  i.status === 'COMPLETED' && (i.stale || (local.requestSig !== undefined && local.requestSig !== local.currentSig));

export const depthLabel = (d: number | null) => (d ? `Depth ${d} of ${MAX_DEPTH}` : '');
export const ACTION_LABEL: Record<Action, string> = { hint: 'Hint', deeper: 'Deeper hint', direction: 'Direction check' };
export const ASSESSMENT_LABEL: Record<string, string> = { reasonable: 'Reasonable', needs_reconsideration: 'Needs reconsideration', insufficient_information: 'Insufficient information' };

/** The interaction shown in the response area: the user's selection, else the most recent one. */
export function displayed(s: TrainerState | null, selectedId: string | null): TrainerView | null {
  if (!s || s.interactions.length === 0) return null;
  return s.interactions.find((i) => i.id === selectedId) ?? s.interactions[s.interactions.length - 1]!;
}
export const history = (s: TrainerState | null, shownId: string | null) =>
  (s?.interactions ?? []).filter((i) => i.status === 'COMPLETED' && i.id !== shownId).reverse();

export const costLine = (usd: number | null, unknown: number) =>
  usd === null ? 'Cost unknown' : `$${usd.toFixed(4)}${unknown > 0 ? ` (+${unknown} unreported)` : ''}`;

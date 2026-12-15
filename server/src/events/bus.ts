/*
 * In-process publish/subscribe for live trip updates (PLAN.md section 11, SSE events).
 *
 * One process serves the whole app (D5), so a Map of listeners is enough. With several
 * processes this would need Postgres LISTEN/NOTIFY or similar; that is not needed for v1.
 *
 * Event data carries IDs and statuses, not user text: the browser fetches the details
 * through the normal routes, which check membership again.
 */

export type TripEvent =
  | {
      type: 'run.step';
      data: {
        runId: string;
        stepNo: number;
        kind: 'model' | 'tool';
        toolName: string | null;
        ok: boolean;
      };
    }
  | {
      type: 'run.finished';
      data: { runId: string; status: string; stopReason: string };
    }
  | { type: 'run.started'; data: { runId: string } }
  | { type: 'plan.created'; data: { planId: string; versionNo: number; runId: string | null } }
  | { type: 'plan.accepted'; data: { planId: string; versionNo: number } }
  // A trip fact changed and these plans' reports were checked again (D78).
  | { type: 'plans.revalidated'; data: { planIds: string[] } }
  | { type: 'member.joined'; data: { userId: string } }
  // Votes are counted, never attributed: no event says who voted (D77).
  | { type: 'proposal.created'; data: { proposalId: string } }
  | { type: 'vote.cast'; data: { proposalId: string } }
  | { type: 'proposal.closed'; data: { proposalId: string } }
  // From the forecast job, through Postgres NOTIFY (src/events/alertListener.ts, D79).
  | { type: 'alert.created'; data: { alertId: string } }
  | { type: 'alert.resolved'; data: { alertId: string } };

export type TripEventType = TripEvent['type'];

type Listener = (event: TripEvent) => void;

export interface EventBus {
  publish(tripId: string, event: TripEvent): void;
  /** Returns a function that removes the listener. */
  subscribe(tripId: string, listener: Listener): () => void;
  /** Tells every open stream to close (server shutdown). */
  onClose(listener: () => void): () => void;
  closeAll(): void;
}

export function createEventBus(): EventBus {
  const listeners = new Map<string, Set<Listener>>();
  const closeListeners = new Set<() => void>();

  return {
    publish(tripId, event) {
      for (const listener of listeners.get(tripId) ?? []) {
        // One broken stream must not stop the others from getting the event.
        try {
          listener(event);
        } catch {
          // The stream's own error handling closes it.
        }
      }
    },
    subscribe(tripId, listener) {
      const set = listeners.get(tripId) ?? new Set();
      set.add(listener);
      listeners.set(tripId, set);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(tripId);
      };
    },
    onClose(listener) {
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    closeAll() {
      for (const listener of [...closeListeners]) listener();
    },
  };
}

/** For services built without live updates (scripts, some tests). */
export const noEvents: Pick<EventBus, 'publish'> = { publish: () => undefined };

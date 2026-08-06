// The auto-replenish decision: should this item go on the list, and how much.
// Pure functions, no DB dependency, so the rule is unit-testable.
//
// The conditions are checked in order of specificity and each bail has a
// reason. The "already listed" guard exists because a second row for
// something the household can already see on the list is noise, not
// information.

export type ReplenishState = {
  quantity: number;
  minQuantity: number | null;
  targetQuantity: number | null;
  autoReplenish: boolean;
  /** The household's nominated list, null when none is set or it is gone. */
  listId: string | null;
  /** True when an unchecked item of this name already sits on that list. */
  alreadyOnList: boolean;
};

export type ReplenishDecision =
  | { add: false; reason: 'disabled' | 'no-minimum' | 'above-minimum' | 'no-list' | 'already-listed' }
  | { add: true; quantity: number; listId: string };

export function decideReplenish(state: ReplenishState): ReplenishDecision {
  if (!state.autoReplenish) return { add: false, reason: 'disabled' };
  if (state.minQuantity === null) return { add: false, reason: 'no-minimum' };
  // The rule fires at or below the minimum, not only below.
  if (state.quantity > state.minQuantity) return { add: false, reason: 'above-minimum' };
  if (state.listId === null) return { add: false, reason: 'no-list' };
  if (state.alreadyOnList) return { add: false, reason: 'already-listed' };

  // Top up to the full level where one is known, otherwise just clear the threshold.
  const full = state.targetQuantity ?? state.minQuantity;
  return { add: true, quantity: Math.max(1, Math.ceil(full - state.quantity)), listId: state.listId };
}

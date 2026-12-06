import React from "react";
import type { SilentPaymentAccount, SilentPaymentsState } from "./account";

const noSubscription = () => () => {};
const noState = () => null;

/**
 * The account's state, re-rendering on every change. Only the account's type
 * is imported here: screens that show silent payments do not load the
 * protocol library, which the account brings in (useSilentPaymentAccount).
 */
export function useSilentPayments(account: SilentPaymentAccount | null): SilentPaymentsState | null {
  return React.useSyncExternalStore(account ? account.subscribe : noSubscription, account ? account.getState : noState);
}

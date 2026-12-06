import type { Wallet } from "@neuraiproject/neurai-jswallet";
import React from "react";
import { SilentPaymentAccount } from "./account";
import { canPaySilentPayments } from "./network";

/**
 * The silent payments of `wallet`: one account per wallet instance, brought up
 * to date when it opens and on every new block. Null for wallets that cannot
 * take part (mainnet for now). `startAtTip` is read when the account is made:
 * words made here received nothing before, so their first scan starts at the tip.
 */
export function useSilentPaymentAccount(wallet: Wallet | null, blockCount: number, startAtTip: boolean): SilentPaymentAccount | null {
  const startAtTipRef = React.useRef(startAtTip);
  startAtTipRef.current = startAtTip;
  const [account, setAccount] = React.useState<SilentPaymentAccount | null>(null);
  // Made and stopped by the same effect, so an account is never left stopped while still in use.
  React.useEffect(() => {
    if (!wallet || !canPaySilentPayments(wallet.network)) {
      setAccount(null);
      return;
    }
    const next = new SilentPaymentAccount(wallet, { startAtTip: startAtTipRef.current });
    setAccount(next);
    return () => next.dispose();
  }, [wallet]);
  React.useEffect(() => {
    void account?.refresh();
  }, [account, blockCount]);
  // Until the effect runs for a new wallet, the previous wallet's account is never handed out with it.
  return account?.wallet === wallet ? account : null;
}

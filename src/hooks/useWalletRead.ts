import type { Wallet } from "@neuraiproject/neurai-jswallet";
import React from "react";
import { addEventListener, removeEventListener, type Events } from "../Events";

// Only the newest request for the active wallet may update the display.
// A temporary RPC error keeps the last successful value for that wallet.
export function useWalletRead<T>(
  wallet: Wallet | null,
  read: (wallet: Wallet) => Promise<T>,
  initial: T,
  { block, event, interval }: { block?: number; event?: Events; interval?: number }
): T {
  const [snapshot, setSnapshot] = React.useState<{ wallet: Wallet; value: T } | null>(null);
  React.useEffect(() => {
    if (!wallet) {
      setSnapshot(null);
      return;
    }
    let latest = 0;
    async function refresh() {
      if (!wallet) return;
      const request = ++latest;
      try {
        const value = await read(wallet);
        if (request === latest) {
          setSnapshot(prev => prev?.wallet === wallet && prev.value === value ? prev : { wallet, value });
        }
      } catch {
        // Keep the last reading until the next refresh.
      }
    }
    void refresh();
    if (event) addEventListener(event, refresh);
    const timer = interval ? setInterval(refresh, interval) : undefined;
    return () => {
      latest++;
      if (event) removeEventListener(event, refresh);
      clearInterval(timer);
    };
  }, [wallet, read, block, event, interval]);
  return wallet && snapshot?.wallet === wallet ? snapshot.value : initial;
}

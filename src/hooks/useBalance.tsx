import type { Wallet } from "@neuraiproject/neurai-jswallet";
import { Events } from "../Events";
import { useWalletRead } from "./useWalletRead";

const readBalance = (wallet: Wallet) => wallet.getBalance();

export function useBalance(wallet: Wallet | null, blockCount: number) {
  return useWalletRead(wallet, readBalance, 0, {
    block: blockCount, event: Events.SUSPICION__NEW_BLOCK,
  });
}

import type { Wallet } from "@neuraiproject/neurai-jswallet";
import { useWalletRead } from "./useWalletRead";

async function readHeight(wallet: Wallet): Promise<number> {
  const height = await wallet.rpc("getblockcount", []);
  if (typeof height !== "number" || !Number.isSafeInteger(height) || height < 0) {
    throw new Error("Invalid block height.");
  }
  return height;
}

export function useBlockCount(wallet: Wallet | null) {
  return useWalletRead(wallet, readHeight, 0, { interval: 15_000 });
}

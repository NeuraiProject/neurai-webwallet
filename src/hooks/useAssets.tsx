import type { Wallet } from "@neuraiproject/neurai-jswallet";
import type { IAsset } from "../Types";
import { isBaseAssetName } from "../utils";
import { useWalletRead } from "./useWalletRead";

const EMPTY: IAsset[] = [];
async function readAssets(wallet: Wallet): Promise<IAsset[]> {
  const assets = await wallet.getAssets();
  if (!Array.isArray(assets)) throw new Error("Invalid asset list.");
  return assets.filter(asset => !isBaseAssetName(asset.assetName, wallet.baseCurrency));
}

export function useAssets(wallet: Wallet | null, blockCount: number) {
  return useWalletRead(wallet, readAssets, EMPTY, { block: blockCount });
}

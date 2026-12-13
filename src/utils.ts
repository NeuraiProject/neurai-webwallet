import { displayRaw, toRawInteger } from "./exactAmounts";
import { Wallet } from "@neuraiproject/neurai-jswallet";
import { IAsset } from "./Types";
export { clearStoredWalletSecrets, setMnemonicWithPin } from "./utils/walletSecrets";

export type MempoolAsset = {
  assetName?: string;
  satoshis?: number | string | bigint;
};

export function normalizeAssetName(value?: string | null): string {
  return (value ?? "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .trim()
    .toUpperCase();
}

export function isBaseAssetName(assetName?: string | null, baseCurrency?: string | null): boolean {
  const normalizedAsset = normalizeAssetName(assetName);
  if (!normalizedAsset) {
    return false;
  }
  const normalizedBase = normalizeAssetName(baseCurrency);
  if (!normalizedBase) {
    return normalizedAsset === "XNA";
  }
  return normalizedAsset === normalizedBase;
}

export function getAssetBalanceIncludingMempool(
  wallet: Wallet,
  assets: IAsset[],
  mempool: MempoolAsset[] | null
) {
  const raw: Record<string, bigint> = Object.create(null);
  for (const asset of assets) {
    if (asset?.assetName && !isBaseAssetName(asset.assetName, wallet.baseCurrency)) {
      raw[asset.assetName] = toRawInteger(asset.balance);
    }
  }
  for (const item of mempool ?? []) {
    if (item.assetName && !isBaseAssetName(item.assetName, wallet.baseCurrency) &&
        item.satoshis !== undefined) {
      raw[item.assetName] = (raw[item.assetName] ?? 0n) + toRawInteger(item.satoshis);
    }
  }
  return Object.fromEntries(
    Object.entries(raw).map(([name, value]) => [name, displayRaw(value)])
  );
}

export function getAssetBalanceFromMempool(assetName: string, mempool: MempoolAsset[] | null) {
  let pending = 0n;
  for (const item of mempool ?? []) {
    if (item.assetName === assetName && item.satoshis !== undefined) {
      pending += toRawInteger(item.satoshis);
    }
  }
  return displayRaw(pending);
}

export const WALLET_ADDRESS = "- Wallet address (first address in wallet)";

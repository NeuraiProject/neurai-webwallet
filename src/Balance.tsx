import { formatSummaryAmount } from "./formatSummaryAmount";
import {addAmounts, absAmount, compareAmounts} from "./exactAmounts";
import React from "react";

import { Wallet } from "@neuraiproject/neurai-jswallet";
import { isTestnetChain } from "./buildTarget";
import { getAssetBalanceFromMempool, type MempoolAsset } from "./utils";

export function isTestnet(wallet: Wallet | null | undefined): boolean {
  return !!wallet?.network && isTestnetChain(wallet.network);
}

export function Balance({
  balance,
  mempool,
  wallet,
  silentBalance = 0,
}: {
  wallet: Wallet;
  balance: number | string;
  mempool: MempoolAsset[] | null;
  /** XNA received at the wallet's silent payment code, at addresses outside its own. */
  silentBalance?: number | string;
}) {
  let pending = getAssetBalanceFromMempool(wallet.baseCurrency, mempool);
  const hasPending = pending !== 0;
  const hasSilent = compareAmounts(silentBalance, 0) > 0;
  const onTestnet = isTestnet(wallet);
  const price = useUSDPrice(wallet, onTestnet);
  const _balance = addAmounts(addAmounts(balance, pending), silentBalance);
  const includes = [hasPending && "pending transactions", hasSilent && "silent payments"].filter(Boolean).join(" and ");

  const dollarValue = (price * Number(_balance)).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
  });
  const balanceText = formatSummaryAmount(_balance);
  const unitPriceText = price?.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 3,
    maximumFractionDigits: 6,
  });
  return (
    <div>
      {includes && (
        <div>
          <small className="text-base-content/60">* includes {includes}</small>
        </div>
      )}
      <h1
        className={`balance-amount text-center font-extralight m-0 leading-tight text-4xl md:text-5xl ${onTestnet ? "mb-6" : "mb-0"}`}
      >
        {balanceText} {wallet.baseCurrency}
      </h1>
      {!onTestnet && dollarValue && (
        <div className="balance-price mb-6 text-center text-lg font-extralight space-x-8">
          <div className="inline-block">{dollarValue} total</div>
          <div className="inline-block">
            {unitPriceText} {wallet.baseCurrency}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * XNA price in USD, polled every minute. Exported so the home page shows the
 * same number as the header rather than fetching its own.
 *
 * @param skip - True on testnet, where a price is meaningless. Returns 0.
 */
export function useUSDPrice(wallet: Wallet, skip: boolean) {
  const [price, setPrice] = React.useState(0);

  React.useEffect(() => {
    if (skip) {
      setPrice(0);
      return;
    }
    if (!wallet) return;

    const work = () => {
      const URL = "https://api.coingecko.com/api/v3/simple/price?ids=neurai&vs_currencies=usd";
      fetch(URL)
        .then((response) => response.json())
        .then((obj) => {
          if (obj.neurai && obj.neurai.usd) {
            setPrice(parseFloat(obj.neurai.usd));
          }
        })
        .catch((error) => {
          console.warn("Could not fetch Neurai price (likely CORS or network issue):", error);
          setPrice(0);
        });
    };
    const interval = setInterval(work, 60 * 1000);
    work();

    return function cleanUp() {
      clearInterval(interval);
    };
  }, [wallet, skip]);

  return price;
}

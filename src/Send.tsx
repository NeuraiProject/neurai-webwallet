import { addAmounts, amountFromInput } from "./exactAmounts";
import React from "react";
import { CoinControl } from "./CoinControl";
import { createCoinControlledTransaction, loadCoinUtxos, selectedTotal, utxoId, type CoinUtxo } from "./coinControlWallet";
import { Wallet } from "@neuraiproject/neurai-jswallet";
import { IAsset } from "./Types";
import { Scanner } from "@yudiel/react-qr-scanner";
import {
  getAssetBalanceFromMempool,
  getAssetBalanceIncludingMempool,
  isBaseAssetName,
  normalizeAssetName,
  type MempoolAsset,
} from "./utils";
import { Events, triggerEvent } from "./Events";
import { betterAlert, betterConfirm, betterToast } from "./betterDialog";
import { isTestnetChain } from "./buildTarget";
import { formatNumberWith8Decimals } from "./formatNumberWith8Decimals";
import { isWalletNetwork } from "./networkOptions";
import type { SilentPaymentAccount } from "./silent-payments/account";
import { BRIDGE_NETWORK, looksLikeSilentPaymentCode } from "./silent-payments/network";
import { sendSilentPayment } from "./silent-payments/sendFlow";
import { useSilentPayments } from "./silent-payments/useSilentPayments";
import { invalidAddressMessage } from "./utils/addressFormat";
import { getAssetType } from "./utils/assetUtils";

type ValidateAddressResponse = {
  isvalid: boolean;
};

/** Coins a send picks by hand: the wallet's own (Coin Control), or those received at its silent payment code. */
type CoinSource = "wallet" | "silent";

type CreateTransactionResult = {
  debug: {
    amount: number | string;
    assetName: string;
    fee: number | string;
    signedTransaction?: string;
    sentMax?: boolean;
    dustAbsorbedSats?: number;
  };
};

export function Send({
  assets,
  balance,
  mempool,
  wallet,
  active = true,
  silent = null,
}: {
  active?: boolean;
  assets: IAsset[];
  balance: number | string;
  mempool: MempoolAsset[] | null;
  wallet: Wallet;
  /** Silent payments of the wallet (testnet): its coins received at its code, and two-step payments to codes. */
  silent?: SilentPaymentAccount | null;
}) {
  const defaultValueAssets = "-";
  const [to, setTo] = React.useState("");
  const [amount, setAmount] = React.useState("");
  const [asset, setAsset] = React.useState(defaultValueAssets);
  const [showQRCode, setShowQRCode] = React.useState(false);
  const [isBusy, setIsBusy] = React.useState(false);
  const [coinSource, setCoinSource] = React.useState<CoinSource | null>(null);
  const coinControl = coinSource === "wallet";
  const silentSource = coinSource === "silent";
  const silentState = useSilentPayments(silent);
  const silentCoins = React.useMemo(() => silentState?.coins ?? [], [silentState?.coins]);
  const [silentLoading, setSilentLoading] = React.useState(false);
  const [silentError, setSilentError] = React.useState<string | null>(null);
  // Coins received at the code are only spent when picked, apart from the rest of the wallet.
  const showSilentToggle = !!silentState?.canReceive && (silentCoins.length > 0 || silentSource);
  const [utxos, setUtxos] = React.useState<CoinUtxo[]>([]);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [loadingUtxos, setLoadingUtxos] = React.useState(false);
  const [utxoError, setUtxoError] = React.useState<string | null>(null);
  const [refreshUtxos, setRefreshUtxos] = React.useState(0);
  // True when the user pressed "Max" and hasn't manually edited the amount
  // since. Tells onSubmit to compute (balance − fee) at send time so the
  // wallet drains without leaving dust.
  const [isMaxIntent, setIsMaxIntent] = React.useState(false);
  const walletBaseCurrency =
    typeof wallet.baseCurrency === "string" && wallet.baseCurrency.trim().length > 0
      ? wallet.baseCurrency
      : "XNA";
  const baseCurrencyLabel = normalizeAssetName(walletBaseCurrency) || "XNA";

  const hasSelectedAsset =
    typeof asset === "string" && asset.trim().length > 0 && asset !== defaultValueAssets;
  // The coins the open panel lists: the wallet's (Coin Control) or those received at its code.
  const pickable = silentSource ? silentCoins : utxos;
  const sourceLoading = silentSource ? silentLoading : loadingUtxos;
  const sourceError = silentSource ? silentError : utxoError;
  const selectedUtxos = pickable.filter(u => selected.has(utxoId(u)));
  const fundingAsset = !silentSource && hasSelectedAsset ? asset : walletBaseCurrency;
  const selectedAmount = selectedTotal(selectedUtxos, fundingAsset);
  const isSendButtenDisabled = isBusy || !hasSelectedAsset ||
    (coinSource !== null && (sourceLoading || !!sourceError || !selectedUtxos.length || selectedAmount === "0"));
  const toCode = looksLikeSilentPaymentCode(to);

  React.useEffect(() => {
    let cancelled = false;
    setSelected(new Set());
    setIsMaxIntent(false);
    setUtxos([]);
    setUtxoError(null);
    if (!coinControl) return;
    setLoadingUtxos(true);
    loadCoinUtxos(wallet).then(items => {
      if (!cancelled) setUtxos(items.filter(u => u.assetName === fundingAsset || u.assetName === walletBaseCurrency));
    }).catch(error => {
      if (!cancelled) setUtxoError(error instanceof Error ? error.message : "Unable to load UTXOs. Try refreshing.");
    }).finally(() => { if (!cancelled) setLoadingUtxos(false); });
    return () => { cancelled = true; };
  }, [wallet, fundingAsset, walletBaseCurrency, coinControl, refreshUtxos]);

  // The account keeps the coins up to date on every block; read them again when the panel opens or refreshes.
  React.useEffect(() => {
    let cancelled = false;
    setSilentError(null);
    if (!silentSource || !silent) return;
    setSilentLoading(true);
    silent.refreshCoins().catch(error => {
      if (!cancelled) setSilentError(error instanceof Error ? error.message : "Unable to load the coins. Try refreshing.");
    }).finally(() => { if (!cancelled) setSilentLoading(false); });
    return () => { cancelled = true; };
  }, [silent, silentSource, refreshUtxos]);

  React.useEffect(() => {
    if (coinSource && isMaxIntent) setAmount(selectedAmount);
  }, [coinSource, selectedAmount, isMaxIntent]);

  function toggleCoinSource(source: CoinSource) {
    setCoinSource(current => (current === source ? null : source));
    setSelected(new Set());
    setIsMaxIntent(false);
    // Coins received at the code are XNA only.
    if (source === "silent" || !hasSelectedAsset) setAsset(baseCurrencyLabel);
  }

  function onResult(value: string | null) {
    setTo(value ?? "");
    setShowQRCode(false);
  }
  React.useEffect(() => {
    if (!active) setShowQRCode(false);
  }, [active]);
  const qr = useQRReader(showQRCode && active, onResult);

  async function onSubmit(event: React.SyntheticEvent) {
    event.preventDefault();
    if (isSendButtenDisabled) return;
    try {
      amountFromInput(amount);
    } catch {
      betterAlert(
        "Not a valid number",
        amount + " does not seem like a valid number"
      );
      return;
    }

    // `success` false: the payment left but is not complete (a two-step payment the home page finishes).
    const clearForm = (success = true) => {
      setTo("");
      setAmount("");
      // The coins received at the code only pay XNA, and the asset list is locked while they are picked.
      setAsset(silentSource ? baseCurrencyLabel : defaultValueAssets);
      setIsMaxIntent(false);
      setSelected(new Set());
      setRefreshUtxos(n => n + 1);
      triggerEvent(Events.INFO__TRANSFER_IN_PROCESS);
      if (success) betterToast("✓ Success");
    };

    if (!hasSelectedAsset) {
      betterAlert("Select an asset", "Please choose an asset before sending.");
      return;
    }

    const assetToSend = isBaseAssetName(asset, baseCurrencyLabel)
      ? walletBaseCurrency
      : asset;

    if (!assetToSend || assetToSend === defaultValueAssets) {
      betterAlert("Select an asset", "Please choose a valid asset before sending.");
      return;
    }

    if (toCode && assetToSend !== walletBaseCurrency) {
      betterAlert("Error", `Only ${baseCurrencyLabel} can be sent to a silent payment code, not assets.`);
      return;
    }

    setIsBusy(true);

    // When the user pressed "Max" on the base currency, delegate the drain
    // logic to the wallet via `sendMax: true`. jswallet ≥0.14 builds a
    // single-output tx with `amount = balance − fee` computed in satoshis
    // (no float drift), absorbs sub-dust residue into the miner fee, and
    // returns the actual amount + fee in `debug` for the confirm dialog.
    const useSendMax = isMaxIntent && assetToSend === walletBaseCurrency;
    try {
      // A code is checked when the payment is built: the node does not know it as an address.
      if (!toCode) {
        const validation = await wallet.rpc("validateaddress", [to]) as ValidateAddressResponse;
        if (!validation.isvalid) {
          betterAlert("Error", invalidAddressMessage(to));
          return;
        }
      }
      if (toCode || silentSource) {
        await sendSilentPayment({
          wallet,
          account: silent,
          to: to.trim(),
          amount: useSendMax ? null : amount,
          selected: coinSource ? selectedUtxos : undefined,
          fromSilentCoins: silentSource,
          clearForm,
        });
        return;
      }
      await send({
        wallet, to, asset: assetToSend, amount, clearForm,
        sendMax: useSendMax,
        selectedUtxos: coinControl ? selectedUtxos : undefined,
      });
    } catch (error) {
      betterAlert("Error", error instanceof Error ? error.message : "Unable to prepare transaction.");
    } finally {
      setIsBusy(false);
    }
  }
  const allAssets = getAssetBalanceIncludingMempool(wallet, assets, mempool);
  const options = (
    <AssetOptions wallet={wallet} allAssets={allAssets}></AssetOptions>
  );
  const displayBalance =
    addAmounts(balance, getAssetBalanceFromMempool(baseCurrencyLabel, mempool));

  function formatAmountForInput(n: number | string): string {
    if (typeof n === "string") return n;
    if (typeof n !== "number" || Number.isNaN(n)) return "";
    const safe = Math.max(0, n);
    const str = "" + safe;
    return str.indexOf("e") > -1 ? safe.toFixed(8) : str;
  }

  // Max is only an intent: we put the full balance in the input and remember
  // that the user wants to drain. The actual (balance − fee) calculation
  // happens at send time, when we already have the destination address.
  function maxButtonEventHandler(event: React.MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    if (!hasSelectedAsset || isBusy || (coinSource && (sourceLoading || !!sourceError))) return;

    const isBase = isBaseAssetName(asset, baseCurrencyLabel);
    const newAmount = coinSource ? selectedAmount : isBase ? balance : allAssets[asset];
    setAmount(formatAmountForInput(newAmount));
    setIsMaxIntent(true);
  }
  function MaxButton() {
    return (
      <a
        href="#"
        className="ml-2 text-sm text-primary underline"
        onClick={maxButtonEventHandler}
      >
        Max
      </a>
    );
  }
  // A code is paid directly from ECDSA coins; Legacy and PQ coins pass through an ECDSA address first.
  const codeHint = !silent
    ? "This is a silent payment code: silent payments are not active on this network yet."
    : wallet.network === BRIDGE_NETWORK || silentSource
      ? `Silent payment code: the payment arrives at a new address that only the recipient can find. Only ${baseCurrencyLabel} can be sent to a code.`
      : `Silent payment code: this wallet pays it in two transactions, through your own ECDSA address (same recovery words). Only ${baseCurrencyLabel} can be sent to a code.`;
  return (
    <div className={coinSource ? "grid grid-cols-1 lg:grid-cols-2 gap-5 items-start" : ""}>
      {coinSource && <CoinControl
        {...(silentSource ? {
          id: "silent-coins-panel",
          title: "Silent payments",
          hint: "Coins received at your silent payment code. Only the selected ones are spent, never mixed with the rest of the wallet, and any change returns to your code.",
        } : {})}
        utxos={pickable} selected={selected} asset={fundingAsset} baseCurrency={walletBaseCurrency}
        loading={sourceLoading} error={sourceError} disabled={isBusy}
        onRefresh={() => setRefreshUtxos(n => n + 1)}
        onClear={() => setSelected(new Set())}
        onSelectAll={() => setSelected(new Set(pickable.map(utxoId)))}
        onToggle={id => setSelected(current => {
          const next = new Set(current);
          if (next.has(id)) next.delete(id); else next.add(id);
          return next;
        })}
      />}
    <div className="neurai-card neurai-stack min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
      <h5 className="neurai-card__title">Send / transfer / pay</h5>
      <div className="flex flex-wrap gap-2">
      {showSilentToggle && <button type="button"
        className={silentSource ? "neurai-btn--secondary border-primary" : "neurai-btn--secondary"}
        disabled={isBusy} aria-pressed={silentSource}
        aria-expanded={silentSource} aria-controls="silent-coins-panel"
        onClick={() => toggleCoinSource("silent")}>Silent payments</button>}
      <button type="button"
        className={coinControl ? "neurai-btn--secondary border-primary" : "neurai-btn--secondary"}
        disabled={isBusy} aria-pressed={coinControl}
        aria-expanded={coinControl} aria-controls="coin-control-panel"
        onClick={() => toggleCoinSource("wallet")}>Coin Control</button>
      </div>
      </div>
      {coinSource && <p className="neurai-hint m-0" role="status">
        Selected: {formatNumberWith8Decimals(selectedAmount)} {fundingAsset}
        {silentSource ? " received with silent payments" : ""} · before fees. Max uses this selection.
      </p>}
      {qr}
      {showQRCode === false && (
        <button
          type="button"
          className="neurai-btn--secondary self-start"
          disabled={isBusy}
          onClick={() => setShowQRCode(true)}
        >
          Scan QR code
        </button>
      )}
      <form onSubmit={onSubmit}>
        <fieldset disabled={isBusy} className="flex flex-col gap-3 min-w-0">
        <div>
          <label htmlFor="send-asset" className="neurai-label">Asset</label>
          <select
            id="send-asset"
            className="neurai-select"
            disabled={silentSource}
            onChange={(event) => { setAsset(event.target.value || defaultValueAssets); setSelected(new Set()); setIsMaxIntent(false); }}
            value={asset}
          >
            <option value={defaultValueAssets}>{defaultValueAssets}</option>
            <option value={baseCurrencyLabel}>
              {baseCurrencyLabel} (base currency) ({formatNumberWith8Decimals(displayBalance)})
            </option>
            {options}
          </select>
        </div>
        <div>
          <label htmlFor="send-amount" className="neurai-label">
            Amount <MaxButton />
          </label>
          <input
            id="send-amount"
            className="neurai-input"
            onChange={(event) => {
              setAmount(event.target.value);
              setIsMaxIntent(false);
            }}
            type="text"
            value={amount}
          />
        </div>
        <div>
          <label htmlFor="send-to" className="neurai-label">To</label>
          <input
            id="send-to"
            name="to"
            className="neurai-input"
            onChange={(event) => setTo(event.target.value)}
            value={to}
            type="text"
            aria-describedby={toCode ? "send-to-code-hint" : undefined}
          />
          {toCode && <p id="send-to-code-hint" className="neurai-hint mt-1 mb-0">{codeHint}</p>}
        </div>

        <button
          type="submit"
          className="neurai-btn--primary"
          disabled={isSendButtenDisabled}
          aria-busy={isBusy}
        >
          Send
        </button>
        </fieldset>
      </form>
    </div>
    </div>
  );
}

/** Keep the draft and Coin Control selection mounted when navigating between panels. */
export function SendPanel({ active, ...props }: React.ComponentProps<typeof Send> & { active: boolean }) {
  const walletKey = `${props.wallet.network}:${props.wallet.getAddresses()[0]}`;
  return <div hidden={!active}><Send key={walletKey} {...props} active={active} /></div>;
}

interface IAssetOptionsProps {
  wallet: Wallet;
  allAssets: { [key: string]: number | string };
}
function AssetOptions({ wallet, allAssets }: IAssetOptionsProps) {
  const options = Object.keys(allAssets).map((assetName: string) => {
    const balance = allAssets[assetName];
    //Ignore base currency, such as RVN
    if (isBaseAssetName(assetName, wallet.baseCurrency)) {
      return null;
    }

    if (balance === 0) {
      return null;
    }
    const balanceDisplay = formatNumberWith8Decimals(balance);

    return (
      <option key={assetName} value={assetName}>
        {assetName} - ({balanceDisplay})
      </option>
    );
  });

  return options;
}
function useQRReader(showQRCode: boolean, onResult: (value: string | null) => void) {
  const [qr, setQR] = React.useState(<></>);
  const [mode, setMode] = React.useState<"environment" | "user">("environment");
  React.useEffect(() => {
    if (showQRCode === false) {
      setQR(<></>);
    } else {
      const q = (
        <div>
          <Scanner
            key={"qr" + new Date().toISOString()}
            constraints={{
              facingMode: mode,
            }}
            scanDelay={100}
            onScan={(codes) => {
              const value = codes[0]?.rawValue;
              if (value) {
                onResult(value);
              }
            }}
          />
          <div className="flex gap-2 mt-2">
            <button
              type="button"
              className="neurai-btn--secondary flex-1"
              onClick={() => {
                const newMode = mode === "environment" ? "user" : "environment";
                setMode(newMode);
              }}
            >
              Toggle mode
            </button>
            <button
              type="button"
              onClick={() => onResult("")}
              className="neurai-btn--secondary flex-1"
            >
              Close camera
            </button>
          </div>
        </div>
      );
      setQR(q);
    }
  }, [showQRCode, mode]);

  return qr;
}

/** `&NAME` or `&ROOT/SUB`; the owner token `&NAME!` transfers like any other owner token. */
function isDepinTransferAsset(assetName: string): boolean {
  return getAssetType(assetName) === "depin" && !assetName.endsWith("!");
}

/**
 * DePIN assets are soulbound: unless the asset's transfer state is "open",
 * consensus only accepts a transfer that spends and re-emits its owner token
 * (bad-txns-depin-transfer-not-by-owner). Returns that owner token when the
 * wallet holds it, null when a plain holder transfer is allowed, and throws
 * when the wallet cannot transfer the asset at all.
 */
async function depinEscortOwnerToken(wallet: Wallet, assetName: string): Promise<string | null> {
  const ownerToken = `${assetName}!`;
  const ownerUtxos = await wallet.getAssetUTXOs(ownerToken);
  if (ownerUtxos.some(utxo => utxo.assetName === ownerToken)) return ownerToken;
  const data = await wallet.rpc("getassetdata", [assetName]) as { transfer_state?: string } | null;
  if (data?.transfer_state === "open") return null;
  throw new Error(`${assetName} is a DePIN asset and its transfers are not open: only the wallet holding ${ownerToken} can send it.`);
}

/** The asset builder spends the owner token and returns it to the wallet. */
async function createDepinTransfer(wallet: Wallet, to: string, assetName: string, amount: string): Promise<CreateTransactionResult> {
  const result = await wallet.transferAsset({
    assetName,
    recipients: [{ address: to, amount: amountFromInput(amount) }],
    broadcast: false,
  });
  return { debug: { amount, assetName, fee: result.fee, signedTransaction: result.signedTransaction } };
}

/**
 *
 * Two steps to send
 *
 * ONE, create a transaction and ask the user to confirm and accept the transfer and its fees
 * TWO, broadcast the actual transaction
 *
 * @returns
 */
export async function send({
  wallet,
  to,
  asset,
  amount,
  clearForm,
  sendMax,
  selectedUtxos,
}: {
  wallet: Wallet;
  to: string;
  asset: string;
  amount: string;
  clearForm: () => void;
  sendMax?: boolean;
  selectedUtxos?: CoinUtxo[];
}) {
  // For `sendMax` mode the wallet computes the amount itself
  // (balance − fee in satoshis, no float drift) so we don't pass `amount`.
  const txOptions: {
    toAddress: string;
    assetName: string;
    amount?: number | string;
    sendMax?: boolean;
  } = sendMax
    ? { toAddress: to, assetName: asset, sendMax: true }
    : { toAddress: to, assetName: asset, amount: amountFromInput(amount) };

  let depinOwnerToken: string | null = null;
  let sendResult: CreateTransactionResult;
  try {
    if (isDepinTransferAsset(asset)) depinOwnerToken = await depinEscortOwnerToken(wallet, asset);
    if (depinOwnerToken && selectedUtxos) {
      throw new Error(`Coin Control cannot be used for ${asset}: the transfer must also spend the owner token ${depinOwnerToken}.`);
    }
    sendResult = (depinOwnerToken
      ? await createDepinTransfer(wallet, to, asset, amount)
      : selectedUtxos
        ? await createCoinControlledTransaction(wallet, txOptions, selectedUtxos)
        : await wallet.createTransaction(txOptions)) as CreateTransactionResult;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    betterAlert("Error", errorMessage);
    return;
  }

  // For sendMax, use the wallet-computed amount (the actual amount that
  // lands at the recipient = balance − fee). For regular sends, echo what
  // the user typed.
  const displayedAmount = sendMax
    ? sendResult.debug.amount.toString()
    : amount;
  const dustLine =
    sendMax && sendResult.debug.dustAbsorbedSats
      ? `\n(Dust ${sendResult.debug.dustAbsorbedSats} sats absorbed into fee)`
      : "";
  const ownerTokenLine = depinOwnerToken
    ? `\nThe owner token ${depinOwnerToken} is spent and returned to your wallet.`
    : "";
  const confirmText = `Do you want to send ${displayedAmount} ${asset} to
${to}?

Transaction fee: ${String(sendResult.debug.fee)} ${wallet.baseCurrency}${dustLine}${ownerTokenLine}`;
  const onMainnet = isWalletNetwork(wallet.network) && !isTestnetChain(wallet.network);
  const c = await betterConfirm("About to send", confirmText, onMainnet ? {
    warning: {
      title: "MAINNET - REAL FUNDS",
      text: "You are sending real funds on Mainnet. Check the recipient before confirming.",
    },
    confirmLabel: "Send",
  } : { confirmLabel: "Send" });
  if (c === true) {
    try {
      const raw = sendResult.debug.signedTransaction;
      if (raw) {
        await wallet.sendRawTransaction(raw);
        clearForm();
      }
    } catch (e) {
      console.error(e);

      betterAlert("Error", e instanceof Error ? e.message : JSON.stringify(e));
    }
  }

  return false;
}

import NeuraiWallet, { Wallet } from "@neuraiproject/neurai-jswallet";

// `ChainType` is not re-exported from the package's main entry, but we can
// derive it from the public `Wallet.network` field — avoids the deep
// `/dist/Types` import that bypasses the package's `exports` map.
type ChainType = Wallet["network"];
import React from "react";
import {
  clearStoredWalletSecrets, getStoredMnemonicRaw, storedPinMode, setMnemonicWithPin, splitMnemonicAndPassphrase, unlockBackup,
} from "./utils/walletSecrets";
import { loadRpcConfig, defaultRpcUrl } from "./utils/rpcConfig";
import { guardWalletRpc, checkChain, preflightMainnet } from "./utils/walletRpc";
import { createRoot } from "react-dom/client";
import "./styles/tailwind.css";
import "./styles/primitives.css";
import "./App.css";

import { chatAvailability } from "./depin/network";
import { HomePanel } from "./home/Home";
import { PendingTransactions } from "./PendingTransactions";
import { formatRpcError } from "./utils/rpcError";
import { Loader } from "./Loader";
import { Login } from "./Login";
import { Navigator } from "./Navigator";
import { Routes } from "./Routes";
import { Footer } from "./Footer";
import { History } from "./history/History";
import { ReceiveAddress } from "./ReceiveAddress";
import { Balance } from "./Balance";
import { SendPanel } from "./Send";
import { Sweep } from "./Sweep";
import { PrivacyPanel } from "./PrivacyPool";
import { forgetPrivacyWallet, notePrivacyBirth, PRIVACY_BIRTH_WINDOW_MS } from "./privacy-pool/privacyLocal";
import { silentPaymentAddresses } from "./silent-payments/history";
import { SilentPaymentCodeCard } from "./silent-payments/SilentPaymentCode";
import { useSilentPaymentAccount } from "./silent-payments/useSilentPaymentAccount";
import { useSilentPayments } from "./silent-payments/useSilentPayments";
import { Asset } from "./Asset";
import { Sign } from "./sign/Sign";
import { Settings } from "./Settings";
import { IconEye, IconEyeOff, IconShield } from "./icons";
import { isNetworkSelectable, isTestnetChain, WALLET_BUILD } from "./buildTarget";
import { isWalletNetwork, networkLabel } from "./networkOptions";

import { Chat } from "./Chat";
import { IoT } from "./IoT";
import { useMempool } from "./hooks/useMempool";
import { useBlockCount } from "./hooks/useBlockCount";
import { useBalance } from "./hooks/useBalance";
import { useAssets } from "./hooks/useAssets";
import { useReceiveAddress } from "./hooks/useReceiveAddress";
import {
  deriveDepinChatIdentity,
  DepinChatIdentity,
  isDepinChatSupportedNetwork,
} from "./utils/depinChatIdentity";

const neuraiLogo = new URL("../public/neurai-xna-logo.png", import.meta.url);

//Set Dark or Light mode if store.
const theme = localStorage.getItem("data-theme");
if (theme) {
  const element = document.querySelector("html");
  element?.setAttribute("data-theme", theme);
}

function App() {
  const [currentRoute, setCurrentRoute] = React.useState(Routes.HOME);

  const [mnemonic, setMnemonic] = React.useState("");
  const [passphrase, setPassphrase] = React.useState("");
  const [pinGateMode, setPinGateMode] = React.useState<null | "setup" | "unlock">(null);
  const [pinGateError, setPinGateError] = React.useState<string | null>(null);
  const [pendingMnemonicData, setPendingMnemonicData] = React.useState<string | null>(null);
  const [pendingPersist, setPendingPersist] = React.useState<boolean>(true);

  const [wallet, setWallet] = React.useState<null | Wallet>(null);
  // Words made here, set with their wallet: nothing paid their silent payment code before, so its search starts at the tip.
  const [silentFromTip, setSilentFromTip] = React.useState(false);
  const [rpcError, setRpcError] = React.useState<string | null>(null);
  const [effectiveRpcUrl, setEffectiveRpcUrl] = React.useState("");
  const [isSplashMinElapsed, setIsSplashMinElapsed] = React.useState(false);

  const sessionRef = React.useRef<AbortController | null>(null);
  // Words made here, from the Login submission to their first wallet instance: the private wallet takes its birth
  // block from the node then, so it never searches older pool history for their notes.
  const pendingCreatedAtRef = React.useRef<number | null>(null);
  const newWordsRef = React.useRef<{ network: ChainType; at: number } | null>(null);

  const navLocked = !!rpcError;
  const dataWallet = navLocked ? null : wallet;

  const blockCount = useBlockCount(dataWallet);
  const receiveAddress = useReceiveAddress(dataWallet, blockCount);
  const balance = useBalance(dataWallet, blockCount);

  const mempool = useMempool(dataWallet, blockCount);
  const assets = useAssets(dataWallet, blockCount);

  // On `wallet`, not `dataWallet`: an RPC hiccup must not drop the account in the middle of a payment.
  const silentAccount = useSilentPaymentAccount(wallet, blockCount, silentFromTip);
  const silentState = useSilentPayments(silentAccount);
  const silentAddresses = React.useMemo(() => silentPaymentAddresses(silentState?.payments), [silentState?.payments]);

  // Determine network: prefer the user's selection from the Login picker
  // (`wallet_network`), falling back to the legacy URL/derivation_type logic for
  // existing users that have not picked yet.
  const [network, setNetwork] = React.useState<ChainType>(() => {
    const stored = localStorage.getItem("wallet_network");
    if (isWalletNetwork(stored) && isNetworkSelectable(stored)) {
      return stored;
    }

    const searchParams = new URLSearchParams(window.location.search);
    const wantTestnet =
      WALLET_BUILD === "testnet" ||
      (WALLET_BUILD === "all" && searchParams.get("network") === "xna-test");
    const useLegacy = localStorage.getItem("derivation_type") === "legacy";

    if (wantTestnet) {
      return useLegacy ? "xna-legacy-test" : "xna-test";
    }
    return useLegacy ? "xna-legacy" : "xna";
  });

  // A disabled button is not a guard: the route can already be open when the
  // network changes underneath it. Leaving the user on a Chat screen that
  // cannot work would surface as RPC errors instead of an explanation.
  React.useEffect(() => {
    if (currentRoute !== Routes.CHAT) return;
    if (chatAvailability(network).available) return;
    setCurrentRoute(Routes.HOME);
  }, [currentRoute, network]);

  const depinChatIdentity = React.useMemo<DepinChatIdentity | null>(() => {
    if (!mnemonic) return null;
    if (!isDepinChatSupportedNetwork(network)) return null;
    try {
      return deriveDepinChatIdentity({ network, mnemonic, passphrase, account: 100, index: 0 });
    } catch {
      return null;
    }
  }, [mnemonic, passphrase, network]);

  // PIN gate / storage bootstrap
  React.useEffect(() => {
    // If already unlocked in this session, do nothing.
    if (mnemonic) return;

    // A Login submission is in-flight: `onLogin` already set `pinGateMode =
    // "setup"` and `pendingMnemonicData`. If `setNetwork` was also called
    // with a different value in the same handler, this effect would otherwise
    // run after commit and reset `pinGateMode` to null because no mnemonic is
    // stored yet for the new network — causing Login to re-mount and the user
    // to lose the freshly-generated words.
    if (pendingMnemonicData) return;

    setPinGateError(null);
    setPinGateMode(storedPinMode(network));
  }, [mnemonic, network, pendingMnemonicData]);

  React.useEffect(() => {
    if (navLocked && currentRoute !== Routes.SETTINGS) {
      setCurrentRoute(Routes.SETTINGS);
    }
  }, [navLocked, currentRoute]);

  // One lifecycle owns all attempts for these words. A late RPC reply after
  // a timeout, reset or sign-out must never reopen the previous wallet.
  React.useEffect(() => {
    if (!mnemonic) return;
    const session = new AbortController();
    sessionRef.current = session;
    const saved = getStoredMnemonicRaw(network)?.value;
    // A replacement or removal in another tab invalidates this session.
    const onStorage = () => {
      if (getStoredMnemonicRaw(network)?.value !== saved) {
        session.abort();
        window.location.reload();
      }
    };
    window.addEventListener("storage", onStorage);
    const min = Number(new URLSearchParams(location.search).get("min"));
    const minAmountOfAddresses = Number.isSafeInteger(min) && min > 0 && min <= 1000 ? min : 50;
    let retry: ReturnType<typeof setTimeout>;
    let timeout: ReturnType<typeof setTimeout>;

    async function connect() {
      if (session.signal.aborted) return;
      let expired = false;
      const active = () => !expired && !session.signal.aborted;
      timeout = setTimeout(() => {
        expired = true;
        setRpcError("Wallet initialization timed out. Check the RPC connection.");
        retry = setTimeout(connect, 5000);
      }, 10000);

      try {
        const config = loadRpcConfig() ?? { url: defaultRpcUrl(network), username: "", password: "" };
        if (!isTestnetChain(network)) await preflightMainnet(config);
        if (!active()) return;
        const w = await NeuraiWallet.createInstance({
          mnemonic, passphrase, network, minAmountOfAddresses,
          rpc_url: config.url, rpc_username: config.username, rpc_password: config.password,
        });
        if (!active()) return;
        clearTimeout(timeout);
        w.rpc = guardWalletRpc(w.rpc, network, active);
        w.baseCurrency ||= "XNA";
        const made = newWordsRef.current;
        newWordsRef.current = null;
        const madeNow = !!made && made.network === w.network && Date.now() - made.at < PRIVACY_BIRTH_WINDOW_MS;
        setSilentFromTip(madeNow);
        setEffectiveRpcUrl(config.url);
        setWallet(w);
        setRpcError(null);
        if (made && madeNow) void notePrivacyBirth(made.network, w.rpc, undefined, session.signal);
      } catch (error) {
        if (!active()) return;
        clearTimeout(timeout);
        setRpcError(`Failed to connect to RPC: ${formatRpcError(error)}`);
        retry = setTimeout(connect, 15000);
      }
    }

    void connect();
    return () => {
      window.removeEventListener("storage", onStorage);
      session.abort();
      clearTimeout(timeout);
      clearTimeout(retry);
    };
  }, [mnemonic, passphrase, network]);

  // Keep the initial splash visible for at least 2 seconds.
  React.useEffect(() => {
    if (!mnemonic) return;

    setIsSplashMinElapsed(false);
    const t = setTimeout(() => setIsSplashMinElapsed(true), 2000);
    return () => clearTimeout(t);
  }, [mnemonic]);

  // If we have a wallet instance, keep a lightweight RPC health check to show/hide banner.
  React.useEffect(() => {
    if (!wallet) return;

    let cancelled = false;

    const withTimeout = async <T,>(promise: Promise<T>, ms: number): Promise<T> => {
      let timeoutId: ReturnType<typeof setTimeout> | null = null;
      const timeoutPromise = new Promise<T>((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error("timeout")), ms);
      });
      try {
        return (await Promise.race([promise, timeoutPromise])) as T;
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
      }
    };

    const ping = async () => {
      try {
        await withTimeout(checkChain(wallet.rpc, wallet.network), 4500);
        if (cancelled) return;
        setRpcError(null);
      } catch (error) {
        if (cancelled) return;
        const msg = formatRpcError(error);

        setRpcError(msg.startsWith("RPC") ? msg : `RPC error: ${msg}`);
      }
    };

    ping();
    const intervalId = setInterval(ping, 15000);
    return () => {
      cancelled = true;
      clearInterval(intervalId);
    };
  }, [wallet]);

  function lockWallet() {
    // Reload to release the wallet, signing keys and any pending UI state.
    sessionRef.current?.abort();
    silentAccount?.dispose();
    window.location.reload();
  }

  function removeWallet() {
    if (!confirm("Remove the saved wallet for this network? You will need the recovery words and any additional passphrase to restore it.")) return;
    clearStoredWalletSecrets(network);
    lockWallet();
  }

  if (!mnemonic) {
    if (pinGateMode) {
      return (
        <PinDialog
          key={network + pinGateMode}
          network={network}
          mode={pinGateMode}
          error={pinGateError}
          onCancel={() => {
            setPinGateError(null);
            if (pendingMnemonicData) {
              setPendingMnemonicData(null);
              pendingCreatedAtRef.current = null;
              setPinGateMode(null);
            }
          }}
          onReset={pendingMnemonicData ? undefined : removeWallet}
          onSubmit={async pin => {
            setPinGateError(null);
            try {
              if (pendingMnemonicData) {
                if (storedPinMode(network) !== null) {
                  throw new Error("A wallet is already saved on this network. Reload to unlock it.");
                }
                await setMnemonicWithPin(pendingMnemonicData, pin, { persist: pendingPersist, network });
                forgetPrivacyWallet(network);
                newWordsRef.current = pendingCreatedAtRef.current === null ? null : { network, at: pendingCreatedAtRef.current };
                pendingCreatedAtRef.current = null;
              }
              const secret = pendingMnemonicData
                ? splitMnemonicAndPassphrase(pendingMnemonicData)
                : await unlockBackup(pin, network, pinGateMode);
              setMnemonic(secret.mnemonic);
              setPassphrase(secret.passphrase);
              setPendingMnemonicData(null);
              setPinGateMode(null);
            } catch (error) {
              setPinGateError(error instanceof Error ? error.message : "Cannot open the saved wallet.");
            }
          }}
        />
      );
    }

    return (
      <Login
        onLogin={(data) => {
          // Always require PIN setup before unlocking a new mnemonic.
          setNetwork(data.network);
          setPendingMnemonicData(data.mnemonicData);
          setPendingPersist(data.persist);
          pendingCreatedAtRef.current = data.created ? Date.now() : null;
          setPinGateMode("setup");
          setPinGateError(null);
        }}
        onNetworkChange={(net) => setNetwork(net)}
      />
    );
  }

  // Keep the initial splash visible for at least 2 seconds.
  if (!isSplashMinElapsed) {
    return <Loader />;
  }

  // If we don't have a wallet instance yet, render the normal shell locked to Settings.
  if (!wallet) {
    return (
      <>
	        {rpcError && (
	          <div
	            role="status"
	            className="rebel-app__rpc-banner"
	          >
	            {rpcError}
	          </div>
	        )}

        <Navigator
          balance={<></>}
          currentRoute={Routes.SETTINGS}
          setRoute={setCurrentRoute}
          wallet={null}
          navLocked={true}
          hasPassphrase={false}
          network={network}
        />

        <div className="rebel-content-container">
          <div className="rebel-content-container__content">
            <Settings
              wallet={dataWallet}
              lockWallet={lockWallet}
              signOut={removeWallet}
              mnemonic={mnemonic}
              network={network}
              passphrase={passphrase}
            />
          </div>
        </div>

        <Footer />
      </>
    );
  }

  return (
    <>
	      {rpcError && (
	        <div
	          role="status"
	          className="rebel-app__rpc-banner"
	        >
	          {rpcError}
	        </div>
	      )}
      <Navigator
        balance={navLocked ? <></> : <Balance balance={balance} mempool={mempool} wallet={wallet} silentBalance={silentState?.balance} />}
        currentRoute={currentRoute}
        setRoute={setCurrentRoute}
        wallet={wallet}
        navLocked={navLocked}
        hasPassphrase={!!passphrase}
        network={network}
      />

      <PendingTransactions mempool={mempool} baseCurrency={wallet.baseCurrency} />

      <div className="rebel-content-container">
        <div className="rebel-content-container__content">
          <HomePanel
            active={currentRoute === Routes.HOME}
            wallet={wallet}
            assets={assets}
            mempool={mempool}
            balance={balance}
            blockCount={blockCount}
            depinChatAddress={depinChatIdentity?.address ?? null}
            setRoute={setCurrentRoute}
            receiveAddress={receiveAddress}
            silent={silentAccount}
          />
          <PrivacyPanel active={currentRoute === Routes.PRIVACY} wallet={wallet} mnemonic={mnemonic} passphrase={passphrase} />
          {currentRoute === Routes.RECEIVE && (
            <div className="flex flex-col gap-4">
              <ReceiveAddress receiveAddress={receiveAddress} wallet={wallet} />
              {silentAccount && silentState?.canReceive && (
                <SilentPaymentCodeCard account={silentAccount} baseCurrency={wallet.baseCurrency} />
              )}
            </div>
          )}

          <SendPanel
            active={currentRoute === Routes.SEND}
            assets={assets}
            balance={balance}
            mempool={mempool}
            wallet={wallet}
            silent={silentAccount}
          />

          {currentRoute === Routes.ASSET && <Asset wallet={wallet} />}

          {currentRoute === Routes.SWEEP && <Sweep wallet={wallet} />}

          {currentRoute === Routes.HISTORY && (
            <History wallet={wallet} blockCount={blockCount} silentAddresses={silentAddresses} />
          )}

          {currentRoute === Routes.SIGN && (
            <Sign assets={assets} wallet={wallet} />
          )}

          <div
            className={
              currentRoute === Routes.CHAT ? "rebel-app__chat" : "rebel-app__chat rebel-app__chat--hidden"
            }
            aria-hidden={currentRoute !== Routes.CHAT}
          >
            <Chat
              wallet={wallet}
              assets={assets}
              mempool={mempool}
              depinChatIdentity={depinChatIdentity}
              chain={network}
              // The endpoint the wallet is actually talking to: it cannot be
              // recovered from the Wallet instance, so it is passed down.
              rpcUrl={effectiveRpcUrl}
            />
          </div>

          {currentRoute === Routes.IOT && <IoT wallet={wallet} />}

          {currentRoute === Routes.SETTINGS && (
            <Settings
              wallet={dataWallet}
              lockWallet={lockWallet}
              signOut={removeWallet}
              mnemonic={mnemonic}
              network={network}
              passphrase={passphrase}
            />
          )}
        </div>
      </div>

      <Footer />
    </>
  );
}

//Add app to the DOM
const container = document.getElementById("app");
const root = createRoot(container!);
root.render(<App />);

function PinDialog({
  network,
  mode,
  error,
  onCancel,
  onReset,
  onSubmit,
}: {
  network: string;
  mode: "setup" | "unlock";
  error: string | null;
  onCancel: () => void;
  onReset?: () => void;
  onSubmit: (pin: string) => Promise<void>;
}) {
  const [busy, setBusy] = React.useState(false);
  const [pin1, setPin1] = React.useState("");
  const [pin2, setPin2] = React.useState("");
  const [caps, setCaps] = React.useState(false);
  const [showPin, setShowPin] = React.useState(false);
  const minLen = 6;
  const maxLen = 24;

  const title = mode === "setup" ? "Set a PIN" : "Enter your PIN";
  const eyebrow = mode === "setup" ? "First-time setup" : "Wallet locked";
  const description =
    mode === "setup"
      ? `Choose a PIN between ${minLen} and ${maxLen} characters. It will encrypt your recovery words on this device.`
      : `Enter the PIN you set when this wallet was created on this device (${minLen} to ${maxLen} characters).`;
  const canSubmit =
    mode === "unlock"
      ? pin1.length >= minLen && pin1.length <= maxLen
      : pin1.length >= minLen && pin1.length <= maxLen && pin1 === pin2;

  // Detect Caps Lock state robustly
  React.useEffect(() => {
    let lastKnownCaps = false;

    const updateCaps = (e: KeyboardEvent) => {
      if (typeof e.getModifierState !== "function") return;

      let newCaps: boolean;

      if (e.key === "CapsLock") {
        // When the CapsLock key is pressed/released, toggle our known state
        // because getModifierState is unreliable during the CapsLock key event itself
        if (e.type === "keyup") {
          // On keyup of CapsLock, we toggle from our last known state
          newCaps = !lastKnownCaps;
        } else {
          // Ignore keydown of CapsLock - wait for keyup
          return;
        }
      } else {
        // For any other key, getModifierState is reliable
        newCaps = e.getModifierState("CapsLock");
      }

      lastKnownCaps = newCaps;
      setCaps(newCaps);
    };

    window.addEventListener("keydown", updateCaps, true);
    window.addEventListener("keyup", updateCaps, true);

    return () => {
      window.removeEventListener("keydown", updateCaps, true);
      window.removeEventListener("keyup", updateCaps, true);
    };
  }, []);

  return (
    <dialog open className="modal modal-open">
      <div className="neurai-card w-full max-w-md flex flex-col gap-4 row-start-1 col-start-1">
        {/* Brand header — mirrors the Login hero card */}
        <div className="flex items-center gap-3">
          <img
            src={neuraiLogo.href}
            alt="Neurai logo"
            className="w-12 h-12 object-contain"
          />
          <div className="flex flex-col">
            <h2 className="text-2xl font-bold text-primary leading-none m-0">
              Neurai Wallet
            </h2>
            <span className="text-[11px] text-base-content/55 uppercase tracking-widest mt-1">
              {eyebrow}
            </span>
          </div>
          <div className="ml-auto shrink-0 w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center [&_svg]:w-5 [&_svg]:h-5">
            <IconShield />
          </div>
        </div>

        <hr className="border-base-300 m-0" />

        <div>
          <h3 className="neurai-card__title mb-1">{title} · {networkLabel(network)}</h3>
          <p className="text-sm text-base-content/80 m-0">{description}</p>
        </div>

        <form
          autoComplete="off"
          className="flex flex-col gap-3"
          onSubmit={async event => {
            event.preventDefault();
            if (!canSubmit || busy) return;
            setBusy(true);
            setShowPin(false);
            setPin1("");
            setPin2("");
            try { await onSubmit(pin1); } finally { setBusy(false); }
          }}
        >
          <div>
            <label htmlFor="rebel-pin-1" className="neurai-label">
              PIN
            </label>
            <div className="relative">
              <input
                disabled={busy}
                id="rebel-pin-1"
                type={showPin ? "text" : "password"}
                className="neurai-input pr-12"
                value={pin1}
                onChange={(e) => setPin1(e.target.value)}
                autoFocus
                autoComplete="new-password"
                spellCheck={false}
                maxLength={maxLen}
                placeholder={`${minLen} to ${maxLen} characters`}
              />
              <button
                type="button"
                onClick={() => setShowPin((v) => !v)}
                className="neurai-btn--icon absolute top-1/2 right-2 -translate-y-1/2"
                aria-label={showPin ? "Hide PIN" : "Show PIN"}
                tabIndex={-1}
              >
                {showPin ? <IconEyeOff /> : <IconEye />}
              </button>
            </div>
          </div>

          {mode === "setup" && (
            <div>
              <label htmlFor="rebel-pin-2" className="neurai-label">
                Repeat PIN
              </label>
              <input
                disabled={busy}
                id="rebel-pin-2"
                type={showPin ? "text" : "password"}
                className="neurai-input"
                value={pin2}
                onChange={(e) => setPin2(e.target.value)}
                autoComplete="new-password"
                spellCheck={false}
                maxLength={maxLen}
                placeholder="Repeat PIN"
              />
            </div>
          )}

          <div className="flex flex-col gap-1.5 empty:hidden">
            {caps && (
              <p className="neurai-hint--warn m-0">⇪ Caps Lock is ON</p>
            )}
            {mode === "setup" && pin1 && pin2 && pin1 !== pin2 && (
              <p className="rounded-md bg-error/15 px-2 py-1 text-xs font-medium text-error m-0">
                PINs do not match
              </p>
            )}
            {error && (
              <p className="rounded-md bg-error/15 px-2 py-1 text-xs font-medium text-error m-0">
                {error}
              </p>
            )}
          </div>

          <div className="flex gap-2 justify-end mt-2 flex-wrap">
            {onReset && <button
              type="button"
              className="btn btn-ghost text-error mr-auto"
              disabled={busy}
              onClick={onReset}
            >
              Reset wallet
            </button>}
            <button
              type="button"
              className="neurai-btn--secondary"
              disabled={busy}
              onClick={() => {
                setPin1("");
                setPin2("");
                setShowPin(false);
                onCancel();
              }}
            >
              {onReset ? "Clear PIN fields" : "Cancel"}
            </button>
            <button
              type="submit"
              className="neurai-btn--primary"
              disabled={busy || !canSubmit}
            >
              {busy ? "Working…" : mode === "setup" ? "Save PIN" : "Unlock"}
            </button>
          </div>
        </form>

        <p className="neurai-hint m-0 pt-2 border-t border-base-300">
          Keep your recovery words and any additional passphrase backed up separately.
          You will need them to restore a wallet after a reset.
        </p>
      </div>
      <div className="modal-backdrop" />
    </dialog>
  );
}

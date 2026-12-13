import React from "react";
import type { Wallet } from "@neuraiproject/neurai-jswallet";
import { ChainDetails } from "./ChainDetails";
import { RecoveryDialog } from "./RecoveryDialog";
import { managedWss, publicAccessId, saveAccess, serviceAccess, serviceUrl } from "./connection/service";
import { loadRpcConfig, saveRpcConfig } from "./utils/rpcConfig";
import { splitMnemonicAndPassphrase } from "./utils/walletSecrets";
import { networkLabel as getNetworkLabel, isWalletNetwork } from "./networkOptions";

export function Settings({
  signOut,
  lockWallet,
  mnemonic,
  network: activeNetwork,
  passphrase = "",
  wallet = null,
}: {
  signOut?: () => void;
  lockWallet?: () => void;
  mnemonic?: string;
  network?: string;
  passphrase?: string;
  wallet?: Wallet | null;
}) {
  const resolveNetwork = (): string => {
    const stored = localStorage.getItem("wallet_network");
    if (isWalletNetwork(stored)) return stored;
    const params = new URLSearchParams(window.location.search);
    const isTestnetParam = params.get("network") === "xna-test";
    const useLegacy = localStorage.getItem("derivation_type") === "legacy";
    if (isTestnetParam) return useLegacy ? "xna-legacy-test" : "xna-test";
    return useLegacy ? "xna-legacy" : "xna";
  };

  const network = activeNetwork ?? resolveNetwork();

  const networkLabel = getNetworkLabel(network);

  const [token, setToken] = React.useState("");
  const accessAvailable = managedWss || !!serviceAccess(network);
  const [rpcUrl, setRpcUrl] = React.useState("");
  const [rpcUsername, setRpcUsername] = React.useState("");
  const [rpcPassword, setRpcPassword] = React.useState("");
  const [useCustomRPC, setUseCustomRPC] = React.useState(false);
  const [saveSuccess, setSaveSuccess] = React.useState(false);
  const [recoveryOpen, setRecoveryOpen] = React.useState(false);
  const closeRecovery = React.useCallback(() => setRecoveryOpen(false), []);

  const [connectionError, setConnectionError] = React.useState("");
  React.useEffect(() => {
    try {
      const config = loadRpcConfig();
      if (!config) return;
      setRpcUrl(config.url);
      setRpcUsername(config.username);
      setRpcPassword(config.password);
      setUseCustomRPC(true);
    } catch (error) {
      setUseCustomRPC(true);
      setConnectionError(error instanceof Error ? error.message : "Cannot read RPC settings.");
    }
  }, []);

  const handleSave = (custom: boolean, reset = false) => {
    try {
      if (!custom && !reset && !accessAvailable && !token.trim()) {
        throw new Error("Enter a WSS access token or select a custom RPC server.");
      }
      if (!managedWss && !custom && (reset || token.trim())) {
        saveAccess(network, reset ? "" : token);
      }
      setToken("");
      saveRpcConfig(custom ? { url: rpcUrl, username: rpcUsername.trim(), password: rpcPassword } : null);
      if (!custom) {
        setRpcUrl("");
        setRpcUsername("");
        setRpcPassword("");
        setUseCustomRPC(false);
      }
      setConnectionError("");
      setSaveSuccess(true);
      if (mnemonic && confirm("Connection saved. Reload now to apply it?")) window.location.reload();
    } catch (error) {
      setSaveSuccess(false);
      setConnectionError(error instanceof Error ? error.message : "Cannot save RPC settings.");
    }
  };

  const handleReset = () => {
    const message = managedWss ? "Restore the managed WSS connection?"
      : "Restore WSS and clear the access token for this network in this tab?";
    if (confirm(message)) handleSave(false, true);
  };

  const { mnemonic: mnemonicOnly, passphrase: embeddedPassphrase } = splitMnemonicAndPassphrase(mnemonic ?? "");
  const walletPassphrase = passphrase || embeddedPassphrase;
  const hasPassphrase = !!walletPassphrase;
  const canSignOut = typeof signOut === "function";
  const canViewMnemonic = !!mnemonicOnly;
  const showWalletSection = canSignOut || canViewMnemonic;

  return (
    <div className="neurai-stack min-w-0">
      <div>
        <h2 className="text-xl font-bold m-0">Settings</h2>
        <p className="neurai-hint mt-1 mb-0">Manage your connection and wallet recovery.</p>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] gap-5 items-stretch">
          <section className="neurai-card neurai-stack min-w-0 h-full" aria-labelledby="settings-network-title">
            <h3 id="settings-network-title" className="neurai-card__title">Network</h3>
            <div className="rounded-xl border border-base-300 bg-base-100 p-4">
              <p className="neurai-eyebrow mb-2">Current network</p>
              <p className="font-semibold m-0">{networkLabel}</p>
            </div>
            <ChainDetails wallet={wallet} network={network} />
            <p className="text-sm text-base-content/70 mt-auto mb-0">To switch networks, sign out and choose another on the login screen. Each network keeps its own protected recovery words in this browser.</p>
          </section>


        <div className="neurai-stack min-w-0">
        <section className="neurai-card neurai-stack min-w-0" aria-labelledby="settings-rpc-title">
          <div>
            <h3 id="settings-rpc-title" className="neurai-card__title">Wallet connection</h3>
            <p className="neurai-hint mb-0">Use live WebSocket updates or connect to a custom RPC server.</p>
          </div>
          <form onSubmit={event => { event.preventDefault(); handleSave(useCustomRPC); }} className="neurai-stack">
            <label className="flex items-center justify-between gap-4 rounded-xl border border-base-300 p-4 cursor-pointer">
              <span className="text-sm font-medium">Use custom RPC server</span>
              <input type="checkbox" checked={useCustomRPC} onChange={event => setUseCustomRPC(event.target.checked)} className="toggle toggle-primary toggle-sm shrink-0" />
            </label>
            {useCustomRPC ? <>
              <div>
                <label htmlFor="rpcUrl" className="neurai-label">RPC URL</label>
                <input id="rpcUrl" type="url" className="neurai-input" placeholder="https://your-rpc-server.com/rpc" value={rpcUrl} onChange={event => setRpcUrl(event.target.value)} required />
                <p className="neurai-hint mb-0">Keep secrets out of the endpoint path. Connections with a username, password or URL query are saved only for this tab.</p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="rpcUsername" className="neurai-label">Username <span className="font-normal opacity-60">(optional)</span></label>
                  <input id="rpcUsername" className="neurai-input" autoComplete="off" value={rpcUsername} onChange={event => setRpcUsername(event.target.value)} />
                </div>
                <div>
                  <label htmlFor="rpcPassword" className="neurai-label">Password <span className="font-normal opacity-60">(optional)</span></label>
                  <input id="rpcPassword" type="password" className="neurai-input" autoComplete="off" value={rpcPassword} onChange={event => setRpcPassword(event.target.value)} />
                </div>
              </div>
            </> : <div className="rounded-xl border border-base-300 bg-base-100 p-4 min-w-0">
              <p className="neurai-eyebrow mb-2">{managedWss ? "Wallet gateway" : "Secure WebSocket"} · {networkLabel}</p>
              <p className="font-mono text-sm break-all m-0">{serviceUrl(network)}</p>
              {managedWss ? (
                <p className="neurai-hint mb-0">This server manages the WebSocket connection. No access token is required here.</p>
              ) : <>
                <label className="neurai-label mt-3" htmlFor="wssToken">WSS access token</label>
                <input id="wssToken" type="password" className="neurai-input" autoComplete="off" spellCheck={false}
                  placeholder={accessAvailable ? "Configured · leave blank to keep" : "Enter the service token"}
                  value={token} onChange={event => setToken(event.target.value)} />
                <p className="neurai-hint mb-0">Tokens entered here stay in this tab for this network.
                  {publicAccessId(network) ? " This build includes a public client ID." : ""}
                </p>
              </>}
            </div>}
            {useCustomRPC && <p className="text-sm text-base-content/70 m-0">Use HTTPS or a local HTTP node. Custom RPC replaces WSS until you restore the default connection.</p>}
            <div className="flex flex-col sm:flex-row gap-2 border-t border-base-300 pt-4">
              <button type="submit" className="neurai-btn--primary">Save connection</button>
              <button type="button" className="neurai-btn--secondary" onClick={handleReset}>Restore defaults</button>
            </div>
            {connectionError && <p role="alert" className="text-error">{connectionError}</p>}
            {saveSuccess && <p role="status" className="rounded-xl bg-success/10 text-success px-3 py-2 text-sm m-0">Connection settings saved.{mnemonic ? " Reload to apply changes." : ""}</p>}
          </form>
        </section>
          {showWalletSection && <section className="neurai-card neurai-stack min-w-0 flex-1" aria-labelledby="settings-wallet-title">
            <h3 id="settings-wallet-title" className="neurai-card__title">Wallet & recovery</h3>
            {canViewMnemonic && <>
              <p className="text-sm text-base-content/70 m-0">Your wallet PIN is required each time you view your recovery words.</p>
              {hasPassphrase && <p className="neurai-hint m-0">This wallet also uses an additional passphrase. It is required together with your recovery words to restore this wallet. It will not be shown here.</p>}
              <button type="button" className="neurai-btn--secondary w-full" onClick={() => setRecoveryOpen(true)}>
                View recovery words
              </button>
            </>}
            {lockWallet && <button type="button" className="neurai-btn--primary w-full" onClick={lockWallet}>
              Lock wallet
            </button>}
            {canSignOut && <div className={canViewMnemonic ? "border-t border-base-300 pt-4" : ""}>
              <button type="button" className="neurai-btn--secondary w-full" onClick={signOut}>Sign out and remove saved wallet</button>
            </div>}
          </section>}
        </div>
      </div>
      {recoveryOpen && <RecoveryDialog key={network} network={network} mnemonic={mnemonicOnly} passphrase={walletPassphrase}
        onClose={closeRecovery} />}
    </div>
  );
}

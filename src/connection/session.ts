import NeuraiWallet, { type Wallet } from "@neuraiproject/neurai-jswallet";
import { isTestnetChain } from "../buildTarget";
import type { RpcConfig } from "../utils/rpcConfig";
import { guardWalletRpc, preflightMainnet } from "../utils/walletRpc";
import { managedWss, serviceAccess, serviceUrl, validAccess } from "./service";
import { WalletSocket } from "./wss";

type Options = {
  network: Wallet["network"];
  mnemonic: string;
  passphrase: string;
  minAmountOfAddresses: number;
};

export type Connection = {
  wallet: Wallet;
  url: string;
  push: boolean;
  mempoolInterval?: number;
};

type Callbacks = {
  ready: (connection: Connection) => void;
  changed: () => void;
  failed: (error: unknown) => void;
};

// jswallet 0.19 creates its HTTP transport inside init. Derive locally first,
// then perform its 20-position gap check over WSS, including change addresses.
// Only expand when the last batch has history. Never truncate an active gap.
export async function deriveWallet(options: Options, rpc: Wallet["rpc"], active: () => boolean) {
  let minAmountOfAddresses = options.minAmountOfAddresses;
  while (active()) {
    const wallet = await NeuraiWallet.createInstance({ ...options, minAmountOfAddresses, offlineMode: true });
    wallet.rpc = guardWalletRpc(rpc, options.network, active);
    wallet.offlineMode = false;
    const addresses = wallet.getAddresses();
    const branches = addresses.length / wallet.addressPosition;
    if (branches !== 1 && branches !== 2) throw new Error("Unexpected wallet derivation.");
    if (!await wallet.hasHistory(addresses.slice(-20 * branches))) return wallet;
    // A faulty address index must not drive endless rederivation.
    if (wallet.addressPosition >= 10_000) throw new Error("Wallet discovery exceeded the address limit.");
    minAmountOfAddresses = wallet.addressPosition;
  }
  throw new Error("Wallet session ended.");
}

export function startSession(options: Options, config: RpcConfig | null, signal: AbortSignal, callbacks: Callbacks) {
  const { network } = options;
  // Pin both the transport and endpoint until an explicit reload.
  const token = config ? "" : serviceAccess(network);
  let stopAttempt: (() => void) | undefined;
  let retry: ReturnType<typeof setTimeout>;
  let failures = 0;
  signal.addEventListener("abort", () => {
    clearTimeout(retry);
    stopAttempt?.();
  }, { once: true });

  async function connect() {
    if (signal.aborted) return;
    let stopped = false;
    let socket: WalletSocket | undefined;
    let refresh: ReturnType<typeof setInterval> | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const active = () => !stopped && !signal.aborted;
    function stop() {
      stopped = true;
      clearTimeout(timeout);
      clearInterval(refresh);
      socket?.close();
    }
    stopAttempt = stop;
    function failed(error: unknown) {
      if (!active()) return;
      stop();
      callbacks.failed(error);
      if (!signal.aborted && (config || managedWss || validAccess(token))) {
        const delay = Math.min(30_000, 1000 * 2 ** failures++);
        retry = setTimeout(connect, delay);
      }
    }

    try {
      if (config) {
        timeout = setTimeout(() => failed(new Error("RPC connection timed out.")), 20_000);
        if (!isTestnetChain(network)) await preflightMainnet(config);
        if (!active()) return;
        const wallet = await NeuraiWallet.createInstance({
          ...options, rpc_url: config.url, rpc_username: config.username, rpc_password: config.password,
        });
        if (!active()) return;
        clearTimeout(timeout);
        wallet.rpc = guardWalletRpc(wallet.rpc, network, active);
        callbacks.ready({wallet, url: config.url, push: false, mempoolInterval: 10_000});
        return;
      }

      socket = new WalletSocket(network, { disconnected: failed, changed: callbacks.changed });
      await socket.connect(token);
      const wallet = await deriveWallet(options, socket.rpc, active);
      if (!active()) return;
      callbacks.ready({
        wallet, url: serviceUrl(network), push: true,
        // wss/2 servers may provide only native XNA mempool notifications.
        mempoolInterval: socket.needsMempoolRefresh ? 60_000 : undefined,
      });
      const complete = await socket.subscribe(wallet.getAddresses());
      if (!active()) return;
      failures = 0;
      // Reconcile changes between discovery and the last subscription.
      callbacks.changed();
      if (!complete) refresh = setInterval(callbacks.changed, 30_000);
    } catch (error) {
      failed(error);
    }
  }

  void connect();
}

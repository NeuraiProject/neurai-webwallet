import type { Wallet } from "@neuraiproject/neurai-jswallet";
import {
  assertNoDuplicateJsonKeys, MAINNET_GENESIS_HASH, TESTNET_GENESIS_HASH, parseRpcJson, stringifyRpcJson,
} from "@neuraiproject/neurai-rpc";
import { isTestnetChain } from "../buildTarget";
import { checkChain } from "../utils/walletRpc";
import { managedWss, serviceUrl, validAccess } from "./service";

const depin = new Map(Object.entries({
  depingetancestorrecipients: "ancestor_recipients", depingetmsginfo: "msg_info",
  depinpoolstats: "pool_stats", depinmcpstatus: "mcp_status", depinchallenge: "challenge",
  depinreceivemsg: "receive_msg", depinreceiveseq: "receive_seq", depinsubmitmsg: "submit_msg",
  depinlistsections: "sections", depinclearmsg: "clear_msg", depingetkemkeys: "kem_keys",
}));

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type Hello = {
  protocol: string; network: string; genesis_hash: string; syncing: boolean;
  exact_amounts: boolean; amounts: string; asset_mempool: boolean;
  wallet_rpc?: { methods: string[]; amounts: string; numeric_encoding: string };
};

function nodeError(error: { code?: number; node_code?: number; message?: string; data?: unknown }) {
  const message = typeof error.message === "string" ? error.message.slice(0, 500) : "Wallet service error";
  return Object.assign(new Error(message), { code: error.node_code ?? error.code, data: error.data });
}

type Handlers = {
  disconnected: (error: Error) => void;
  changed: () => void;
};

// A connection belongs to exactly one handshake. Never queue requests across
// reconnects: even a lost reply can mean a transaction was already accepted.
export class WalletSocket {
  private socket?: WebSocket;
  private closed = false;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private methods = new Set<string>();
  private heartbeat?: ReturnType<typeof setInterval>;
  private handshakeTimer?: ReturnType<typeof setTimeout>;
  private opening?: (error: Error) => void;
  private watched = new Set<string>();
  private refreshTimer?: ReturnType<typeof setTimeout>;
  private authenticated = false;
  private assetMempool = false;

  constructor(private network: string, private handlers: Handlers) {}

  async connect(token: string) {
    if (this.closed || this.socket) throw new Error("Wallet service session already used.");
    if (!managedWss && !validAccess(token)) throw new Error("Enter the WSS access token for this network in Settings or select a custom RPC.");
    const failure = new Error(managedWss
      ? "Wallet gateway unavailable. Reconnecting…"
      : "Cannot connect to WSS. Check the service and access token in Settings.");
    try {
      const socket = this.socket = new WebSocket(serviceUrl(this.network), managedWss ? ["wss"] : ["wss", "auth." + token]);
      await new Promise<void>((resolve, reject) => {
        this.opening = reject;
        this.handshakeTimer = setTimeout(() => this.fail(failure), 12_000);
        socket.onopen = () => {
          if (this.closed) return;
          clearTimeout(this.handshakeTimer);
          this.opening = undefined;
          if (socket.protocol !== "wss") reject(failure);
          else resolve();
        };
        socket.onerror = socket.onclose = () => this.fail(this.authenticated
          ? new Error("Wallet service disconnected.") : failure);
        socket.onmessage = event => this.receive(event.data);
      });
      const test = isTestnetChain(this.network);
      const network = test ? "testnet" : "mainnet";
      const hello = await this.request("hello", { protocol: "wss/2", network, client: "neurai-webwallet" }) as Hello;
      if (hello?.network !== network || hello.genesis_hash !== (test ? TESTNET_GENESIS_HASH : MAINNET_GENESIS_HASH)) {
        throw new Error("Unexpected WSS network or genesis block.");
      }
      const capability = hello.wallet_rpc;
      if (hello.protocol !== "wss/2" || hello.exact_amounts !== true || hello.amounts !== "string-sats" ||
          capability?.amounts !== "rpc-native-units" || capability.numeric_encoding !== "safe-number-or-string" ||
          !Array.isArray(capability.methods)) throw new Error("WSS service lacks exact wallet RPC support.");
      if (hello.syncing !== false) throw new Error("Wallet service is synchronizing.");
      this.methods = new Set(capability.methods);
      for (const name of ["getblockhash", "getblockcount", "getblockchaininfo", "getaddressbalance",
        "getaddressdeltas", "getaddressutxos", "getaddressmempool", "getrawtransaction", "validateaddress"]) {
        if (!this.methods.has(name)) throw new Error("WSS service is missing " + name);
      }
      this.assetMempool = hello.asset_mempool === true;
      await checkChain((method, params) => this.request("rpc.call", {method, params}), this.network);
      if (this.closed) throw failure;
      this.authenticated = true;
      this.heartbeat = setInterval(() => {
        void this.request("ping", {}, 10_000).then(pong => {
          if (pong !== "pong") this.fail(failure);
        }).catch(() => this.fail(new Error("WSS keepalive timed out.")));
      }, 30_000);
    } catch (error) {
      this.close();
      // A WebSocket constructor error may include the supplied subprotocol.
      throw !this.socket || error instanceof DOMException ? failure : error;
    }
  }

  readonly rpc: Wallet["rpc"] = async (method, params = []) => {
    if (!this.authenticated || this.closed) throw new Error("WSS session is not ready.");
    if (method === "sendrawtransaction") {
      if (params.length !== 1 || typeof params[0] !== "string" || !params[0]) {
        throw new Error("WSS broadcast requires one signed transaction.");
      }
      const result = await this.request("tx.broadcast", {rawtx: params[0]}) as {txid: string};
      return result?.txid;
    }
    const alias = depin.get(method);
    if (alias) return this.request("depin." + alias, {args: params});
    if (!this.methods.has(method)) throw new Error("RPC method unavailable on this WSS service: " + method);
    const result = await this.request("rpc.call", {method, params});
    // A newer node behind an older relay can advertise a range RPC the
    // relay cannot forward. Let the SDK replay full blocks in that case.
    if (method === "getseldonstate" && !this.methods.has("getseldonupdates") &&
        result && typeof result === "object" && "updates_max_blocks" in result) {
      const { updates_max_blocks, ...state } = result;
      return state;
    }
    return result;
  };

  // Large wallets can exceed server quotas. In that case the caller still
  // refreshes every address via rpc.call on this same verified socket.
  async subscribe(addresses: string[]) {
    if (!this.authenticated || this.closed) throw new Error("WSS session is not ready.");
    const unique = [...new Set(addresses)];
    for (let i = 0; i < unique.length; i += 40) {
      const batch = unique.slice(i, i + 40);
      batch.forEach(address => this.watched.add(address));
      try {
        const response = await this.request("address.subscribe.bulk", {addresses: batch, assets: true}, 60_000) as {
          results: {address: string; error?: unknown}[];
        };
        if (!Array.isArray(response?.results) ||
            !batch.every(address => response.results.some(row => row?.address === address && !row.error))) return false;
      } catch (error) {
        if (this.closed) throw error;
        return false;
      }
    }
    return true;
  }

  get needsMempoolRefresh() { return !this.assetMempool; }

  private request(method: string, params: object, timeout = 30_000): Promise<unknown> {
    const socket = this.socket;
    if (this.closed || socket?.readyState !== WebSocket.OPEN) return Promise.reject(new Error("WSS connection closed."));
    const id = this.nextId++;
    const payload = stringifyRpcJson({id, method, params});
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(method === "tx.broadcast"
          ? "Broadcast unconfirmed. Check transaction history before retrying." : "WSS request timeout."));
      }, timeout);
      this.pending.set(id, {resolve, reject, timer});
      try { socket.send(payload); }
      catch { this.fail(new Error("WSS send failed.")); }
    });
  }

  private receive(data: unknown) {
    if (this.closed) return;
    try {
      if (typeof data !== "string") throw new Error();
      assertNoDuplicateJsonKeys(data);
      const message = parseRpcJson(data);
      if (message.id == null) {
        if (this.authenticated || message.method === "node.syncing") this.event(message.method, message.params);
        return;
      }
      const request = this.pending.get(message.id);
      if (!request) return;
      this.pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.error) request.reject(nodeError(message.error));
      else if ("result" in message) request.resolve(message.result);
      else request.reject(new Error("Invalid WSS response."));
    } catch {
      this.fail(new Error("Malformed wallet service message."));
    }
  }

  private event(method: string, params: {address?: string; stale?: boolean} | undefined) {
    if (method === "node.syncing") return this.fail(new Error("Wallet service is synchronizing."));
    if (method === "address.changed" || method === "address.sync_status") {
      if (!params?.address || !this.watched.has(params.address)) return;
      if (method === "address.sync_status" && params.stale) {
        return this.fail(new Error("Wallet address updates are stale."));
      }
    } else if (!["chain.tip", "chain.reorg", "node.synced"].includes(method)) return;
    if (!this.refreshTimer) this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      this.handlers.changed();
    }, 250);
  }

  private fail(error: Error) {
    if (this.closed) return;
    this.close();
    if (this.authenticated) this.handlers.disconnected(error);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.handshakeTimer);
    clearTimeout(this.refreshTimer);
    clearInterval(this.heartbeat);
    const error = new Error("WSS connection closed. Check pending transactions before retrying.");
    this.opening?.(error);
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    this.pending.clear();
    // onclose also runs this cleanup after a remote disconnect.
    if (this.socket && this.socket.readyState < WebSocket.CLOSING) this.socket.close();
  }
}

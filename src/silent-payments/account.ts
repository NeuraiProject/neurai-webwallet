/**
 * The silent payments of the open wallet: its payment code, the payments
 * found to it and the coins they left (ECDSA testnet wallets), and two-step
 * payments to other codes that are not complete yet (Legacy and PQ testnet
 * wallets). One instance per wallet instance; screens read it through
 * useSilentPayments.
 */
import type { Wallet } from "@neuraiproject/neurai-jswallet";
import { deriveKeysFromMnemonic, type SilentPaymentKeys } from "@neuraiproject/neurai-silent-payments";
import type { CoinUtxo } from "../coinControlWallet";
import { satoshisToDecimal, toRawInteger } from "../exactAmounts";
import { formatRpcError } from "../utils/rpcError";
import { chainedSendState, type ChainedSend, type ChainedSendState, type ChainedSendWallet } from "./chainedSends";
import { canReceiveSilentPayments } from "./network";
import {
  emptySilentRecord,
  loadSilentRecord,
  recordKey,
  saveSilentRecord,
  hasSilentRecord,
  type ReceivedSilentPayment,
  type SilentRecord,
  type StorageLike,
} from "./record";
import { loadSilentCoins, scanSilentPayments, type Rpc } from "./scan";

export interface SilentPaymentsState {
  /** The wallet receives silent payments (it has a code). */
  canReceive: boolean;
  /** Own payment code, once derived; null for wallets without one. */
  code: string | null;
  payments: ReceivedSilentPayment[];
  /** Unspent coins on the payment addresses, largest first. */
  coins: CoinUtxo[];
  /** Sum of `coins`, decimal XNA. */
  balance: string;
  /** Two-step payments recorded and not seen complete yet. */
  chained: ChainedSend[];
  /** Last index block read; null before the first scan. */
  scannedHeight: number | null;
  /** The index's tip when it last answered. */
  tipHeight: number | null;
  scanning: boolean;
  /** The node lacks part of the index: payments there may be missing. */
  incomplete: boolean;
  error: string | null;
}

type Options = {
  /** Words made here: their first scan starts at the tip. */
  startAtTip?: boolean;
  storage?: StorageLike;
};

export class SilentPaymentAccount implements ChainedSendWallet {
  readonly wallet: Wallet;
  readonly network: string;
  private readonly startAtTip: boolean;
  private readonly storage: StorageLike | undefined;
  private state: SilentPaymentsState;
  private readonly listeners = new Set<() => void>();
  private keysCache: SilentPaymentKeys | null = null;
  private keyPromise: Promise<CryptoKey> | null = null;
  private record: SilentRecord | null = null;
  private loading: Promise<SilentRecord> | null = null;
  private writes: Promise<void> = Promise.resolve();
  private syncing: Promise<void> | null = null;
  private disposed = false;

  constructor(wallet: Wallet, options: Options = {}) {
    this.wallet = wallet;
    this.network = wallet.network;
    this.startAtTip = options.startAtTip === true;
    this.storage = options.storage;
    const canReceive = canReceiveSilentPayments(wallet.network);
    this.state = {
      canReceive,
      code: null,
      payments: [],
      coins: [],
      balance: "0",
      chained: [],
      scannedHeight: null,
      tipHeight: null,
      scanning: false,
      incomplete: false,
      error: null,
    };
  }

  getState = (): SilentPaymentsState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private publish(change: Partial<SilentPaymentsState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...change };
    this.listeners.forEach((listener) => listener());
  }

  /** Stops this instance: nothing it still has in flight is published or written. */
  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
  }

  private rpc: Rpc = (method, params) => this.wallet.rpc(method, params as never[]);

  /**
   * NIP-047 keys of the wallet's words and passphrase (`m/352'`): the identity
   * the node's ECDSA wallet has for the same seed. PBKDF2 runs on the main
   * thread, so they are derived once.
   */
  keys(): SilentPaymentKeys {
    if (!this.keysCache) {
      if (!this.wallet._mnemonic) throw new Error("Silent payments need a wallet with recovery words.");
      this.keysCache = deriveKeysFromMnemonic(this.wallet._mnemonic, this.wallet._passphrase ?? "", "test");
    }
    return this.keysCache;
  }

  private cryptoKey(): Promise<CryptoKey> {
    if (!this.keyPromise) this.keyPromise = recordKey(this.keys().scanPrivateKey);
    return this.keyPromise;
  }

  /** The record of these words, read once; a new one when there is none (or it is of other words). */
  private ensureRecord(): Promise<SilentRecord> {
    if (this.record) return Promise.resolve(this.record);
    if (!this.loading) {
      this.loading = (async () => {
        const keys = this.keys();
        const stored = await loadSilentRecord(this.network, await this.cryptoKey(), keys.code, this.storage);
        const record = stored ?? emptySilentRecord(keys.code, this.startAtTip);
        this.record = record;
        this.publish({
          code: this.state.canReceive ? keys.code : null,
          payments: record.payments,
          chained: record.chained,
          scannedHeight: record.scan?.height ?? null,
        });
        return record;
      })();
      this.loading.catch(() => {
        this.loading = null;
      });
    }
    return this.loading;
  }

  /** Applies `update` to the record and writes it; rejects when it could not be written. Writes run one at a time. */
  private persist(update: (record: SilentRecord) => SilentRecord): Promise<void> {
    const run = this.writes.then(async () => {
      if (this.disposed) throw new Error("The wallet was closed.");
      const next = update(await this.ensureRecord());
      await saveSilentRecord(this.network, await this.cryptoKey(), next, this.storage, () => !this.disposed);
      this.record = next;
      this.publish({ payments: next.payments, chained: next.chained, scannedHeight: next.scan?.height ?? null });
    });
    this.writes = run.catch(() => {});
    return run;
  }

  /**
   * Brings everything up to date: the record, then (wallets with a code) the
   * payments in new blocks and the coins, and the two-step payments the
   * network shows complete. Never rejects: a failure is kept in `error` and
   * the next call tries again. Concurrent callers share the work.
   */
  refresh(): Promise<void> {
    if (!this.syncing) {
      this.syncing = this.refreshNow().finally(() => {
        this.syncing = null;
      });
    }
    return this.syncing;
  }

  private async refreshNow(): Promise<void> {
    // Without a code and without a record there is nothing to bring up to date,
    // and nothing that needs the words derived.
    if (!this.state.canReceive && !this.record && !hasSilentRecord(this.network, this.storage)) return;
    this.publish({ scanning: this.state.canReceive, error: null });
    try {
      const record = await this.ensureRecord();
      if (this.state.canReceive) {
        const result = await scanSilentPayments(
          this.rpc,
          this.keys(),
          "test",
          { scan: record.scan, fromTip: record.fromTip, payments: record.payments },
          async (progress) => {
            this.publish({ tipHeight: progress.tipHeight, incomplete: progress.incomplete });
            await this.persist((r) => ({ ...r, scan: progress.scan, payments: progress.payments }));
          },
          () => !this.disposed,
        );
        if (!result) return;
        await this.refreshCoins();
      }
      await this.reconcileChainedSends();
    } catch (error) {
      this.publish({ error: formatRpcError(error) });
    } finally {
      this.publish({ scanning: false });
    }
  }

  /** Reads the coins of the payment addresses again. */
  async refreshCoins(): Promise<CoinUtxo[]> {
    const record = await this.ensureRecord();
    const coins = await loadSilentCoins(this.rpc, record.payments);
    const total = coins.reduce((sum, c) => sum + toRawInteger(c.satoshis), 0n);
    this.publish({ coins, balance: satoshisToDecimal(total) });
    return coins;
  }

  // ---- Two-step payments ----------------------------------------------------

  recordChainedSend(send: ChainedSend): Promise<void> {
    return this.persist((r) =>
      r.chained.some((s) => s.firstTxid === send.firstTxid) ? r : { ...r, chained: [...r.chained, send] },
    );
  }

  forgetChainedSend(firstTxid: string): Promise<void> {
    return this.persist((r) => ({ ...r, chained: r.chained.filter((s) => s.firstTxid !== firstTxid) }));
  }

  broadcast(rawHex: string): Promise<string> {
    return this.wallet.sendRawTransaction(rawHex);
  }

  /**
   * What the network has seen of each recorded payment, from its bridge
   * address (history and mempool): both transactions touch that address, and
   * it is not one the wallet itself watches.
   */
  async chainedSendStates(): Promise<Map<string, ChainedSendState>> {
    const states = new Map<string, ChainedSendState>();
    for (const send of this.record?.chained ?? []) {
      const addresses = [send.bridge];
      const [history, mempool] = (await Promise.all([
        this.rpc("getaddressdeltas", [{ addresses, assetName: "" }]),
        this.rpc("getaddressmempool", [{ addresses }]),
      ])) as [{ txid: string }[] | null, { txid: string }[] | null];
      const txids = new Set<string>([...(history ?? []).map((d) => d.txid), ...(mempool ?? []).map((m) => m.txid)]);
      states.set(send.firstTxid, chainedSendState(send, txids));
    }
    return states;
  }

  /** Forgets the payments the network shows complete. */
  private async reconcileChainedSends(): Promise<void> {
    if (!this.record || this.record.chained.length === 0) return;
    const states = await this.chainedSendStates();
    for (const [firstTxid, state] of states) if (state === "done") await this.forgetChainedSend(firstTxid);
  }
}

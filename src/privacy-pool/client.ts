import type { Wallet } from "@neuraiproject/neurai-jswallet";
import { PROFILE, TESTNET, type LocalWallet } from "@neuraiproject/neurai-privacy";
import { deriveRecordKey } from "../utils/encryptedRecord";
import { createSeldonWorker, fetchSeldonWasm } from "./workerFactory";
import { publicHistory } from "./publicHistory";
import { supportsSeldon } from "./walletNetwork";

type Methods = Omit<LocalWallet, "sync" | "close"> & {
  sync(): ReturnType<LocalWallet["sync"]>;
};

export type SeldonCall = <M extends keyof Methods>(
  method: M, ...args: Parameters<Methods[M]>
) => Promise<Awaited<ReturnType<Methods[M]>>>;

const hash = (v: unknown) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const height = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0;

// The worker only needs these public reads. In particular there is no route
// from a worker message to node wallet, disclosure or broadcast RPCs.
export function isChainRead(method: string, args: unknown[]) {
  if (!Array.isArray(args)) return false;
  const [a, b] = args;
  switch (method) {
    case "getblockchaininfo":
    case "getbestblockhash": return args.length === 0;
    case "getblockhash": return args.length === 1 && height(a);
    case "getseldonstate": return args.length === 1 && a === PROFILE;
    case "getseldonupdates": return args.length === 2 && height(a) && height(b)
      && Number(b) >= Number(a) && Number(b) - Number(a) < 4096;
    case "getblock": return args.length === 2 && hash(a) && b === 2;
    case "getrawtransaction": return args.length === 2 && hash(a) && b === false;
    default: return false;
  }
}

const errors: Partial<Record<keyof Methods | "open", string>> = {
  open: "Cannot open the local Seldon engine. Check WebAssembly and Web Crypto support.",
  sync: "Cannot verify the Seldon history. Check the testnet node, activation and indexes, then sync again.",
  send: "Cannot prepare this payment. Check the address and available notes.",
  withdraw: "Withdrawal requires a single confirmed note equal to the amount plus the fee.",
  paymentProof: "No confirmed private transfer from this account matches the transaction ID.",
};

// The packaged worker serializes its operations. Keep at most one in flight
// so a cancelled scan or proof can never enqueue another operation.
export async function openSeldon(wallet: Wallet, accounts: number, signal: AbortSignal,
  progress?: (height: number, target: number) => void) {
  if (!supportsSeldon(wallet.network)) throw new Error("Seldon requires testnet.");
  const wasm = await fetchSeldonWasm(signal);
  signal.throwIfAborted();
  const worker = createSeldonWorker();
  const history = publicHistory((method, args) => wallet.rpc(method, args), signal);
  let target = 0;
  let nextId = 0;
  let closed = false;
  let pending: {
    id: number;
    method: keyof Methods | "open";
    resolve(result: unknown): void;
    reject(error: Error): void;
  } | undefined;

  function close() {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    if (pending) {
      pending.reject(new Error("Private wallet closed."));
      pending = undefined;
      worker.terminate();
    } else {
      // The SDK wipes the seed and WASM memory and closes its own port.
      worker.postMessage({ id: ++nextId, method: "close" });
    }
  }
  signal.addEventListener("abort", close, { once: true });
  worker.onerror = worker.onmessageerror = () => {
    close();
    worker.terminate();
  };
  worker.onmessage = async ({ data }) => {
    if (closed || !pending) return;
    const { request, method, params, id, result, error } = data;
    if (request !== undefined) {
      if (pending.method !== "sync" || !isChainRead(method, params)) return close();
      try {
        const reply = await history.read(method, params);
        if (closed) return;
        const block = reply as { height?: number; endheight?: number };
        if (method === "getseldonstate") target = block.height ?? 0;
        if (method === "getseldonupdates" || method === "getblock") {
          const current = block.endheight ?? block.height;
          if (current && target && (method === "getseldonupdates" || current % 20 === 0 || current === target)) {
            progress?.(current, target);
          }
        }
        worker.postMessage({ request, result: reply });
      } catch {
        if (!closed) worker.postMessage({ request, error: true });
      }
      return;
    }
    if (pending.id !== id) return;
    const job = pending;
    pending = undefined;
    if (error) job.reject(new Error(errors[job.method] ?? "Seldon operation failed."));
    else job.resolve(result);
  };

  function post<T>(method: keyof Methods | "open", args: unknown[], transfer: Transferable[] = []) {
    return new Promise<T>((resolve, reject) => {
      if (closed || pending) throw new Error("Private wallet is closed or busy.");
      const id = ++nextId;
      pending = { id, method, resolve: result => resolve(result as T), reject };
      worker.postMessage({ id, method, args }, transfer);
    });
  }

  try {
    const key = await wallet.openSeldon({
      async createLocalWallet(options) {
        if (options.genesis !== TESTNET) throw new Error("Unexpected Seldon network.");
        const key = await deriveRecordKey(options.seed, "seldon/pending/v1");
        signal.throwIfAborted();
        // jswallet wipes its own temporary seed after this callback. Transfer
        // a distinct buffer so that wipe never operates on detached memory.
        const seed = new Uint8Array(options.seed);
        await post("open", [{ ...options, seed }], [seed.buffer, wasm]);
        return key;
      },
    }, { wasm, accounts });
    const call: SeldonCall = (method, ...args) => method === "sync"
      ? history.replay(() => post(method, args)) : post(method, args);
    return { call, key };
  } catch (error) {
    close();
    throw error;
  }
}

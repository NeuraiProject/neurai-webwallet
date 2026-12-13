/**
 * Trusting the DePIN pool's key.
 *
 * Under RPC 6 and 7 the node answers `depingetmsginfo` with a body signed by the pool
 * key and bound to our request. The catch is that, on first contact, the key
 * used to verify that signature travels INSIDE the reply being verified, so
 * verifying it against itself proves the answer is self-consistent, not who
 * produced it. A substituted key arrives with a matching signature and passes.
 *
 * The pin is what makes it mean something. First contact records the key seen;
 * any later change is refused rather than adopted.
 *
 * ## What this protects, and what it does not
 *
 * It does NOT protect the first contact: an endpoint that is already hostile
 * when the pin is created gets pinned. That is why the fingerprint is exposed
 * for the UI to show. It DOES stop an attacker who appears afterwards, which is
 * automatic and needs nothing from the user.
 *
 * First contact is therefore pinned without asking. A confirmation dialog at
 * that moment would demand a decision the user has nothing to check against,
 * and the only thing it reliably teaches is to click through. The hard block is
 * reserved for a key rotation, where there is something real to judge.
 *
 * ## What is persisted
 *
 * The key (classic) or strict address (PQ), protocol, root and genesis, keyed by the service
 * id, where `network` is the genesis hash the library bound the pin to. Pins
 * written before RPC 6 lack it and stay valid: the library only checks it when
 * present. Never credentials: they rotate without the endpoint changing and
 * must not reach storage.
 */
import {
  getDepinPoolInfo, poolKeyFingerprint, poolAddressFingerprint,
  type AnyDepinRpcContext, type PoolPin as ClassicPin, type PoolPinPQ,
} from '@neuraiproject/neurai-depin-msg';

import { createDepinRpc, type WalletRpc } from './rpc';
import { depinServiceId } from './serviceId';

const STORAGE_KEY = 'depin_pool_pins';
const STORAGE_VERSION = 1;

export type PoolPin = ClassicPin | PoolPinPQ;

function pinFingerprint(pin: PoolPin): string {
  return pin.protocol === 7 ? poolAddressFingerprint(pin.poolAddress) : fingerprint(pin.poolPublicKey);
}

interface PinRecord {
  version: number;
  pins: Record<string, PoolPin>;
}

/** Raised when the endpoint answers with a different pool key than the pinned one. */
export class DepinPoolPinMismatchError extends Error {
  readonly serviceId: string;
  readonly expectedFingerprint: string;
  readonly seenFingerprint: string;

  constructor(serviceId: string, expectedFingerprint: string, seenFingerprint: string) {
    super(
      'The DePIN server is answering with a different pool key than the one this wallet pinned. ' +
        'Messaging is blocked until this is resolved.',
    );
    this.name = 'DepinPoolPinMismatchError';
    this.serviceId = serviceId;
    this.expectedFingerprint = expectedFingerprint;
    this.seenFingerprint = seenFingerprint;
  }
}

/**
 * The pool key's fingerprint, for a human to compare out of band.
 *
 * Delegated to the library rather than abbreviated locally: a fingerprint is
 * only useful if it matches what another client shows for the same pool.
 */
export function fingerprint(poolPublicKey: string): string {
  const key = String(poolPublicKey || '');
  if (!key) return key;
  try {
    return poolKeyFingerprint(key);
  } catch {
    // Not a parseable key (an unknown counterpart in a mismatch): show what we
    // have rather than hiding the difference the user is being asked about.
    return key.length < 16 ? key : `${key.slice(0, 8)}…${key.slice(-8)}`;
  }
}

function readRecord(): PinRecord {
  const empty: PinRecord = { version: STORAGE_VERSION, pins: {} };
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    // Storage unavailable (private mode, blocked): behave as if there were no
    // pins rather than failing the chat outright.
    return empty;
  }
  if (!raw) return empty;

  try {
    const parsed = JSON.parse(raw) as Partial<PinRecord> | null;
    if (!parsed || parsed.version !== STORAGE_VERSION || !parsed.pins || typeof parsed.pins !== 'object') {
      // Unknown or malformed: treat as "no pin" instead of guessing. TOFU will
      // record a fresh one, which is safe; misreading a pin would not be.
      return empty;
    }
    const pins: Record<string, PoolPin> = {};
    for (const [key, value] of Object.entries(parsed.pins)) {
      const pin = value as Partial<PoolPin>;
      if (pin?.serviceId !== key || typeof pin.poolRoot !== 'string') continue;
      const base = {
        serviceId: key, poolRoot: pin.poolRoot,
        ...(typeof pin.network === 'string' && pin.network ? { network: pin.network } : {}),
      };
      if (pin.protocol === 7 && pin.mode === 'pq' && typeof pin.poolAddress === 'string' && pin.poolAddress) {
        pins[key] = { ...base, protocol: 7, mode: 'pq', poolAddress: pin.poolAddress };
      } else if (pin.protocol !== 7 && 'poolPublicKey' in pin && typeof pin.poolPublicKey === 'string' && pin.poolPublicKey) {
        pins[key] = { ...base, poolPublicKey: pin.poolPublicKey,
          ...(pin.protocol === 6 ? { protocol: 6, mode: 'classic' } : {}) };
      }
    }
    return { version: STORAGE_VERSION, pins };
  } catch {
    return empty;
  }
}

function writeRecord(record: PinRecord): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(record));
  } catch {
    // A pin we cannot persist still protects this session; losing it only means
    // the next visit starts at first contact again.
  }
}

export function loadPin(serviceId: string): PoolPin | null {
  return readRecord().pins[serviceId] ?? null;
}

export function savePin(pin: PoolPin): void {
  const record = readRecord();
  record.pins[pin.serviceId] = pin;
  writeRecord(record);
}

/** Explicit user action after a mismatch. Never call this automatically. */
export function forgetPin(serviceId: string): void {
  const record = readRecord();
  delete record.pins[serviceId];
  writeRecord(record);
}

/** Library rejections that mean "this is not the pool you pinned". */
function isPinRejection(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === 'DEPIN_PIN_MISMATCH' || code === 'DEPIN_REPLY_AUTH') return true;
  return /\bpinned\b|mismatch|poolPublicKey/i.test(String((err as Error)?.message ?? ''));
}

export interface VerifiedPool {
  /** The pool's own description, from the body whose signature verified. */
  info: {
    token: string;
    maxrecipients: number;
    /** Plaintext limit the pool advertises, never above the protocol's own. */
    maxmessagesize: number;
    protocol: number;
    depinpoolpkey?: string;
    [key: string]: unknown;
  };
  /**
   * The verified service context every later request is signed against: pool,
   * instance and membership revision. Only the bootstrap value; the client
   * keeps the live one, which moves as membership changes.
   */
  context: AnyDepinRpcContext;
  pin: PoolPin;
  serviceId: string;
  /** True when this contact created the pin, i.e. the key was taken on trust. */
  firstContact: boolean;
  /** Short form of the pool key, for the UI to show. */
  fingerprint: string;
}

/**
 * Bootstraps against `depingetmsginfo`, verifies the reply and enforces the pin.
 *
 * @param params.rpc - The wallet's RPC function
 * @param params.chain - Wallet network, part of the pin's identity
 * @param params.url - The RPC URL actually in use
 * @param params.network - The library's name for the chain
 * @throws {DepinPoolPinMismatchError} If the endpoint answers with another key
 */
export async function getVerifiedPool(params: {
  rpc: WalletRpc;
  chain: string;
  url: string;
  network: 'mainnet' | 'test';
}): Promise<VerifiedPool> {
  const serviceId = depinServiceId(params.chain, params.url);
  const stored = loadPin(serviceId);
  const rpc = createDepinRpc(params.rpc);

  let result;
  try {
    result = await getDepinPoolInfo({
      rpc,
      serviceId,
      trust: stored ? { mode: 'pinned', pin: stored } : { mode: 'tofu' },
      network: params.network,
    });
  } catch (err) {
    // The library rejects a pinned mismatch — another key, root or genesis, or
    // a reply that does not verify against the pinned key. Translate it into
    // something the UI can act on, keeping the fingerprint the user knows.
    if (stored && isPinRejection(err)) {
      throw new DepinPoolPinMismatchError(serviceId, pinFingerprint(stored), 'unknown');
    }
    throw err;
  }

  // A classic pool cannot serve this wallet. Avoid pinning it during
  // discovery, so the first compatible pool can still be verified later.
  if (params.chain === 'xna-pq-strict-test' && result.protocol !== 7) {
    throw new Error('This pool uses classic DePIN. Select a PQ pool in RPC settings to use a strict PQ wallet.');
  }

  // The endpoint id is local. Never persist credentials, descriptor fields
  // or the rotating transport key. A change of protocol needs explicit trust.
  const base = { serviceId, poolRoot: result.pin.poolRoot, network: result.pin.network };
  const pin: PoolPin = result.protocol === 7
    ? { ...base, protocol: 7, mode: 'pq', poolAddress: result.pin.poolAddress }
    : { ...base, protocol: 6, mode: 'classic', poolPublicKey: result.pin.poolPublicKey };

  if (stored) {
    const sameIdentity = stored.protocol === 7
      ? pin.protocol === 7 && stored.poolAddress === pin.poolAddress
      : pin.protocol !== 7 && stored.poolPublicKey === pin.poolPublicKey;
    if (!sameIdentity || stored.poolRoot !== pin.poolRoot || (stored.network && stored.network !== pin.network)) {
      throw new DepinPoolPinMismatchError(serviceId, pinFingerprint(stored), pinFingerprint(pin));
    }
    if (!stored.network && pin.network) savePin({ ...stored, network: pin.network });
  } else {
    savePin(pin);
  }

  return {
    info: { ...result.info, token: pin.poolRoot },
    context: result.context,
    pin,
    serviceId,
    firstContact: !stored,
    fingerprint: pinFingerprint(pin),
  };
}

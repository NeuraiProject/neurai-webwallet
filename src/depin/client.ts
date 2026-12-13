/**
 * The DePIN client: one place that owns the identity, the verified pool, its
 * live service context and the ordering of operations.
 *
 * ## Why operations are serialised
 *
 * Reading requires proving control of the address with a single-use nonce that
 * expires in 30 seconds. Every authenticated reply hands back the next one
 * (valid 300 s), so a poll chains them instead of asking again each time. That
 * chain only works if it is strictly serial: two overlapping reads would spend
 * the same nonce and the second would be rejected. Automatic polling, a manual
 * refresh and an admin clear are three entry points to the same chain, so they
 * queue behind one another here rather than racing.
 *
 * ## Why the context moves
 *
 * Every request is signed over the pool's service context — genesis, pool key,
 * root, instance and membership revision. Membership changes whenever holders
 * do, so the context the bootstrap returned goes stale on its own. Each verified
 * reply carries the current one, and it is adopted. A verified
 * `membership_stale` means a request was signed against an old revision: the
 * nonces of that revision are dropped and the operation is rebuilt ONCE against
 * the context the error carries (for a send that means re-resolving recipients,
 * re-encrypting and re-signing). A node restart changes the instance; the relay
 * answers `service_mismatch`, and the next operation bootstraps again under the
 * existing pin.
 *
 * ## Why there is a generation counter
 *
 * Changing chain, endpoint, identity or token invalidates everything in flight.
 * A late reply from the previous configuration must not land in the new one, so
 * each reset bumps a generation and stale results are dropped.
 */
import {
  buildDepinMessageForPool,
  callDepinRpc,
  clearDepinMessages,
  createSoftwareIdentity,
  decodeDepinRecipientDirectory,
  decodeDepinRecipientDirectoryPQ,
  receiveDepinMessages,
  requestDepinChallenge,
  submitDepinMessage,
  type AnyDepinRpcContext,
  type DepinSequenceCursor,
  type SenderIdentity,
} from '@neuraiproject/neurai-depin-msg';

import type { DepinChatIdentity } from '../utils/depinChatIdentity';
import { depinNetworkFor } from './network';
import { getVerifiedPool, type VerifiedPool } from './poolTrust';
import { createDepinRpc, type WalletRpc } from './rpc';

/** Discarded this long before the stated expiry, so a slow round trip cannot race it. */
const EXPIRY_MARGIN_MS = 5_000;
/** Protocol defaults, used only when the authenticated reply omits the value. */
const CHALLENGE_TTL_S = 30;
const CHAINED_TTL_S = 300;
/** A hostile or broken pool can keep saying `has_more`; this bounds one poll. */
const MAX_PAGES_PER_POLL = 20;
/** One rebuild against refreshed membership. A second stale answer is surfaced. */
const MAX_STALE_RETRIES = 1;
/**
 * Directory size asked for when listing contacts: the protocol's ceiling, not
 * the per-message recipient limit, so a group larger than one message can carry
 * still lists everyone a private message can reach.
 */
const MAX_DIRECTORY_RESULTS = 10_000;

interface ChallengeState {
  challenge: string;
  /** A nonce is bound to the token it was issued for… */
  token: string;
  /** …and to the membership revision; a new revision invalidates it. */
  revision: string;
  expiresAtMs: number;
}

export interface DepinPlainMessage {
  hash: string;
  sender: string;
  timestamp: number;
  messageType: 'private' | 'group';
  plaintext: string;
}

export interface DepinReceivePage {
  /** Every entry the pool returned, verified. Includes traffic for other holders. */
  entries: Array<Record<string, unknown>>;
  /** Only what is both authentic and readable by this identity. */
  readable: DepinPlainMessage[];
  hasMore: boolean;
}

export interface DepinSendResult {
  messageHash: string;
  recipientCount: number;
}

/**
 * Keeps the entries that are both authentic and readable.
 *
 * `ok` and a non-empty `plaintext` are different questions and both matter.
 * `ok === false` is a message that must never be displayed — an unverifiable
 * sender, or a protocol-1 leftover the node still holds, which decrypts
 * perfectly and still proves nothing. `ok === true` with no plaintext is
 * ordinary group traffic addressed to other holders: routine, not an error.
 */
export function readableMessages(entries: Array<Record<string, unknown>>): DepinPlainMessage[] {
  const out: DepinPlainMessage[] = [];
  for (const entry of entries ?? []) {
    if (!entry || entry.ok !== true) continue;
    const plaintext = entry.plaintext;
    if (typeof plaintext !== 'string' || plaintext.length === 0) continue;
    const hash = typeof entry.hash === 'string' ? entry.hash : '';
    if (!hash) continue;
    const meta = (entry.message ?? {}) as { sender?: unknown; timestamp?: unknown; messageType?: unknown };
    out.push({
      hash,
      sender: typeof meta.sender === 'string' ? meta.sender : '',
      timestamp: typeof meta.timestamp === 'number' ? meta.timestamp : Math.floor(Date.now() / 1000),
      messageType: meta.messageType === 'private' ? 'private' : 'group',
      plaintext,
    });
  }
  return out;
}

/** One holder of the token, with a public key that has been verified against it. */
export type VerifiedRecipient = { address: string; pubkey: string } | { address: string; keyId: string };

export class DepinPoolProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DepinPoolProtocolError';
  }
}

/**
 * The fresh context a verified `membership_stale` carries, or null.
 *
 * Only the library's `DepinRpcError` has both `depinError` and `context`, and
 * it only raises one for an error inside a reply whose signature verified. A
 * transport error that merely mentions the code is not trusted to move the
 * context.
 */
function staleMembershipContext(err: unknown): AnyDepinRpcContext | null {
  const candidate = err as { depinError?: unknown; context?: unknown } | null;
  if (candidate?.depinError !== 'membership_stale') return null;
  const context = candidate.context as Partial<AnyDepinRpcContext> | undefined;
  return context && typeof context === 'object' && typeof context.membership_revision === 'string'
    ? (context as AnyDepinRpcContext)
    : null;
}

/**
 * Whether the endpoint no longer serves the pool instance we signed for — a
 * node restart. Reported by the relay as a transport error, so the code can sit
 * at different depths depending on how the HTTP layer wrapped it.
 */
function isServiceMismatch(err: unknown): boolean {
  const seen = new Set<unknown>();
  const visit = (value: unknown, depth: number): boolean => {
    if (!value || typeof value !== 'object' || depth > 4 || seen.has(value)) return false;
    seen.add(value);
    const record = value as Record<string, unknown>;
    const data = record.data as Record<string, unknown> | undefined;
    if (data?.depin_error === 'service_mismatch' || record.depinError === 'service_mismatch') return true;
    return ['error', 'cause', 'originalError'].some((key) => visit(record[key], depth + 1));
  };
  if (visit(err, 0)) return true;
  return /service_mismatch/.test(String((err as Error)?.message ?? (err as { description?: unknown })?.description ?? ''));
}

/** Sequence values may be bigint on the wire; compare them without rounding. */
function cursorAdvanced(before: DepinSequenceCursor | null, after: DepinSequenceCursor | null): boolean {
  if (!after) return false;
  if (!before) return true;
  return BigInt(String(after.after_seq)) > BigInt(String(before.after_seq));
}

export interface DepinClientOptions {
  rpc: WalletRpc;
  chain: string;
  /** The RPC URL actually in use, propagated from where it is chosen. */
  url: string;
  /** WIF of the DePIN chat identity (BIP44 account 100). Never persisted. */
  wif?: string;
  openReader?: DepinChatIdentity['openReader'];
}

export function createDepinClient(options: DepinClientOptions) {
  const network = depinNetworkFor(options.chain);
  const rpc = createDepinRpc(options.rpc);

  let generation = 0;
  type ChatIdentity = SenderIdentity | Awaited<ReturnType<DepinChatIdentity['openReader']>>;
  let identityPromise: Promise<ChatIdentity> | null = null;
  let poolPromise: Promise<VerifiedPool> | null = null;
  /** The live service context. Starts at the bootstrap's and follows every verified reply. */
  let context: AnyDepinRpcContext | null = null;
  let challenge: ChallengeState | null = null;
  /**
   * Where the current channel's read stopped. Kept across polls so each poll
   * downloads only what is new; bound to the token it was issued for.
   */
  let cursor: { token: string; value: DepinSequenceCursor } | null = null;
  /** Tail of the operation queue; every call chains onto it. */
  let queue: Promise<unknown> = Promise.resolve();

  /** Serialises an operation and drops its result if the session moved on. */
  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const startedAt = generation;
    const run = queue.then(async () => {
      if (startedAt !== generation) {
        throw new DepinPoolProtocolError('The DePIN session changed while this operation was queued.');
      }
      return work();
    });
    // The queue must not stop on a failure, so it swallows the rejection while
    // the caller still receives it.
    queue = run.catch(() => undefined);
    return run;
  }

  async function identity(): Promise<ChatIdentity> {
    const verified = await pool();
    if (!identityPromise) {
      if (verified.pin.protocol === 7) {
        if (!options.openReader) throw new DepinPoolProtocolError('A PQ pool requires the wallet recovery words.');
        identityPromise = options.openReader();
      } else {
        if (!options.wif) throw new DepinPoolProtocolError('Strict PQ addresses require a DePIN RPC 7 pool.');
        identityPromise = createSoftwareIdentity({ privateKey: options.wif, network });
      }
    }
    return identityPromise;
  }

  function pool(): Promise<VerifiedPool> {
    if (!poolPromise) {
      poolPromise = getVerifiedPool({ rpc: options.rpc, chain: options.chain, url: options.url, network }).then(
        (verified) => {
          // A new instance may have started a new stream: restart pagination.
          // Nothing is lost — the hook deduplicates by message hash.
          if (context && context.instance_id !== verified.context.instance_id) cursor = null;
          context = verified.context;
          return verified;
        },
        (err) => {
          // Do not cache a failure: the next attempt must ask again rather than
          // repeat a stale error forever.
          poolPromise = null;
          throw err;
        },
      );
    }
    return poolPromise;
  }

  /** Adopts the context a verified reply was served under. */
  function adopt(next: AnyDepinRpcContext | null | undefined): void {
    if (next && typeof next === 'object' && typeof next.membership_revision === 'string') context = next;
  }

  /**
   * Runs an operation against the current context, rebuilding it once if the
   * pool answers that membership moved underneath it.
   */
  async function withMembership<T>(work: (verified: VerifiedPool, ctx: AnyDepinRpcContext) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const verified = await pool();
      const ctx = context ?? verified.context;
      try {
        return await work(verified, ctx);
      } catch (err) {
        const fresh = staleMembershipContext(err);
        if (fresh) {
          adopt(fresh);
          // Every nonce of the old revision is void.
          challenge = null;
          if (attempt < MAX_STALE_RETRIES) continue;
        } else if (isServiceMismatch(err)) {
          // The node restarted: bootstrap again, under the same pin, next time.
          poolPromise = null;
          identityPromise = null;
          challenge = null;
        }
        throw err;
      }
    }
  }

  function usableChallenge(token: string, ctx: AnyDepinRpcContext, nowMs: number): string | null {
    if (!challenge) return null;
    if (challenge.token !== token || challenge.revision !== ctx.membership_revision) return null;
    return nowMs + EXPIRY_MARGIN_MS < challenge.expiresAtMs ? challenge.challenge : null;
  }

  /**
   * Reads one page from the channel's cursor.
   *
   * @returns The page, plus the cursors before and after it so the caller can
   *   tell whether the pool actually moved.
   */
  function receivePage(params: { token: string; limit?: number }): Promise<
    DepinReceivePage & { before: DepinSequenceCursor | null; after: DepinSequenceCursor | null }
  > {
    return withMembership(async (_verified, startCtx) => {
      const now = Date.now();
      const id = await identity();
      let ctx = startCtx;

      let current = usableChallenge(params.token, ctx, now);
      if (!current) {
        try {
          const issued = await requestDepinChallenge({ rpc, context: ctx, identity: id, token: params.token, type: 'receive' });
          adopt(issued.context);
          ctx = issued.context ?? ctx;
          current = issued.challenge;
        } catch (err) {
          challenge = null;
          throw err;
        }
      }

      const before = cursor && cursor.token === params.token ? cursor.value : null;
      let page;
      try {
        page = await receiveDepinMessages({
          rpc,
          context: ctx,
          identity: id,
          token: params.token,
          challenge: current,
          network,
          cursor: before,
          ...(params.limit ? { limit: params.limit } : {}),
        });
      } catch (err) {
        // Never carry a nonce through a failure: the node may already have spent
        // it, and a rejected reuse fails the same way every time — the channel
        // would stall for good instead of recovering on the next poll.
        challenge = null;
        throw err;
      }

      adopt(page.context);
      const servedCtx = page.context ?? ctx;
      const after = page.cursor ?? before;
      if (after) cursor = { token: params.token, value: after };

      challenge = page.nextChallenge
        ? {
            challenge: page.nextChallenge,
            token: params.token,
            revision: servedCtx.membership_revision,
            expiresAtMs:
              now + (typeof page.nextExpiresIn === 'number' ? page.nextExpiresIn : CHAINED_TTL_S) * 1000,
          }
        : null;

      const entries = (page.messages ?? []) as unknown as Array<Record<string, unknown>>;
      return { entries, readable: readableMessages(entries), hasMore: Boolean(page.hasMore), before, after };
    });
  }

  // The signed directory carries public keys in classic mode and
  // registration ids in PQ mode. The SDK resolves the latter when sending.
  function verifiedRecipients(token: string): Promise<VerifiedRecipient[]> {
    return withMembership(async (verified, ctx) => {
      const poolRoot = verified.info.token;
      const result = await callDepinRpc({
        rpc,
        context: ctx,
        method: 'depingetancestorrecipients',
        token,
        args: { max_results: MAX_DIRECTORY_RESULTS, stop_at: poolRoot },
      });
      adopt(result.context);
      if ('pool_address' in ctx) {
        const directory = await decodeDepinRecipientDirectoryPQ(result.body, { token, poolRoot, network });
        return directory.map(({ address, keyId }) => ({ address, keyId }));
      }
      const directory = await decodeDepinRecipientDirectory(result.body, { token, poolRoot, network });
      return directory.map((entry) => ({
        address: entry.address,
        pubkey:
          typeof entry.publicKey === 'string'
            ? entry.publicKey
            : Array.from(entry.publicKey, (b) => b.toString(16).padStart(2, '0')).join(''),
      }));
    });
  }

  /** The pool's plaintext limit, when it advertises a usable one. */
  function messageLimit(verified: VerifiedPool): { maxMessageBytes?: number } {
    const limit = verified.info.maxmessagesize;
    return Number.isInteger(limit) && limit > 0 ? { maxMessageBytes: limit } : {};
  }

  function sendToPool(params: { token: string; message: string; timestamp: number; toAddress?: string }) {
    return enqueue(() => withMembership(async (verified, context) => {
      const identityForPool = await identity();
      const privateMessage = params.toAddress !== undefined;
      const common = {
        rpc, network, token: params.token, poolRoot: verified.info.token,
        maxRecipients: verified.info.maxrecipients, ...messageLimit(verified),
        message: params.message, timestamp: params.timestamp,
        messageType: privateMessage ? 'private' as const : 'group' as const,
        ...(params.toAddress !== undefined ? { selectedAddresses: [params.toAddress] } : {}),
      };

      async function build() {
        if ('pool_address' in context && 'kemKeyId' in identityForPool) {
          const built = await buildDepinMessageForPool({
            ...common, context, identity: identityForPool,
            verifyKemKey: (address, key) => address !== identityForPool.address || key.keyId === identityForPool.kemKeyId,
          });
          if (!built.resolution.senderIncluded) {
            throw new DepinPoolProtocolError('Register this address’s reception key before sending.');
          }
          return built;
        }
        if ('pool_address' in context || 'kemKeyId' in identityForPool) {
          throw new DepinPoolProtocolError('The identity does not match the DePIN pool mode.');
        }
        return buildDepinMessageForPool({ ...common, context, identity: identityForPool });
      }

      let built;
      try {
        built = await build();
      } catch (err) {
        if (privateMessage && /not an eligible recipient/i.test(String((err as Error)?.message ?? ''))) {
          throw new DepinPoolProtocolError(
            'That address is not a holder of this token with a published public key, so nothing can be encrypted to it.',
          );
        }
        throw err;
      }
      adopt(built.context);

      // Both protocols must account for every skipped holder. Private sends
      // resolve only the explicit selection, even in a very large group.
      const skipped = built.resolution?.skipped;
      if (!privateMessage && skipped) {
        const complete = 'noKeyComplete' in skipped ? skipped.noKeyComplete : skipped.noPubKeyComplete;
        if (complete !== true || skipped.restrictedComplete !== true) {
          throw new DepinPoolProtocolError(
            'The DePIN server could not account for every holder of this token, so some would silently miss the message. Nothing was sent.',
          );
        }
      }
      const receipt = await submitDepinMessage({
        rpc, context: built.context ?? context, identity: identityForPool, messageHex: built.hex,
      });
      adopt(receipt.context);
      return { messageHash: receipt.hash || built.messageHash, recipientCount: built.recipientCount ?? (privateMessage ? 2 : 0) };
    }));
  }

  return {
    get generation() {
      return generation;
    },

    /**
     * Invalidates everything: identity, pool, context, challenge, cursor and
     * anything in flight. For a change of endpoint or identity.
     */
    reset(): void {
      generation += 1;
      identityPromise = null;
      poolPromise = null;
      context = null;
      challenge = null;
      cursor = null;
    },

    /**
     * Drops only what belongs to the current channel.
     *
     * A challenge and a read cursor are bound to the token, so switching token
     * invalidates them. The identity and the verified pool are properties of the
     * endpoint and survive: re-fetching the pool on every channel change would
     * leave the asset picker — which needs the pool to judge scope — waiting
     * again each time the user looks at a different token.
     */
    resetChannel(): void {
      challenge = null;
      cursor = null;
    },

    pool: () => enqueue(() => pool()),

    identity: () => enqueue(() => identity()),

    /**
     * Walks every page the pool has beyond the channel's cursor.
     *
     * The cursor is the pool's admission sequence, which advances over every
     * entry — including group traffic addressed to other holders, verified but
     * unreadable here — so that traffic is never downloaded twice. It survives
     * between polls: each poll reads only what arrived since the last one.
     */
    receiveAll(params: { token: string; limit?: number }): Promise<DepinReceivePage> {
      return enqueue(async () => {
        const entries: Array<Record<string, unknown>> = [];
        const readable: DepinPlainMessage[] = [];
        let hasMore = false;

        for (let page = 0; page < MAX_PAGES_PER_POLL; page++) {
          const result = await receivePage(params);
          entries.push(...result.entries);
          readable.push(...result.readable);
          hasMore = result.hasMore;

          if (!result.hasMore) break;

          // `has_more` is the server's word, so it cannot be the only stopping
          // condition. A page that does not move the cursor ends the loop loudly.
          if (!cursorAdvanced(result.before, result.after)) {
            throw new DepinPoolProtocolError(
              'The DePIN server reports more messages but its cursor did not move: it is repeating the same page.',
            );
          }
        }

        return { entries, readable, hasMore };
      });
    },

    /**
     * Sends a group message to the token's holders.
     *
     * The SDK checks classic keys against their addresses and ML-KEM keys
     * against the registration ids in the authenticated directory.
     */
    send(params: { token: string; message: string; timestamp: number }): Promise<DepinSendResult> {
      return sendToPool({ token: params.token, message: params.message, timestamp: params.timestamp });
    },

    /** The token's holders with verified public keys. See `verifiedRecipients`. */
    recipients(token: string): Promise<VerifiedRecipient[]> {
      return enqueue(() => verifiedRecipients(token));
    },

    /**
     * Pool statistics, through their signed envelope.
     *
     * A public call: signed by the pool, bound to our request and to the pool
     * root, and only read after the library verified it.
     */
    poolStats(): Promise<Record<string, unknown>> {
      return enqueue(() =>
        withMembership(async (verified, ctx) => {
          const result = await callDepinRpc({ rpc, context: ctx, method: 'depinpoolstats', token: verified.info.token });
          adopt(result.context);
          return (result.body ?? {}) as Record<string, unknown>;
        }),
      );
    },

    /**
     * Sends a message to one holder only.
     *
     * The node's wire format distinguishes the two kinds with a byte —
     * `0x01` private, `0x02` group, surfaced as `message_type` — and a private
     * message is encrypted to exactly two identities: the recipient's and the
     * sender's, which the library always adds.
     *
     * The address is resolved to a key by the library from the verified
     * directory (`selectedAddresses`), never accepted from the UI: a caller
     * passing a key would be exactly the substitution the verification exists
     * to prevent. Because only the selection is encrypted to, this works even
     * when the whole group is larger than one message can carry.
     */
    sendPrivate(params: {
      token: string;
      toAddress: string;
      message: string;
      timestamp: number;
    }): Promise<DepinSendResult> {
      return sendToPool(params);
    },

    /**
     * Clears the pool. An owner operation: the node authorises it against the
     * signature over a fresh `admin` challenge, not against anything the UI
     * decided.
     */
    clear(params: { scope?: string; mode?: 'all' | number } = {}): Promise<unknown> {
      return enqueue(() =>
        withMembership(async (verified, ctx) => {
          const id = await identity();
          const scope = params.scope ?? '';

          // A receive nonce must never be reused here: this asks for its own,
          // for the same token the clear is signed over.
          const issued = await requestDepinChallenge({
            rpc,
            context: ctx,
            identity: id,
            token: scope || verified.info.token,
            type: 'admin',
          });
          adopt(issued.context);

          const result = await clearDepinMessages({
            rpc,
            context: issued.context ?? ctx,
            identity: id,
            scope,
            challenge: issued.challenge,
            ...(params.mode !== undefined ? { mode: params.mode } : {}),
          });
          adopt(result.context);
          return result;
        }),
      );
    },
  };
}

export type DepinClient = ReturnType<typeof createDepinClient>;

/**
 * The seam between the wallet's RPC and the library's expected client.
 *
 * Deliberately thin. Every DePIN rule — verifying the signed reply before
 * decoding, challenge chaining, binding public keys to addresses — lives in
 * `@neuraiproject/neurai-depin-msg`, which is validated against the node's own
 * test vectors. Re-implementing any of it here would create a second source of
 * truth for the same rules.
 */

/** What the wallet exposes: `wallet.rpc(method, params)`. */
export type WalletRpc = (method: string, params: unknown[]) => Promise<unknown>;

/** What the library expects. */
export interface DepinRpc {
  call<T = unknown>(method: string, params?: unknown[]): Promise<T>;
}

/**
 * @param rpc - The wallet's RPC function
 * @returns An adapter usable as `{ rpc }` in every DePIN call
 */
export function createDepinRpc(rpc: WalletRpc): DepinRpc {
  if (typeof rpc !== 'function') {
    throw new Error('createDepinRpc needs a wallet rpc(method, params) function');
  }
  return {
    async call<T>(method: string, params: unknown[] = []) {
      try {
        return await rpc(method, params) as T;
      } catch (error) {
        // jswallet wraps the node error in cause and the HTTP proxy may add
        // another error layer. The SDK needs the structured discovery hint.
        let current: unknown = error;
        for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth++) {
          const e = current as { data?: { depin_error?: string }; cause?: unknown; error?: unknown };
          if (method === 'depingetmsginfo' && e.data?.depin_error === 'unsupported_protocol') {
            throw Object.assign(new Error('Unsupported DePIN protocol'), { data: e.data, cause: error });
          }
          current = e.cause ?? e.error;
        }
        throw error;
      }
    },
  };
}

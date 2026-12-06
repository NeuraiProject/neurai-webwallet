/**
 * What this browser keeps about the private wallet of the words stored for a network. It sits beside the words and is
 * dropped with them (clearStoredWalletSecrets, a new login):
 * - birth: the birth block of words made here. None of their notes can be older, so the pool history before it is
 *   not searched for them. Restored or imported words never get one: their notes may be anywhere.
 * - read: the tip height of the first complete reading of the pool for these words. Before it, opening the private
 *   wallet downloads the pool history, and a large download is announced first.
 * No secret is kept here: the words never leave their own encrypted storage.
 */
export type PrivacyBirth = { height: number; hash: string };
type Kept = { birth?: PrivacyBirth; read?: number };

const PREFIX = 'privacy_wallet:';
/** Words made longer ago than this when the wallet first reaches its node get no birth block: they could have
 * received payments elsewhere in between. */
export const PRIVACY_BIRTH_WINDOW_MS = 5 * 60_000;
const BIRTH_TIMEOUT_MS = 10_000;

const isBirth = (v: any): v is PrivacyBirth =>
  !!v && Number.isSafeInteger(v.height) && v.height >= 0 && typeof v.hash === 'string' && /^[0-9a-f]{64}$/.test(v.hash);

function read(network: string): Kept {
  try {
    const v = JSON.parse(localStorage.getItem(PREFIX + network) ?? 'null');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
function write(network: string, kept: Kept) {
  if (kept.birth || kept.read !== undefined) localStorage.setItem(PREFIX + network, JSON.stringify(kept));
  else localStorage.removeItem(PREFIX + network);
}

export function readPrivacyBirth(network: string): PrivacyBirth | null {
  const birth = read(network).birth;
  return isBirth(birth) ? { height: birth.height, hash: birth.hash } : null;
}

/** «Search from the start»: the notes of these words are looked for in the whole pool history again. */
export function forgetPrivacyBirth(network: string) {
  const kept = read(network);
  delete kept.birth;
  write(network, kept);
}

type Rpc = (method: string, params: unknown[]) => Promise<any>;
/** The library's c7WalletBirth, loaded only when words are made here so the library stays out of the main bundle. */
const libraryBirth = async (rpc: Rpc): Promise<PrivacyBirth> => (await import('@neuraiproject/neurai-privacy/client')).c7WalletBirth(rpc);

/** Takes the birth block of words just made here from the wallet's node and keeps it. False when the node did not
 * answer in time: the words then have no birth block, and their first sync searches the whole pool history. */
export async function notePrivacyBirth(network: string, rpc: Rpc, birthOf: (rpc: Rpc) => Promise<PrivacyBirth> = libraryBirth): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const birth = await Promise.race([
      birthOf(rpc),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('the node did not answer')), BIRTH_TIMEOUT_MS); }),
    ]);
    if (!isBirth(birth)) return false;
    write(network, { ...read(network), birth: { height: birth.height, hash: birth.hash } });
    return true;
  } catch (e) {
    console.debug('[privacy] no birth block for the new words', e);
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Whether the pool was read here once for the words of this network: later openings download only what is new. */
export function poolReadBefore(network: string): boolean {
  return Number.isSafeInteger(read(network).read);
}
export function notePoolRead(network: string, height: number) {
  const kept = read(network);
  if (kept.read !== undefined || !Number.isSafeInteger(height)) return;
  write(network, { ...kept, read: height });
}

/** Drops what is kept for the words of a network, or of every network. */
export function forgetPrivacyWallet(network?: string) {
  if (network) {
    localStorage.removeItem(PREFIX + network);
    return;
  }
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(PREFIX)) keys.push(key);
  }
  keys.forEach(key => localStorage.removeItem(key));
}

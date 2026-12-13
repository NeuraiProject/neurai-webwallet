import { key as NeuraiKey } from '@neuraiproject/neurai-jswallet';
import { createSoftwareIdentity, type SenderIdentity, type PqIdentity, type ReceiveCapability } from '@neuraiproject/neurai-depin-msg';
import { legacyKeyNetworkFor } from './keyNetwork';

export type DepinChatNetwork =
  | 'xna'
  | 'xna-test'
  | 'xna-legacy'
  | 'xna-legacy-test'
  | 'xna-ecdsa'
  | 'xna-ecdsa-test'
  | 'xna-pq-strict-test';

// Existing accounts keep their P2PKH address. Strict PQ holders have a
// separate hardened account 100 and need a protocol 7 pool.
export function isDepinChatSupportedNetwork(network: string): network is DepinChatNetwork {
  return network === 'xna-pq-strict-test' || legacyKeyNetworkFor(network) !== null;
}

export type DepinChatIdentity = {
  address: string;
  wif?: string;
  pqSeed?: string;
  publicKey: string;
  // Derive receive/v1 only for a verified PQ pool. Never put the words on
  // the serializable identity or pass them to the node.
  openReader: () => Promise<(SenderIdentity | PqIdentity) & ReceiveCapability>;
  path: string;
  coinType: number;
  account: number;
  index: number;
};

function compressPubKeyHex(pubKeyHex: string): string {
  const hex = (pubKeyHex ?? '').trim().toLowerCase().replace(/^0x/, '');
  if (hex.length === 66 && (hex.startsWith('02') || hex.startsWith('03'))) {
    return hex;
  }

  // Uncompressed: 65 bytes => 130 hex chars, starts with 04
  if (hex.length === 130 && hex.startsWith('04')) {
    const xHex = hex.slice(2, 66);
    const yHex = hex.slice(66, 130);
    const yLastByte = parseInt(yHex.slice(-2), 16);
    const prefix = yLastByte % 2 === 0 ? '02' : '03';
    return `${prefix}${xHex}`;
  }

  // If it’s some other format, return as-is and let caller validate.
  return hex;
}

export function deriveDepinChatIdentity(params: {
  network: DepinChatNetwork;
  mnemonic: string;
  passphrase?: string;
  account?: number;
  index?: number;
}): DepinChatIdentity {
  const account = params.account ?? 100;
  const index = params.index ?? 0;

  const mnemonic = (params.mnemonic ?? '').trim();
  if (!mnemonic) {
    throw new Error('Missing mnemonic');
  }

  const passphrase = params.passphrase ?? '';

  const receive = { mnemonic, passphrase };
  if (params.network === 'xna-pq-strict-test') {
    const path = `m_pq/100'/1'/${account}'/0'/${index}'`;
    const root = NeuraiKey.getPQHDKey('xna-pq-test', mnemonic, passphrase);
    const { address, publicKey, seedKey: pqSeed } = NeuraiKey.getPQAddressByPath('xna-pq-test', root, path);
    return {
      address, publicKey, pqSeed, path, coinType: 1, account, index,
      openReader: () => createSoftwareIdentity({ addressType: 'pq', address, pqSeed, network: 'test', receive }),
    };
  }

  // Never the wallet network itself: neurai-key 5 reads `xna` / `xna-test` as
  // ECDSA witness v3 and `xna-legacy` as coin type 1900.
  const keyNetwork = legacyKeyNetworkFor(params.network);
  if (!keyNetwork) {
    throw new Error(`No DePIN chat identity on network '${String(params.network)}'`);
  }
  const hdKey = NeuraiKey.getHDKey(keyNetwork, mnemonic, passphrase);
  const coinType = NeuraiKey.getCoinType(keyNetwork);

  const path = `m/44'/${coinType}'/${account}'/0/${index}`;
  const addrObj = NeuraiKey.getAddressByPath(keyNetwork, hdKey, path);

  const wif = String(addrObj?.WIF ?? '').trim();
  const address = String(addrObj?.address ?? '').trim();
  const publicKey = compressPubKeyHex(String(addrObj?.publicKey ?? ''));

  if (!address) throw new Error('Failed to derive chat address');
  if (!wif) throw new Error('Failed to derive chat private key (WIF)');
  if (publicKey.length !== 66) throw new Error('Failed to derive compressed public key for chat identity');

  return {
    address,
    wif,
    openReader: () => createSoftwareIdentity({
      address, privateKey: wif, network: params.network.endsWith('-test') ? 'test' : 'mainnet', receive,
    }),
    publicKey,
    path,
    coinType,
    account,
    index,
  };
}

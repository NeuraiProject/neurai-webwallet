import { generateMnemonic } from 'bip39';
import { deriveWallet } from '../src/connection/session';
import { WalletSocket } from '../src/connection/wss';

// Opt-in integration only. Fresh addresses, read-only calls, no persisted secrets.
export async function liveWallet(network: 'xna' | 'xna-ecdsa-test') {
  const token = network === 'xna' ? process.env.TEST_WSS_MAINNET_TOKEN : process.env.TEST_WSS_TESTNET_TOKEN;
  if (!token) throw new Error('Supply TEST_WSS_MAINNET_TOKEN or TEST_WSS_TESTNET_TOKEN for the selected network.');
  const socket = new WalletSocket(network, {changed() {}, disconnected() {}});
  try {
    await socket.connect(token);
    const wallet = await deriveWallet({
      network, mnemonic: generateMnemonic(256), passphrase: '', minAmountOfAddresses: 1,
    }, socket.rpc, () => true);
    expect(await socket.subscribe(wallet.getAddresses().slice(0, 2))).toBe(true);
    expect(await wallet.getBalance()).toBeDefined();
    expect(await wallet.getMempool()).toEqual([]);
    expect(await wallet.getUTXOs()).toEqual([]);
    expect(await wallet.getHistory()).toEqual([]);
    const [address] = wallet.getAddresses();
    expect(await wallet.rpc('validateaddress', [address])).toMatchObject({ isvalid: true });
    return {wallet, close: () => socket.close()};
  } catch (error) {
    socket.close();
    throw error;
  }
}

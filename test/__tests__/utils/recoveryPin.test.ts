import { webcrypto, createCipheriv, pbkdf2Sync } from 'node:crypto';
import { clearStoredWalletSecrets, setMnemonicWithPin } from '@/utils';
import { verifyRecoveryPin } from '@/utils/recoveryPin';
const words = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
function storage(): Storage {
  const values = new Map<string, string>();
  return { getItem: key => values.get(key) ?? null, setItem: (key,value) => {values.set(key,value);}, removeItem: key => {values.delete(key);}, clear:()=>values.clear(), key:i=>[...values.keys()][i]??null, get length(){return values.size;} };
}
beforeEach(()=>{
  Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
  Object.defineProperty(globalThis,'localStorage',{value:storage(),configurable:true});
  Object.defineProperty(globalThis,'sessionStorage',{value:storage(),configurable:true});
});

test('requires the actual PIN to decrypt the active wallet backup', async()=>{
  await setMnemonicWithPin(words,'123456',{network:'xna'});
  await expect(verifyRecoveryPin('654321','xna',words,'')).rejects.toThrow('Incorrect PIN');
  await expect(verifyRecoveryPin('123456','xna',words,'')).resolves.toBe(words);
});

test('rejects missing or legacy unencrypted storage instead of accepting any PIN', async()=>{
  await expect(verifyRecoveryPin('123456','xna',words,'')).rejects.toThrow('unavailable');
  localStorage.setItem('mnemonic:xna',words);
  await expect(verifyRecoveryPin('123456','xna',words,'')).rejects.toThrow('unavailable');
});

test('verifies session-only wallets and never copies an extra passphrase as recovery words', async()=>{
  await setMnemonicWithPin(words+'|||extra-secret','123456',{network:'xna-pq-test',persist:false});
  await expect(verifyRecoveryPin('123456','xna-pq-test',words,'extra-secret')).resolves.toBe(words);
  await expect(verifyRecoveryPin('123456','xna-pq-test',words,'different')).rejects.toThrow('does not match');
  await expect(verifyRecoveryPin('123456','xna',words,'extra-secret')).rejects.toThrow('unavailable');
});

test('rejects a protected backup belonging to another mnemonic', async()=>{
  await setMnemonicWithPin(words,'123456',{network:'xna'});
  await expect(verifyRecoveryPin('123456','xna','another wallet','')).rejects.toThrow('does not match');
});

import { storedPinMode, unlockBackup } from '@/utils/walletSecrets';

test('new backups authenticate the derivation and preserve the full extra passphrase', async () => {
  const passphrase = ' extra|||tail  ';
  await setMnemonicWithPin(words + '|||' + passphrase, '123456', {network: 'xna'});
  const raw = localStorage.getItem('mnemonic:xna')!;
  expect(raw).toMatch(/^pin-v3:/);
  expect(raw).not.toContain(words);
  await expect(unlockBackup('123456', 'xna', 'unlock')).resolves.toEqual({mnemonic: words, passphrase});
  localStorage.setItem('mnemonic:xna-legacy', raw);
  await expect(unlockBackup('123456', 'xna-legacy', 'unlock')).rejects.toThrow('Incorrect PIN');
});

test('older PIN envelopes retain the original passphrase interpretation and are not rewritten', async () => {
  const salt = Buffer.alloc(16, 1);
  const iv = Buffer.alloc(12, 2);
  const cipher = createCipheriv('aes-256-gcm', pbkdf2Sync('123456', salt, 600000, 32, 'sha256'), iv);
  const ct = Buffer.concat([cipher.update(words + '|||extra|||ignored'), cipher.final(), cipher.getAuthTag()]);
  const env = {
    v: 2, alg: 'PBKDF2-AES-GCM', hash: 'SHA-256', it: 600000, ks: 256,
    s: salt.toString('base64'), iv: iv.toString('base64'), ct: ct.toString('base64'),
  };
  const encode = () => 'pin-v2:' + btoa(JSON.stringify(env));
  localStorage.setItem('mnemonic:xna', encode());
  await expect(unlockBackup('123456', 'xna', 'unlock')).resolves.toEqual({mnemonic: words, passphrase: 'extra'});
  expect(localStorage.getItem('mnemonic:xna')).toBe(encode());
  env.it++;
  localStorage.setItem('mnemonic:xna', encode());
  await expect(unlockBackup('123456', 'xna', 'unlock')).rejects.toThrow('Incorrect PIN');
  env.it--;
  env.iv = 'abcd';
  localStorage.setItem('mnemonic:xna', encode());
  await expect(unlockBackup('123456', 'xna', 'unlock')).rejects.toThrow('Incorrect PIN');
});

test('plaintext migration retains session scope and never converts unknown formats', async () => {
  sessionStorage.setItem('mnemonic_session', words);
  expect(storedPinMode('xna')).toBe('setup');
  await expect(unlockBackup('123456', 'xna', 'setup')).resolves.toMatchObject({mnemonic: words});
  expect(sessionStorage.getItem('mnemonic_session:xna')).toMatch(/^pin-v3:/);
  expect(sessionStorage.getItem('mnemonic_session')).toBeNull();
  expect(localStorage.length).toBe(0);
  localStorage.setItem('mnemonic:xna-legacy', 'pin-future:abc');
  expect(storedPinMode('xna-legacy')).toBe('unlock');
  await expect(unlockBackup('123456', 'xna-legacy', 'setup')).rejects.toThrow();
  expect(localStorage.getItem('mnemonic:xna-legacy')).toBe('pin-future:abc');
});

test('does not replace a backup written in another tab during PIN setup', async () => {
  const writing = setMnemonicWithPin(words, '123456', {network: 'xna'});
  localStorage.setItem('mnemonic:xna', 'another backup');
  await expect(writing).rejects.toThrow('changed');
  expect(localStorage.getItem('mnemonic:xna')).toBe('another backup');
});

test('reset preserves unrelated network backups and an older fallback', () => {
  localStorage.setItem('mnemonic:xna', 'protected');
  localStorage.setItem('mnemonic:xna-legacy', 'other');
  localStorage.setItem('mnemonic', 'legacy');
  clearStoredWalletSecrets('xna');
  expect(localStorage.getItem('mnemonic:xna')).toBeNull();
  expect(localStorage.getItem('mnemonic:xna-legacy')).toBe('other');
  expect(localStorage.getItem('mnemonic')).toBe('legacy');
});

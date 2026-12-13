import { decryptBackup, isEncryptedBackup, getStoredMnemonicRaw, splitMnemonicAndPassphrase } from './walletSecrets';

/** Authorize each export against the encrypted secret for the active wallet. */
export async function verifyRecoveryPin(
  pin: string,
  network: string,
  mnemonic: string,
  passphrase: string,
): Promise<string> {
  const stored = getStoredMnemonicRaw(network);
  if (!stored || !isEncryptedBackup(stored.value)) {
    throw new Error('PIN verification is unavailable. Check the saved wallet and selected network before trying again.');
  }
  let plaintext: string;
  try {
    plaintext = await decryptBackup(stored.value, pin, network);
  } catch {
    throw new Error('Unable to verify the PIN for this wallet.');
  }
  if (getStoredMnemonicRaw(network)?.value !== stored.value) {
    throw new Error('The saved wallet changed. Reload before continuing.');
  }
  if (!plaintext) throw new Error('Incorrect PIN. Try again.');
  const secret = splitMnemonicAndPassphrase(plaintext);
  if (secret.mnemonic !== mnemonic.trim() || secret.passphrase !== passphrase) {
    throw new Error('The protected backup does not match this wallet. Nothing was revealed.');
  }
  return secret.mnemonic;
}

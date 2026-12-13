/** @jest-environment jsdom */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Wallet } from '@neuraiproject/neurai-jswallet';
import { useBalance } from '@/hooks/useBalance';
import { Events, triggerEvent } from '@/Events';
import { readTransaction } from '@/useTransaction';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function Balance({wallet}: {wallet: Wallet | null}) {
  return <span>{useBalance(wallet, 0)}</span>;
}

test('balance refresh follows the current wallet and ignores late replies', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  let finish!: (amount: number) => void;
  const first = {getBalance: jest.fn().mockResolvedValueOnce(45).mockImplementationOnce(
    () => new Promise(resolve => { finish = resolve; }))} as unknown as Wallet;
  const second = {getBalance: jest.fn().mockResolvedValueOnce(12).mockResolvedValueOnce(13)} as unknown as Wallet;
  try {
    await act(async () => root.render(<Balance wallet={null}/>));
    await act(async () => root.render(<Balance wallet={first}/>));
    expect(container.textContent).toBe('45');
    await act(async () => triggerEvent(Events.SUSPICION__NEW_BLOCK));
    await act(async () => root.render(<Balance wallet={null}/>));
    expect(container.textContent).toBe('0');
    await act(async () => root.render(<Balance wallet={second}/>));
    await act(async () => finish(99));
    expect(container.textContent).toBe('12');
    await act(async () => triggerEvent(Events.SUSPICION__NEW_BLOCK));
    expect(container.textContent).toBe('13');
  } finally { await act(async () => root.unmount()); }
});

test('history shares concurrent reads only within one wallet and retries errors', async () => {
  const first = {rpc: jest.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce('retried')} as unknown as Wallet;
  const second = {rpc: jest.fn().mockResolvedValue('other node')} as unknown as Wallet;
  const read = readTransaction(first, 'tx');
  expect(readTransaction(first, 'tx')).toBe(read);
  await expect(readTransaction(second, 'tx')).resolves.toBe('other node');
  await expect(read).rejects.toThrow('offline');
  await expect(readTransaction(first, 'tx')).resolves.toBe('retried');
  expect(first.rpc).toHaveBeenCalledTimes(2);
});

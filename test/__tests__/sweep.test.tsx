/** @jest-environment jsdom */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Sweep } from '@/Sweep';
import { prepareSweep } from '@/sweepReview';
jest.mock('@/QRCameraContainer', () => ({ QRCameraContainer: () => null }));
jest.mock('@/sweepReview', () => ({ prepareSweep: jest.fn() }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

test.each(['cancel', 'ok', 'unmount'])('only broadcasts a reviewed sweep on explicit approval (%s)', async action => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const wallet = { network: 'xna', sendRawTransaction: jest.fn().mockResolvedValue('txid') };
  jest.mocked(prepareSweep).mockResolvedValue({summary: '1 XNA to wallet', raw: 'signed'});
  try {
    await act(async () => root.render(<Sweep wallet={wallet as any}/>));
    const input = container.querySelector<HTMLInputElement>('input[type=password]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'example');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    });
    await act(async () => container.querySelector('button')!.click());
    expect(input.value).toBe('');
    expect(wallet.sendRawTransaction).not.toHaveBeenCalled();
    expect(document.querySelector('dialog')?.textContent).toContain('MAINNET - REAL FUNDS');
    expect(document.querySelector('dialog')?.textContent).toContain('1 XNA to wallet');
    if (action === 'unmount') await act(async () => root.unmount());
    else await act(async () => document.querySelector<HTMLButtonElement>('[data-action=' + action + ']')!.click());
    if (action === 'ok') {
      expect(wallet.sendRawTransaction).toHaveBeenCalledTimes(1);
      expect(wallet.sendRawTransaction).toHaveBeenCalledWith('signed');
      await act(async () => document.querySelector<HTMLButtonElement>('[data-action=ok]')!.click());
    } else expect(wallet.sendRawTransaction).not.toHaveBeenCalled();
    expect(document.querySelector('dialog')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

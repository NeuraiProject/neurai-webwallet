/** @jest-environment jsdom */
import { sanitizeChatMarkup } from '@/depin/chatMarkup';

test('chat permits formatting and isolated HTTPS links without remote media or interactive controls', () => {
  const body = document.createElement('div');
  body.innerHTML = sanitizeChatMarkup('<strong>Hi</strong><img src="https://example.org/i"><input><video></video>' +
    '<a href="http://example.org/">http</a><a href="/relative">local</a><a href="https://example.org/" id="wallet">ok</a>');
  expect(body.querySelector('strong')?.textContent).toBe('Hi');
  expect(body.querySelector('input, img, video, [id]')).toBeNull();
  expect(body.querySelectorAll('a[href]')).toHaveLength(1);
  expect(body.querySelector('a[href]')?.getAttribute('rel')).toBe('noopener noreferrer');
});

/** @jest-environment jsdom */
import { loadRpcConfig, saveRpcConfig } from '@/utils/rpcConfig';

const config = {url: 'https://node.example/rpc', username: '', password: ''};
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

test.each(['http://node.example/rpc', 'http://localhost.example/', 'https://alice:pw@node.example', 'https://node.example/#fragment', 'file:///rpc'])('rejects %s', url => {
  expect(() => saveRpcConfig({...config, url})).toThrow();
  expect(loadRpcConfig()).toBeNull();
});

test('permits a local HTTP node', () => {
  const local = {...config, url: 'http://127.0.0.1:19000/rpc'};
  saveRpcConfig(local);
  expect(loadRpcConfig()).toEqual(local);
});

test.each([{...config, username: 'alice', password: 'secret'}, {...config, url: config.url + '?key=secret'}])(
  'moves old credentials and queries to the session and requires re-entry on session loss', input => {
    localStorage.setItem('rpc_config', JSON.stringify(input));
    expect(loadRpcConfig()).toEqual(input);
    expect(localStorage.getItem('rpc_config')).not.toMatch(/secret|alice|node.example/);
    expect(loadRpcConfig()).toEqual(input);
    sessionStorage.clear();
    expect(() => loadRpcConfig()).toThrow('Re-enter');
    saveRpcConfig(null);
    expect(loadRpcConfig()).toBeNull();
  });

test('rejects legacy remote HTTP settings and removes their persistent credentials', () => {
  localStorage.setItem('rpc_config', JSON.stringify({...config, url: 'http://node.example/', password: 'secret'}));
  expect(() => loadRpcConfig()).toThrow('HTTPS');
  expect(localStorage.getItem('rpc_config')).not.toContain('secret');
  expect(() => loadRpcConfig()).toThrow('HTTPS');
});

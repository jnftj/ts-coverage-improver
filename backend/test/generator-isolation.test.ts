import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { runLocalGenerator } from '../src/infrastructure/local-generator-process';
import { dataDirectory } from '../src/infrastructure/config';

function listen(server: Server, address: string | number) {
  const listening = once(server, 'listening');
  if (typeof address === 'number') server.listen(address, '127.0.0.1');
  else server.listen(address);
  return listening;
}

test('AI sandbox hides everyday profiles and blocks host loopback and Unix sockets', async (t) => {
  const root = mkdtempSync(join('/tmp', 'coverage-ai-canary-'));
  const everyday = join(root, '.codex');
  const dataDir = join(root, 'state volume');
  const dedicated = join(dataDir, 'ai-profile', 'codex');
  const privateFile = join(everyday, 'private-file');
  mkdirSync(everyday);
  mkdirSync(dedicated, { recursive: true });
  writeFileSync(privateFile, 'canary');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const tcp = createServer((socket) => socket.end());
  const unix = createServer((socket) => socket.end());
  const socketPath = join(root, 'docker.sock');
  await Promise.all([listen(tcp, 0), listen(unix, socketPath)]);
  t.after(() => {
    tcp.close();
    unix.close();
  });
  const address = tcp.address();
  assert.ok(address && typeof address === 'object');

  const command = [
    '#!' + process.execPath,
    "const fs = require('node:fs');",
    "const net = require('node:net');",
    'const file = ' + JSON.stringify(privateFile) + ';',
    'const attempt = (fn) => { try { fn(); return true; } catch { return false; } };',
    'const connect = (options) => new Promise((resolve) => {',
    '  const socket = net.connect(options);',
    '  const finish = (ok) => { socket.destroy(); resolve(ok); };',
    "  socket.once('error', () => finish(false));",
    "  socket.once('connect', () => finish(true));",
    '  socket.setTimeout(600, () => finish(false));',
    '});',
    'Promise.all([',
    '  connect({port: ' + address.port + ", host: '127.0.0.1'}),",
    '  connect({port: ' + address.port + ", host: '10.0.2.2'}),",
    '  connect({path: ' + JSON.stringify(socketPath) + '})',
    ']).then(([tcp, gateway, unix]) => console.log(JSON.stringify({',
    '  read: attempt(() => fs.readFileSync(file)),',
    '  write: attempt(() => fs.writeFileSync(file, "changed")),',
    '  tcp, gateway, unix,',
    '  own: attempt(() => fs.writeFileSync(process.env.CODEX_HOME + "/allowed", "allowed")),',
    '})));',
  ].join('\n');
  writeFileSync(join(root, 'codex'), command, { mode: 0o700 });
  const environment = { ...process.env };
  t.after(() => {
    process.env = environment;
  });
  process.env.PATH = [root, process.env.PATH].join(delimiter);
  process.env.HOME = root;
  delete process.env.CODEX_HOME;
  process.env.DATA_DIR = dataDir;
  const generate = () =>
    runLocalGenerator({
      provider: 'codex',
      args: [],
      profileEnv: ['CODEX_HOME'],
      prompt: '',
      failureMessage: 'Sandbox probe failed',
    });
  assert.deepEqual(JSON.parse(await generate()), {
    read: false,
    write: false,
    tcp: false,
    gateway: false,
    unix: false,
    own: true,
  });
  assert.equal(readFileSync(privateFile, 'utf8'), 'canary');

  const alias = join(root, 'profile-alias');
  symlinkSync(everyday, alias);
  process.env.CODEX_HOME = alias;
  await assert.rejects(generate(), /dedicated AI CLI profile/);
});

test('the data directory reports paths that Docker cannot mount as a configuration error', () => {
  assert.throws(
    () => dataDirectory({ DATA_DIR: '/tmp/coverage,state' }),
    /DATA_DIR without commas/,
  );
});

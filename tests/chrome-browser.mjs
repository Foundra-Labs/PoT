import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function chromeBin() {
  const listed = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  return listed.find(path => path && existsSync(path)) || '';
}

async function getJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
  if (!response.ok) throw new Error(url + ' ' + response.status);
  return response.json();
}

function waitForExit(proc, timeoutMs) {
  if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve(true);
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      proc.off('exit', onExit);
      resolve(false);
    }, timeoutMs);
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    proc.once('exit', onExit);
  });
}

/** SIGTERM, then SIGKILL. Throws if the child is still alive after both waits. */
async function killChild(proc) {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  try { proc.kill('SIGTERM'); } catch { /* already gone */ }
  if (await waitForExit(proc, 2000)) return;
  try { proc.kill('SIGKILL'); } catch { /* already gone */ }
  if (!(await waitForExit(proc, 2000))) throw new Error('Chrome did not exit');
}

async function launchChrome() {
  const bin = chromeBin();
  assert.ok(bin, 'google-chrome is required');
  const port = 9200 + Math.floor(Math.random() * 500);
  const profile = mkdtempSync(join(tmpdir(), 'pot-chrome-'));
  let busDir;
  try {
    busDir = mkdtempSync(join(tmpdir(), 'pot-chrome-bus-'));
  } catch (error) {
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* already gone */ }
    throw error;
  }
  const env = { ...process.env };
  // A non-unix session address makes Chrome retry D-Bus for longer than this
  // wait, so the debugging port never opens. A missing socket fails at once.
  // Each launch gets its own path so parallel tests do not share a socket.
  env.DBUS_SESSION_BUS_ADDRESS = 'unix:path=' + join(busDir, 'bus');
  const proc = spawn(bin, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run',
    '--disable-crash-reporter', '--remote-allow-origins=*', '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`,
  ], { stdio: ['ignore', 'ignore', 'pipe'], env });
  let stderr = '';
  proc.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-400); });
  proc.on('error', () => {});
  const forgetProfile = () => {
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* already gone */ }
    try { rmSync(busDir, { recursive: true, force: true }); } catch { /* already gone */ }
  };
  let ws;
  let send = async () => { throw new Error('Chrome is not connected'); };
  try {
    let version;
    for (let i = 0; i < 80; i += 1) {
      if (proc.exitCode !== null) break;
      try { version = await getJson(`http://127.0.0.1:${port}/json/version`); break; } catch { await new Promise(resolve => setTimeout(resolve, 150)); }
    }
    if (!version) {
      const detail = proc.exitCode !== null ? ' exit ' + proc.exitCode : '';
      throw new Error('google-chrome did not open a debugging port' + detail + (stderr ? ': ' + stderr.trim() : ''));
    }
    ws = new WebSocket(version.webSocketDebuggerUrl);
    ws.addEventListener('error', () => {});
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('chrome websocket did not open')), 8000);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); });
      ws.addEventListener('error', error => { clearTimeout(timer); reject(error); });
    });
    let id = 0;
    const pending = new Map();
    ws.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) pending.get(message.id)(message);
    });
    send = async function send(method, params = {}, sessionId) {
      const messageId = ++id;
      ws.send(JSON.stringify(sessionId ? { id: messageId, method, params, sessionId } : { id: messageId, method, params }));
      const message = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timed out waiting for ' + method)), 20000);
        pending.set(messageId, value => { clearTimeout(timer); resolve(value); });
      });
      if (message.error) throw new Error(method + ' ' + message.error.message);
      return message.result;
    };
    return {
      send, async stop() {
        try { await send('Browser.close'); } catch { /* Chrome may already be gone */ }
        try { ws.close(); } catch { /* already closed */ }
        await killChild(proc);
        forgetProfile();
      },
    };
  } catch (error) {
    try { ws?.close(); } catch { /* not open */ }
    await killChild(proc).catch(() => {});
    forgetProfile();
    throw error;
  }
}

export async function browser() {
  try {
    return await launchChrome();
  } catch {
    return await launchChrome();
  }
}

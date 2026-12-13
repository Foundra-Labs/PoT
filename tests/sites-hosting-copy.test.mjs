import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sites } from '../scripts/vite/sites-vite-plugin.ts';

test('closeBundle skips a missing .openai/hosting.json and copies it when present', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pot-sites-'));
  try {
    const plugin = sites();
    plugin.configResolved({ root, command: 'build' });
    await plugin.closeBundle();
    await assert.rejects(readFile(join(root, 'dist', '.openai', 'hosting.json')), error => error.code === 'ENOENT');
    await mkdir(join(root, '.openai'), { recursive: true });
    await writeFile(join(root, '.openai', 'hosting.json'), '{"ok":true}\n');
    await plugin.closeBundle();
    assert.equal(await readFile(join(root, 'dist', '.openai', 'hosting.json'), 'utf8'), '{"ok":true}\n');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

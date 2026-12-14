import { execFile } from 'child_process';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { promisify } from 'util';
import { afterEach, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

it.each([
  { mode: 'web', args: [] },
  { mode: 'electron', args: ['--electron'] },
])('keeps tsx loading the generated standalone entry ($mode)', async ({ args }) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'purplemux-post-build-'));
  roots.push(root);
  const standalone = path.join(root, '.next', 'standalone');
  await fs.mkdir(standalone, { recursive: true });
  await fs.mkdir(path.join(root, 'scripts'));
  const script = path.join(root, 'scripts', 'post-build.js');
  await fs.copyFile(path.resolve('scripts/post-build.js'), script);
  const entry = path.join(standalone, 'server.js');
  const generated = 'module.exports = "generated standalone";\n';
  await fs.writeFile(entry, generated);
  await fs.writeFile(path.join(standalone, 'server.ts'), 'module.exports = "custom server";\n');

  const load = () => execFileAsync(process.execPath, [
    '--import', require.resolve('tsx'), '-e', 'console.log(require(process.argv[1]))', entry,
  ]);
  expect((await load()).stdout.trim()).toBe('custom server');
  await execFileAsync(process.execPath, [script, ...args]);
  expect(await fs.readFile(entry, 'utf8')).toBe(generated);
  expect((await load()).stdout.trim()).toBe('generated standalone');
});

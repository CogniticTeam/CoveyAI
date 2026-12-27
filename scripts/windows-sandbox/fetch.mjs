#!/usr/bin/env node
// Puts Microsoft's sandbox launcher where the Windows package and the checks look for it. Works on macOS too, where the installer is built.
// Only wxc-exec.exe is taken out of the official npm package, and only if both checksums match.
//   node scripts/windows-sandbox/fetch.mjs            for packaging: does nothing (and cleans up) while the sandbox is off
//   node scripts/windows-sandbox/fetch.mjs --check [x64|arm64]   for the checks on a real Windows
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { WINDOWS_SANDBOX_VERIFIED } from '../../packages/core/src/tools/windows-sandbox.js';

const PACKAGE = {
  url: 'https://registry.npmjs.org/@microsoft/mxc-sdk/-/mxc-sdk-1.3.0.tgz',
  sha512: 'E8JQKWf3D5E82lvrNF6UiCyR5NDjK7jXOokg7zZWWGmDhLTHZJ1K67Xr7XKgpfWimKEn82UJDPPHqca2WWzQ2Q==',
};
const PROGRAMS = { x64: 'mdaX86KbFkMu1uU7M5MCrLVUz3dQUmqYFUFuQxG8G7U=', arm64: 'MozJvJUTpAkbDDXGMPaY3QIYBGk1iReWRtb+jVcwyRI=' };
const root = fileURLToPath(new URL('../../', import.meta.url)), folder = join(root, 'packages/desktop/native/build/windows'), target = join(folder, 'wxc-exec.exe');
const digest = (algorithm, data) => createHash(algorithm).update(data).digest('base64');

const check = process.argv[2] === '--check', arch = (check && process.argv[3]) || 'x64'; // the installer is x64 only
if (!PROGRAMS[arch]) throw new Error(`No launcher for ${arch}`);
rmSync(folder, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });
if (!check && !WINDOWS_SANDBOX_VERIFIED) {
  console.log('The Windows command sandbox is off: its launcher is left out of the package.');
} else {
  const response = await fetch(PACKAGE.url);
  if (!response.ok) throw new Error(`Download failed: ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  if (digest('sha512', archive) !== PACKAGE.sha512) throw new Error('The package does not match its checksum');
  const work = mkdtempSync(join(folder, 'unpack-')), member = `package/bin/${arch}/wxc-exec.exe`;
  try {
    writeFileSync(join(work, 'package.tgz'), archive);
    execFileSync('tar', ['-xzf', 'package.tgz', member], { cwd: work });
    if (digest('sha256', readFileSync(join(work, member))) !== PROGRAMS[arch]) throw new Error('The launcher does not match its checksum');
    renameSync(join(work, member), target);
  } finally { rmSync(work, { recursive: true, force: true }); }
  console.log(`Ready: ${target} (${arch})`);
}

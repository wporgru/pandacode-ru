#!/usr/bin/env node
/*
 * Patches an upstream PandaCode checkout's src-tauri/tauri.conf.json so that:
 * 1. `build.beforeBuildCommand` injects the Russian overlay (`src/inject.mjs`) into `dist/`.
 * 2. `plugins.updater.endpoints` and `plugins.updater.pubkey` point to this repository's Releases.
 *
 * Usage:
 *   node scripts/patch-tauri-conf.mjs <upstream-dir> <owner/repo> [pubkey-file]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [upstreamDir, repoSlug, pubkeyArg] = process.argv.slice(2);

if (!upstreamDir || !repoSlug) {
  console.error('Usage: node scripts/patch-tauri-conf.mjs <upstream-dir> <owner/repo> [pubkey-file]');
  process.exit(1);
}

if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repoSlug)) {
  console.error(`Invalid GitHub repository slug: ${repoSlug}`);
  process.exit(1);
}

const upstreamAbs = resolve(upstreamDir);
const confPath = resolve(upstreamAbs, 'src-tauri', 'tauri.conf.json');
const conf = JSON.parse(readFileSync(confPath, 'utf8'));

const injectAbs = join(packageRoot, 'src', 'inject.mjs');
const injectRel = relative(upstreamAbs, injectAbs).replaceAll('\\', '/');
const injectTarget = /\s/.test(injectRel) ? injectAbs.replaceAll('\\', '/') : injectRel;
if (/\s/.test(injectTarget)) {
  console.error(`Inject script path must not contain spaces on Windows cmd /C: ${injectTarget}`);
  process.exit(1);
}
conf.build = conf.build ?? {};
const baseBuildCmd = (conf.build.beforeBuildCommand || 'npm run build').trim();
if (!baseBuildCmd.includes('inject.mjs')) {
  conf.build.beforeBuildCommand = `${baseBuildCmd} && node ${injectTarget} dist`;
}

const pubkeyPath = pubkeyArg ? resolve(pubkeyArg) : join(packageRoot, 'updater-pubkey.txt');
const pubkey = readFileSync(pubkeyPath, 'utf8').trim();
if (!pubkey || !pubkey.startsWith('dW50cnVzdGVk')) {
  console.error(`Invalid Tauri updater public key in ${pubkeyPath}`);
  process.exit(1);
}

conf.plugins = conf.plugins ?? {};
conf.plugins.updater = conf.plugins.updater ?? {};
conf.plugins.updater.endpoints = [
  `https://github.com/${repoSlug}/releases/latest/download/latest.json`,
];
conf.plugins.updater.pubkey = pubkey;

writeFileSync(confPath, `${JSON.stringify(conf, null, 2)}\n`, 'utf8');
console.log(`Patched ${confPath}`);
console.log(`  beforeBuildCommand: ${conf.build.beforeBuildCommand}`);
console.log(`  updater.endpoints:  ${conf.plugins.updater.endpoints.join(', ')}`);
console.log(`  updater.pubkey:     ${pubkey.slice(0, 24)}... (${pubkey.length} chars)`);

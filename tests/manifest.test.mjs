import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readJson(relative) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relative), 'utf8'));
}

test('package.json declares the bundle patch, client half and display exports', () => {
  const pkg = readJson('package.json');
  assert.equal(typeof pkg.name, 'string');
  assert.match(pkg.name, /^[a-z0-9-]+$/);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.equal(typeof pkg.dsh.client.immediately, 'boolean');
  assert.ok(Array.isArray(pkg.dsh.client.inject) && pkg.dsh.client.inject.length > 0);
  for (const entry of ['index.js', 'client.js', 'cordis.patch.yml', 'icon.svg']) {
    assert.ok(pkg.files.includes(entry), `files must include ${entry}`);
  }
  assert.equal(pkg.exports['.'], './index.js');
  assert.equal(pkg.exports['./client'], './client.js');
  assert.equal(pkg.exports['./icon'], './icon.svg');
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json');
});

test('cordis.patch.yml inserts one row that points at this package', () => {
  const patch = fs.readFileSync(path.join(ROOT, 'cordis.patch.yml'), 'utf8');
  const pkg = readJson('package.json');
  assert.match(patch, /- insert:/);
  assert.match(patch, /id: enter-send-guard/);
  assert.ok(patch.includes(`name: '${pkg.name}'`));
});

test('host index.js exports an empty apply (feature is client-side)', () => {
  const source = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');
  assert.match(source, /export function apply\(\)/);
});

test('locale files carry localized plugin metadata', () => {
  for (const locale of ['zh', 'en']) {
    const data = readJson(`locale/${locale}.json`);
    assert.equal(typeof data.meta.title, 'string');
    assert.ok(data.meta.title.length > 0, `${locale} meta.title must not be empty`);
    assert.equal(typeof data.meta.description, 'string');
    assert.ok(data.meta.description.length > 0, `${locale} meta.description must not be empty`);
  }
  const zh = readJson('locale/zh.json');
  assert.match(zh.meta.title, /[\u4e00-\u9fa5]/);
});

test('icon.svg is a valid, small SVG document', () => {
  const iconPath = path.join(ROOT, 'icon.svg');
  const stat = fs.statSync(iconPath);
  assert.ok(stat.size > 0 && stat.size < 256 * 1024);
  const icon = fs.readFileSync(iconPath, 'utf8').trim();
  assert.match(icon, /^<svg[\s>]/);
  assert.match(icon, /viewBox="0 0 64 64"/);
  assert.match(icon, /<\/svg>$/);
});

test('client.js is a module-loader factory keyed by the package name', () => {
  const pkg = readJson('package.json');
  const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8');
  assert.match(client, /window\.__ModuleLoader__\.load\(/);
  assert.ok(client.includes(`id: '${pkg.name}'`), 'client module id must equal package name');
  assert.match(client, /factory:/);
  assert.match(client, /inject = \['slots'\]/);
  assert.match(client, /slots\.inject\('shell\.overlay'/);
  assert.match(client, /slots\.inject\('plugins\.bundle\.config'/);
  assert.ok(client.includes(`key: PKG_NAME`), 'config card key must be the bundle package name');
});

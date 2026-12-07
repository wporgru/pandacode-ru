import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const dictionary = JSON.parse(readFileSync(new URL('../ru/ru.json', import.meta.url), 'utf8'));
const overrides = JSON.parse(readFileSync(new URL('../ru/overrides.json', import.meta.url), 'utf8'));
dictionary.ui = { ...dictionary.ui, ...(overrides.ui ?? {}) };
dictionary.backend = { ...dictionary.backend, ...(overrides.backend ?? {}) };
const patterns = JSON.parse(readFileSync(new URL('../ru/patterns.json', import.meta.url), 'utf8'));
globalThis.__PANDA_RU__ = dictionary;
globalThis.__PANDA_RU_PATTERNS__ = patterns;
const require = createRequire(import.meta.url);
delete require.cache[require.resolve('../src/ru.js')];
const ru = require('../src/ru.js');

const placeholders = value => (String(value).match(/\{\d+\}/g) ?? []).sort().join(',');

test('exact UI strings are translated', () => {
  assert.equal(ru.translate('Settings'), 'Настройки');
  assert.equal(ru.translate('New task'), 'Новая задача');
  assert.equal(ru.translate('No tasks yet'), 'Задач пока нет');
});

test('leading and trailing whitespace is preserved', () => {
  assert.equal(ru.translate('  Search  '), '  Поиск  ');
  assert.equal(ru.translate('\nNew task\n'), '\nНовая задача\n');
});

test('internal whitespace and curly apostrophes are normalized on lookup', () => {
  assert.equal(ru.translate('New\n  task'), 'Новая задача');
  assert.equal(
    ru.translate("If PandaCode crashes, it restarts itself, pausing after repeated crashes. It won\u2019t restart if you force it to quit or the system ends it."),
    ru.translate("If PandaCode crashes, it restarts itself, pausing after repeated crashes. It won't restart if you force it to quit or the system ends it."),
  );
});

test('unknown strings fall back to null (English)', () => {
  assert.equal(ru.translate('A string that is not in the dictionary'), null);
  assert.equal(ru.translate('PandaCode'), null);
});

test('Russian text is never translated again', () => {
  assert.equal(ru.translate('Настройки'), null);
  assert.equal(ru.translate('Мой проект'), null);
});

test('placeholder templates keep the value', () => {
  assert.equal(ru.translate('Remove foo?'), 'Убрать foo?');
  assert.equal(ru.translate('1 changed files'), '1 файл с изменениями');
});

test('ambiguous placeholder-only patterns are ignored', () => {
  assert.equal(ru.translate('foo'), null);
  assert.equal(ru.translate('{0}'), null);
});

test('backend error strings are translated too', () => {
  assert.equal(ru.translate('Sign-in cancelled.'), 'Вход отменен.');
});

test('every catalog value is non-empty and keeps placeholder signatures', () => {
  const problems = [];
  for (const section of ['ui', 'backend']) {
    for (const [key, value] of Object.entries(dictionary[section])) {
      if (typeof value !== 'string' || !value.trim()) {
        problems.push(`${section}: empty value for ${JSON.stringify(key)}`);
        continue;
      }
      if (placeholders(key) !== placeholders(value)) {
        problems.push(`${section}: placeholder mismatch for ${JSON.stringify(key)}`);
      }
    }
  }
  assert.deepEqual(problems.slice(0, 20), []);
  assert.ok(Object.keys(dictionary.ui).length > 3000, 'UI catalog is unexpectedly small');
  assert.ok(Object.keys(dictionary.backend).length > 1000, 'backend catalog is unexpectedly small');
});

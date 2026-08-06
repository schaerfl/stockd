import { describe, expect, test } from 'bun:test';
import { compareVersions, entriesSince, selectEntries } from './changelog';
import { CHANGELOG, CURRENT_VERSION } from '../changelog';
import pkg from '../../../package.json';

describe('compareVersions', () => {
  test('equal versions compare to 0', () => {
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
  });

  test('compares numerically, not lexicographically', () => {
    expect(compareVersions('1.10.0', '1.9.0')).toBe(1);
  });

  test('major version dominates', () => {
    expect(compareVersions('2.0.0', '1.9.9')).toBe(1);
  });

  test('missing parts count as 0', () => {
    expect(compareVersions('1.1', '1.1.0')).toBe(0);
  });
});

describe('entriesSince', () => {
  test('null seen returns exactly the newest entry', () => {
    const result = entriesSince(null);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe(CHANGELOG[0]);
  });

  test('current version returns nothing', () => {
    expect(entriesSince(CURRENT_VERSION)).toEqual([]);
  });

  test('a version older than every entry returns all entries', () => {
    expect(entriesSince('0.0.1')).toHaveLength(CHANGELOG.length);
  });

  test('an unknown version returns exactly the newest entry', () => {
    const result = entriesSince('nonsense');
    expect(result).toHaveLength(1);
    expect(result[0]).toBe(CHANGELOG[0]);
  });
});

describe('selectEntries across several releases', () => {
  const bullets = { en: ['x'], de: ['x'] };
  const entries = [
    { version: '1.3.0', date: '2026-08-06', ...bullets },
    { version: '1.2.0', date: '2026-07-06', ...bullets },
    { version: '1.1.0', date: '2026-06-06', ...bullets },
  ];

  test('returns every release the user missed, newest first', () => {
    expect(selectEntries(entries, '1.1.0').map((e) => e.version)).toEqual(['1.3.0', '1.2.0']);
  });

  test('returns nothing when the user is current', () => {
    expect(selectEntries(entries, '1.3.0')).toEqual([]);
  });

  test('a pruned version still yields everything newer than it', () => {
    expect(selectEntries(entries, '1.0.0').map((e) => e.version)).toEqual(['1.3.0', '1.2.0', '1.1.0']);
  });

  test('no stored version yields only the newest, not the backlog', () => {
    expect(selectEntries(entries, null).map((e) => e.version)).toEqual(['1.3.0']);
  });

  test('an empty changelog yields nothing', () => {
    expect(selectEntries([], null)).toEqual([]);
  });
});

describe('CHANGELOG integrity', () => {
  test('newest entry matches package.json version', () => {
    expect(CHANGELOG[0].version).toBe(pkg.version);
  });

  test('entries are ordered newest first', () => {
    for (let i = 0; i < CHANGELOG.length - 1; i++) {
      expect(compareVersions(CHANGELOG[i].version, CHANGELOG[i + 1].version)).toBe(1);
    }
  });

  test('versions are unique', () => {
    const versions = CHANGELOG.map((e) => e.version);
    expect(new Set(versions).size).toBe(versions.length);
  });

  test('every entry has non-empty en/de bullets of equal length', () => {
    for (const entry of CHANGELOG) {
      expect(entry.en.length).toBeGreaterThan(0);
      expect(entry.de.length).toBe(entry.en.length);
    }
  });

  test('every date is an ISO date', () => {
    for (const entry of CHANGELOG) {
      expect(entry.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
});

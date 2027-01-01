import { describe, expect, test } from 'bun:test';
import en from '../i18n/en.json';
import { daysLeft, expiringFirst, expiryLabel, isExpiring } from './expiry';

const now = new Date(2026, 11, 28, 23, 30); // late in the evening, local time
const t = (key: string, params: Record<string, string> = {}) =>
  Object.entries(params).reduce((s, [k, v]) => s.replace(`{{${k}}}`, v), (en as Record<string, string>)[key] ?? key);

describe('expiry dates', () => {
  test('days are calendar days, whatever the time and across a new year', () => {
    expect(daysLeft('2026-12-28', now)).toBe(0);
    expect(daysLeft('2026-12-29', now)).toBe(1);
    expect(daysLeft('2027-01-04', now)).toBe(7);
    expect(daysLeft('2026-12-27', new Date(2026, 11, 28, 0, 5))).toBe(-1);
    // The clocks change on 28 March 2027 in Europe.
    expect(daysLeft('2027-03-29', new Date(2027, 2, 27, 12))).toBe(2);
  });

  test('expiring means within a week or past, and not used up', () => {
    const on = (expires_on: string | null, quantity = 1) => isExpiring({ quantity, expires_on }, now);
    expect([on('2027-01-04'), on('2026-01-01')]).toEqual([true, true]);
    expect([on('2027-01-05'), on(null), on('2026-12-28', 0)]).toEqual([false, false, false]);
  });

  test('the most urgent item comes first', () => {
    const item = (name: string, expires_on: string | null) => ({ name, expires_on, quantity: 1 });
    const items = [item('Milk', '2026-12-30'), item('Rice', null), item('Ham', '2026-12-26'), item('Cream', '2026-12-30')];
    expect(expiringFirst(items, now).map((i) => i.name)).toEqual(['Ham', 'Cream', 'Milk']);
  });

  test('labels', () => {
    const label = (date: string) => expiryLabel(date, t, 'en', now);
    expect(label('2026-12-28')).toBe('Use today');
    expect(label('2026-12-29')).toBe('Use by tomorrow');
    expect(label('2027-01-02')).toBe('5 days left');
    expect(label('2026-12-24')).toBe('Expired Dec 24');
    expect(label('2027-03-14')).toBe('Best before Mar 14');
    expect(label('2028-03-14')).toBe('Best before Mar 14, 2028');
  });
});

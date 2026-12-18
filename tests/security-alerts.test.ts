import { describe, expect, test } from 'bun:test';
import type { AlertRule } from '../src/shared';
import { shouldTriggerAlert } from '../src/server/alerts';
import { isPathAllowedByRobots } from '../src/server/collector';
import { UnsafeUrlError, isPrivateOrReservedIp, validatePublicHttpUrl } from '../src/server/security';

describe('SSRF protection, robots.txt & alert rules', () => {
  test('isPrivateOrReservedIp catches loopback, RFC1918, metadata, and IPv6 local addresses', () => {
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('10.20.30.40')).toBe(true);
    expect(isPrivateOrReservedIp('172.16.5.1')).toBe(true);
    expect(isPrivateOrReservedIp('192.168.1.10')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('fe80::1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);
    expect(isPrivateOrReservedIp('2606:4700:4700::1111')).toBe(false);
  });

  test('validatePublicHttpUrl blocks private hosts, credentials, and non-HTTP schemes', async () => {
    await expect(validatePublicHttpUrl('http://localhost:8787/api/health')).rejects.toBeInstanceOf(UnsafeUrlError);
    await expect(validatePublicHttpUrl('http://127.0.0.1/data.csv')).rejects.toBeInstanceOf(UnsafeUrlError);
    await expect(validatePublicHttpUrl('http://169.254.169.254/latest/meta-data')).rejects.toBeInstanceOf(UnsafeUrlError);
    await expect(validatePublicHttpUrl('https://user:pass@example.gov/data.json')).rejects.toBeInstanceOf(UnsafeUrlError);
    await expect(validatePublicHttpUrl('ftp://example.gov/data.csv')).rejects.toBeInstanceOf(UnsafeUrlError);

    const safe = await validatePublicHttpUrl('https://example.gov/open-data.csv', { resolveDns: false });
    expect(safe.toString()).toBe('https://example.gov/open-data.csv');
  });

  test('isPathAllowedByRobots enforces longest prefix Allow vs Disallow', () => {
    const rules = { disallow: ['/private', '/export/'], allow: ['/export/public.csv'] };
    expect(isPathAllowedByRobots('/public.csv', rules)).toBe(true);
    expect(isPathAllowedByRobots('/private/secret.json', rules)).toBe(false);
    expect(isPathAllowedByRobots('/export/data.csv', rules)).toBe(false);
    expect(isPathAllowedByRobots('/export/public.csv', rules)).toBe(true);
  });

  test('shouldTriggerAlert honors severity, ignoreRemovedOnly, and schema changes', () => {
    const baseRule: AlertRule = {
      id: 1,
      sourceId: 's1',
      channel: 'log',
      target: 'Local alert inbox',
      enabled: true,
      minSeverity: 'high',
      notifyOnSchema: true,
      ignoreRemovedOnly: true,
      createdAt: '2026-12-18T00:00:00Z',
      lastTriggeredAt: null,
      lastStatus: null,
      lastError: null,
    };

    const emptySchema = { addedColumns: [], removedColumns: [] };
    expect(shouldTriggerAlert(baseRule, { severity: 'medium', added: 0, modified: 0, removed: 3, schemaChanges: emptySchema })).toBe(false);
    expect(shouldTriggerAlert(baseRule, { severity: 'low', added: 2, modified: 0, removed: 0, schemaChanges: emptySchema })).toBe(false);
    expect(shouldTriggerAlert(baseRule, { severity: 'high', added: 0, modified: 1, removed: 0, schemaChanges: emptySchema })).toBe(true);
    expect(
      shouldTriggerAlert(baseRule, {
        severity: 'low',
        added: 0,
        modified: 0,
        removed: 0,
        schemaChanges: { addedColumns: ['new_col'], removedColumns: [] },
      }),
    ).toBe(true);
  });
});

import type {
  AlertChannel,
  AlertDelivery,
  AlertRule,
  ChangeEvent,
  SchemaChange,
  Severity,
  Source,
} from '../shared';
import { USER_AGENT } from './catalog';
import {
  deleteAlert,
  getAlert,
  getSource,
  insertAlert,
  insertAlertDelivery,
  listAlertDeliveries,
  listAlerts,
  updateAlert,
} from './db';
import { hasSchemaChanges } from './diff';
import { validatePublicHttpUrl } from './security';

const SEVERITY_RANK: Record<Severity, number> = {
  low: 1,
  medium: 2,
  high: 3,
};

export function shouldTriggerAlert(
  rule: AlertRule,
  event: {
    severity: Severity;
    added: number;
    modified: number;
    removed: number;
    schemaChanges: SchemaChange;
  },
): boolean {
  if (!rule.enabled) return false;
  const schemaChanged = hasSchemaChanges(event.schemaChanges);
  if (rule.ignoreRemovedOnly && event.added === 0 && event.modified === 0 && event.removed > 0 && !(rule.notifyOnSchema && schemaChanged)) {
    return false;
  }
  if (rule.notifyOnSchema && schemaChanged) return true;
  return SEVERITY_RANK[event.severity] >= SEVERITY_RANK[rule.minSeverity];
}

export async function deliverAlert(
  rule: AlertRule,
  source: Pick<Source, 'id' | 'name' | 'agency' | 'jurisdiction' | 'license' | 'url'>,
  change: ChangeEvent | null,
  options: { isTest?: boolean } = {},
): Promise<AlertDelivery> {
  const deliveredAt = new Date().toISOString();
  const summary = options.isTest
    ? `Test notification for ${source.name}`
    : change
      ? `${source.name}: ${change.headline}`
      : `Notification for ${source.name}`;

  const payload = {
    event: options.isTest ? 'dataset.test' : 'dataset.changed',
    deliveredAt,
    source: {
      id: source.id,
      name: source.name,
      agency: source.agency,
      jurisdiction: source.jurisdiction,
      license: source.license,
      url: source.url,
    },
    change: change
      ? {
          id: change.id,
          fromVersion: change.fromVersion,
          toVersion: change.toVersion,
          fromSnapshotId: change.fromSnapshotId,
          toSnapshotId: change.toSnapshotId,
          detectedAt: change.detectedAt,
          severity: change.severity,
          headline: change.headline,
          added: change.added,
          modified: change.modified,
          removed: change.removed,
          schemaChanges: change.schemaChanges,
          sampleItems: change.items.slice(0, 10),
        }
      : null,
  };

  if (rule.channel === 'log') {
    const id = insertAlertDelivery({
      alertId: rule.id,
      sourceId: source.id,
      changeId: change?.id ?? null,
      channel: 'log',
      target: 'Local alert inbox',
      deliveredAt,
      status: 'sent',
      httpStatus: null,
      error: null,
      summary,
    });
    updateAlert(rule.id, { lastTriggeredAt: deliveredAt, lastStatus: 'logged', lastError: null });
    return {
      id,
      alertId: rule.id,
      sourceId: source.id,
      changeId: change?.id ?? null,
      channel: 'log',
      target: 'Local alert inbox',
      deliveredAt,
      status: 'sent',
      httpStatus: null,
      error: null,
      summary,
    };
  }

  let httpStatus: number | null = null;
  let error: string | null = null;
  let status: 'sent' | 'failed' = 'failed';

  try {
    const safeUrl = await validatePublicHttpUrl(rule.target);
    const response = await fetch(safeUrl.toString(), {
      method: 'POST',
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'user-agent': USER_AGENT,
        'x-civicdata-event': options.isTest ? 'dataset.test' : 'dataset.changed',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    httpStatus = response.status;
    if (response.ok) {
      status = 'sent';
    } else {
      error = `Webhook answered HTTP ${response.status}.`;
    }
  } catch (err: any) {
    error = (err?.message ?? 'Webhook delivery failed.').slice(0, 300);
  }

  const id = insertAlertDelivery({
    alertId: rule.id,
    sourceId: source.id,
    changeId: change?.id ?? null,
    channel: 'webhook',
    target: rule.target,
    deliveredAt,
    status,
    httpStatus,
    error,
    summary,
  });
  updateAlert(rule.id, {
    lastTriggeredAt: deliveredAt,
    lastStatus: status === 'sent' ? `HTTP ${httpStatus}` : 'failed',
    lastError: error,
  });

  return {
    id,
    alertId: rule.id,
    sourceId: source.id,
    changeId: change?.id ?? null,
    channel: 'webhook',
    target: rule.target,
    deliveredAt,
    status,
    httpStatus,
    error,
    summary,
  };
}

export async function dispatchAlertsForChange(source: Source, change: ChangeEvent): Promise<void> {
  const rules = listAlerts(source.id).filter((rule) => shouldTriggerAlert(rule, change));
  if (rules.length === 0) return;
  await Promise.all(
    rules.map((rule) =>
      deliverAlert(rule, source, change).catch((err) => {
        console.warn(`[alerts] Failed alert #${rule.id} for ${source.id}:`, err);
      }),
    ),
  );
}

export async function createAlertRule(input: Record<string, unknown>): Promise<AlertRule> {
  const sourceId = typeof input.sourceId === 'string' ? input.sourceId.trim() : '';
  const source = getSource(sourceId);
  if (!source) throw new Error('That source does not exist.');

  const channel: AlertChannel = input.channel === 'log' ? 'log' : 'webhook';
  let target = typeof input.target === 'string' ? input.target.trim() : '';
  if (channel === 'webhook') {
    const safeUrl = await validatePublicHttpUrl(target);
    target = safeUrl.toString();
  } else {
    target = 'Local alert inbox';
  }

  const minSeverity: Severity =
    input.minSeverity === 'high' || input.minSeverity === 'medium' ? input.minSeverity : 'low';
  const notifyOnSchema = input.notifyOnSchema !== false;
  const ignoreRemovedOnly = Boolean(input.ignoreRemovedOnly);
  const id = insertAlert({
    sourceId,
    channel,
    target,
    enabled: input.enabled !== false,
    minSeverity,
    notifyOnSchema,
    ignoreRemovedOnly,
    createdAt: new Date().toISOString(),
  });
  const created = getAlert(id);
  if (!created) throw new Error('Could not create alert rule.');
  return created;
}

export { deleteAlert, getAlert, listAlertDeliveries, listAlerts, updateAlert };

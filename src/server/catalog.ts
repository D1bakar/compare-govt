import type { Source } from '../shared';

export interface BuiltinDefinition {
  id: string;
  name: string;
  agency: string;
  jurisdiction: string;
  category: string;
  license: string;
  description: string;
  url: string;
  homepage: string;
  color: string;
  glyph: string;
  parser: string;
  intervalMinutes: number;
}

export const BUILTINS: BuiltinDefinition[] = [
  {
    id: 'usgs-earthquakes',
    name: 'Significant Earthquakes',
    agency: 'U.S. Geological Survey',
    jurisdiction: 'Global',
    category: 'Environment',
    license: 'U.S. Public Domain',
    description:
      'Earthquakes of magnitude 5.0 or higher recorded anywhere in the world during the current UTC month. USGS can revise magnitude, location and review status after the first report.',
    url: 'https://earthquake.usgs.gov/fdsnws/event/1/query',
    homepage: 'https://earthquake.usgs.gov/earthquakes/map/',
    color: '#C4562E',
    glyph: 'activity',
    parser: 'usgs',
    intervalMinutes: 15,
  },
  {
    id: 'federal-register',
    name: 'Federal Register: Proposed Rules',
    agency: 'National Archives and Records Administration',
    jurisdiction: 'United States',
    category: 'Regulations',
    license: 'U.S. Public Domain',
    description:
      'Proposed rules published in the Federal Register during the current UTC month. Agencies open these proposals to public comment before a rule can become final.',
    url: 'https://www.federalregister.gov/api/v1/documents.json',
    homepage: 'https://www.federalregister.gov/',
    color: '#2C55C9',
    glyph: 'scroll',
    parser: 'fedreg',
    intervalMinutes: 60,
  },
  {
    id: 'fda-food-recalls',
    name: 'Food Enforcement Reports',
    agency: 'U.S. Food and Drug Administration',
    jurisdiction: 'United States',
    category: 'Public health',
    license: 'U.S. Public Domain',
    description:
      'The 40 most recent food and dietary supplement enforcement reports from openFDA, including recalling firms, classifications and current status. Reports leave this window as newer ones arrive.',
    url: 'https://api.fda.gov/food/enforcement.json?limit=40&sort=report_date:desc',
    homepage: 'https://www.fda.gov/safety/recalls-market-withdrawals-safety-alerts',
    color: '#187C68',
    glyph: 'shield',
    parser: 'fda',
    intervalMinutes: 180,
  },
  {
    id: 'nyc-311',
    name: '311 Service Requests',
    agency: 'New York City Office of Technology and Innovation',
    jurisdiction: 'New York City',
    category: 'Local services',
    license: 'NYC Open Data Terms',
    description:
      'The 20 newest service requests in the NYC311 public dataset, from potholes to heat complaints, with agency, location and resolution status. Requests leave this window as newer ones arrive.',
    url: 'https://data.cityofnewyork.us/resource/erm2-nwe9.json?$limit=20&$order=created_date%20DESC',
    homepage: 'https://data.cityofnewyork.us/Social-Services/311-Service-Requests-from-2010-to-Present/erm2-nwe9',
    color: '#7250B8',
    glyph: 'building',
    parser: 'nyc311',
    intervalMinutes: 15,
  },
  {
    id: 'uk-petitions',
    name: 'Open Petitions',
    agency: 'UK Parliament',
    jurisdiction: 'United Kingdom',
    category: 'Civic participation',
    license: 'Open Parliament Licence',
    description:
      'The 25 open petitions to the UK Parliament with the most signatures, including live signature counts, government responses and scheduled debate dates.',
    url: 'https://petition.parliament.uk/petitions.json?state=open',
    homepage: 'https://petition.parliament.uk/petitions?state=open',
    color: '#A36A12',
    glyph: 'landmark',
    parser: 'petitions',
    intervalMinutes: 30,
  },
];

export const CATEGORY_COLORS: Record<string, string> = {
  Regulations: '#2C55C9',
  'Public health': '#187C68',
  Environment: '#C4562E',
  'Local services': '#7250B8',
  'Civic participation': '#A36A12',
  Economy: '#3A6B4C',
  Other: '#56636D',
};

export const CATEGORIES = [
  'Regulations',
  'Public health',
  'Environment',
  'Local services',
  'Civic participation',
  'Economy',
  'Other',
];

export const CUSTOM_GLYPHS: Record<string, string> = {
  Regulations: 'scroll',
  'Public health': 'shield',
  Environment: 'leaf',
  'Local services': 'building',
  'Civic participation': 'landmark',
  Economy: 'chart',
  Other: 'feed',
};

function monthStartDate(date: Date): string {
  return `${date.toISOString().slice(0, 8)}01`;
}

/** Built-in sources tied to a calendar window get a fresh URL each time they are checked. */
export function resolveLiveUrl(source: Pick<Source, 'parser' | 'url'>, at = new Date()): string {
  if (source.parser === 'usgs') {
    const monthStart = monthStartDate(at);
    return `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&starttime=${monthStart}T00:00:00Z&minmagnitude=5.0&orderby=time&limit=500`;
  }
  if (source.parser === 'fedreg') {
    const monthStart = monthStartDate(at);
    return `https://www.federalregister.gov/api/v1/documents.json?per_page=200&order=newest&conditions%5Bpublication_date%5D%5Bgte%5D=${monthStart}&conditions%5Btype%5D%5B%5D=PRORULE`;
  }
  return source.url;
}

export function builtinToSource(def: BuiltinDefinition, now: string): Source {
  return {
    id: def.id,
    name: def.name,
    agency: def.agency,
    jurisdiction: def.jurisdiction,
    category: def.category,
    description: def.description,
    url: resolveLiveUrl({ parser: def.parser, url: def.url }, new Date(now)),
    homepage: def.homepage,
    color: def.color,
    glyph: def.glyph,
    parser: def.parser,
    format: 'json',
    paginationMode: 'none',
    maxRecords: 500,
    itemsPath: null,
    idField: null,
    titleField: null,
    ignoredFields: [],
    license: def.license,
    paused: false,
    intervalMinutes: def.intervalMinutes,
    builtin: true,
    status: 'pending',
    lastCheckedAt: null,
    lastChangedAt: null,
    nextCheckAt: null,
    lastError: null,
    lastResult: null,
    createdAt: now,
  };
}

export interface BackfillRequest {
  url: string;
  capturedAt: string;
  detectedAt: string;
  note: string;
}

function utcDateMinus(daysAgo: number): string {
  const now = new Date();
  const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysAgo));
  return date.toISOString().slice(0, 10);
}

/**
 * Rebuild a short series of real past views from official archive queries.
 * These are marked "backfill" in the archive so they are never mistaken for live captures.
 */
export function buildBackfillRequests(source: Pick<Source, 'id' | 'parser'>): BackfillRequest[] {
  const requests: BackfillRequest[] = [];

  if (source.id === 'usgs-earthquakes') {
    for (let daysAgo = 6; daysAgo >= 1; daysAgo--) {
      const day = utcDateMinus(daysAgo);
      const next = utcDateMinus(daysAgo - 1);
      const monthStart = `${day.slice(0, 8)}01`;
      const url = `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&starttime=${monthStart}T00:00:00Z&endtime=${next}T00:00:00Z&minmagnitude=5.0&orderby=time&limit=500`;
      requests.push({
        url,
        capturedAt: `${next}T00:00:00Z`,
        detectedAt: `${next}T00:00:00Z`,
        note: `Backfilled from the USGS event archive: M5.0+ earthquakes from ${monthStart} through ${day} (UTC).`,
      });
    }
  }

  if (source.id === 'federal-register') {
    for (let daysAgo = 6; daysAgo >= 1; daysAgo--) {
      const day = utcDateMinus(daysAgo);
      const monthStart = `${day.slice(0, 8)}01`;
      const url = `https://www.federalregister.gov/api/v1/documents.json?per_page=200&order=newest&conditions%5Bpublication_date%5D%5Bgte%5D=${monthStart}&conditions%5Bpublication_date%5D%5Blte%5D=${day}&conditions%5Btype%5D%5B%5D=PRORULE`;
      requests.push({
        url,
        capturedAt: `${day}T23:59:00Z`,
        detectedAt: `${day}T23:59:00Z`,
        note: `Backfilled from the Federal Register archive: proposed rules published from ${monthStart} through ${day}.`,
      });
    }
  }

  return requests;
}

export const USER_AGENT = 'CivicDataObservatory/1.0 (public-interest data monitor)';

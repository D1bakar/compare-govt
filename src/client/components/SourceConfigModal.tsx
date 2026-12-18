import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Plus, Save, X } from 'lucide-react';
import type { PaginationMode, Source, SourceFormat } from '../../shared';
import { api } from '../lib';

interface SourceConfigModalProps {
  mode: 'create' | 'edit';
  initialSource?: Source;
  onClose: () => void;
  onSaved: (id: string, name: string) => void;
}

const CATEGORY_OPTIONS = [
  'Regulations',
  'Public health',
  'Environment',
  'Local services',
  'Civic participation',
  'Economy',
  'Other',
];

const INTERVAL_OPTIONS = [
  { value: 15, label: 'Every 15 minutes' },
  { value: 30, label: 'Every 30 minutes' },
  { value: 60, label: 'Every hour' },
  { value: 180, label: 'Every 3 hours' },
  { value: 360, label: 'Every 6 hours' },
  { value: 720, label: 'Every 12 hours' },
  { value: 1440, label: 'Once a day' },
];

const FORMAT_OPTIONS: { value: SourceFormat; label: string }[] = [
  { value: 'auto', label: 'Auto-detect (JSON, CSV, TSV)' },
  { value: 'json', label: 'JSON feed or API' },
  { value: 'csv', label: 'CSV file' },
  { value: 'tsv', label: 'TSV (tab-separated)' },
];

const PAGINATION_OPTIONS: { value: PaginationMode; label: string }[] = [
  { value: 'none', label: 'Single request' },
  { value: 'socrata', label: 'Socrata SODA ($limit / $offset)' },
  { value: 'ckan', label: 'CKAN DataStore (limit / offset)' },
  { value: 'offset', label: 'Generic API (limit / offset)' },
];

const MAX_RECORD_OPTIONS = [100, 500, 1000, 2500, 5000];

export function SourceConfigModal({ mode, initialSource, onClose, onSaved }: SourceConfigModalProps) {
  const isEdit = mode === 'edit' && Boolean(initialSource);
  const isBuiltin = Boolean(initialSource?.builtin);

  const [name, setName] = useState(initialSource?.name ?? '');
  const [url, setUrl] = useState(initialSource?.url ?? '');
  const [category, setCategory] = useState(initialSource?.category ?? 'Other');
  const [agency, setAgency] = useState(initialSource?.agency ?? '');
  const [jurisdiction, setJurisdiction] = useState(initialSource?.jurisdiction ?? '');
  const [license, setLicense] = useState(initialSource?.license ?? '');
  const [format, setFormat] = useState<SourceFormat>(initialSource?.format ?? 'auto');
  const [paginationMode, setPaginationMode] = useState<PaginationMode>(initialSource?.paginationMode ?? 'none');
  const [maxRecords, setMaxRecords] = useState(initialSource?.maxRecords ?? 500);
  const [intervalMinutes, setIntervalMinutes] = useState(initialSource?.intervalMinutes ?? 60);
  const [itemsPath, setItemsPath] = useState(initialSource?.itemsPath ?? '');
  const [idField, setIdField] = useState(initialSource?.idField ?? '');
  const [titleField, setTitleField] = useState(initialSource?.titleField ?? '');
  const [ignoredFields, setIgnoredFields] = useState((initialSource?.ignoredFields ?? []).join(', '));
  const [showAdvanced, setShowAdvanced] = useState(
    Boolean(
      initialSource?.itemsPath ||
        initialSource?.idField ||
        initialSource?.titleField ||
        (initialSource?.ignoredFields?.length ?? 0) > 0 ||
        (initialSource?.paginationMode && initialSource.paginationMode !== 'none'),
    ),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const nameRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busyRef.current) onCloseRef.current();
    };
    document.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    nameRef.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError('');
    if (name.trim().length < 2) {
      setError('Give the source a name (at least 2 characters).');
      nameRef.current?.focus();
      return;
    }
    if (!isBuiltin && !url.trim()) {
      setError('Enter the public JSON, CSV, or TSV URL for this source.');
      return;
    }
    setBusy(true);
    try {
      const payload: Record<string, unknown> = {
        name: name.trim(),
        category,
        agency: agency.trim(),
        jurisdiction: jurisdiction.trim(),
        license: license.trim(),
        intervalMinutes,
        ignoredFields: ignoredFields.trim(),
      };
      if (!isBuiltin) {
        payload.url = url.trim();
        payload.format = format;
        payload.paginationMode = paginationMode;
        payload.maxRecords = maxRecords;
        payload.itemsPath = itemsPath.trim();
        payload.idField = idField.trim();
        payload.titleField = titleField.trim();
      }

      if (isEdit && initialSource) {
        await api(`/api/sources/${encodeURIComponent(initialSource.id)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        onSaved(initialSource.id, name.trim());
      } else {
        const result = await api<{ id: string }>('/api/sources', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onSaved(result.id, name.trim());
      }
    } catch (err: any) {
      setError(err?.message || (isEdit ? 'Could not save changes.' : 'Could not add that source.'));
      setBusy(false);
    }
  };

  return createPortal(
    <div
      className="overlay overlay-center"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="source-modal-title">
        <header className="modal-head">
          <div>
            <p className="modal-kicker">{isEdit ? 'Source settings' : 'Watch another public feed'}</p>
            <h2 id="source-modal-title">{isEdit ? 'Edit source' : 'Add a source'}</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label="Close source dialog">
            <X size={19} />
          </button>
        </header>

        <form className="source-form" onSubmit={submit} noValidate>
          <p className="modal-intro">
            {isEdit
              ? 'Adjust schedule, license metadata, or normalization options. Changes apply to the next sweep.'
              : 'Point us to a public JSON, CSV, or TSV feed. We fetch it now, save a baseline copy, and check it on your schedule.'}
          </p>

          {error && (
            <div className="form-error" role="alert">
              <strong>{isEdit ? 'Settings could not be saved.' : 'That source could not be added.'}</strong>
              <p>{error}</p>
            </div>
          )}

          <div className="form-grid">
            <div className="field">
              <label htmlFor="source-name">Source name</label>
              <input
                ref={nameRef}
                id="source-name"
                type="text"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="e.g. City budget notices"
                maxLength={80}
                autoComplete="off"
                required
              />
            </div>

            <div className="field">
              <label htmlFor="source-category">Category</label>
              <div className="select-wrap">
                <select id="source-category" value={category} onChange={(event) => setCategory(event.target.value)}>
                  {CATEGORY_OPTIONS.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
                <ChevronDown size={16} aria-hidden="true" />
              </div>
            </div>

            {!isBuiltin && (
              <div className="field field-wide">
                <label htmlFor="source-url">Public feed URL</label>
                <input
                  id="source-url"
                  type="url"
                  inputMode="url"
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                  placeholder="https://example.gov/data/report.csv"
                  maxLength={2000}
                  autoComplete="off"
                  spellCheck={false}
                  required
                />
                <p className="field-hint">
                  Supports public JSON, CSV, TSV, Socrata, and CKAN URLs. Fetched server-side with robots.txt and public-network checks.
                </p>
              </div>
            )}

            {!isBuiltin && (
              <div className="field">
                <label htmlFor="source-format">Data format</label>
                <div className="select-wrap">
                  <select
                    id="source-format"
                    value={format}
                    onChange={(event) => setFormat(event.target.value as SourceFormat)}
                  >
                    {FORMAT_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={16} aria-hidden="true" />
                </div>
              </div>
            )}

            <div className="field">
              <label htmlFor="source-interval">Check schedule</label>
              <div className="select-wrap">
                <select
                  id="source-interval"
                  value={intervalMinutes}
                  onChange={(event) => setIntervalMinutes(Number(event.target.value))}
                >
                  {INTERVAL_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <ChevronDown size={16} aria-hidden="true" />
              </div>
            </div>

            <div className="field">
              <label htmlFor="source-agency">Agency or publisher</label>
              <input
                id="source-agency"
                type="text"
                value={agency}
                onChange={(event) => setAgency(event.target.value)}
                placeholder="Optional"
                maxLength={100}
                autoComplete="off"
              />
            </div>

            <div className="field">
              <label htmlFor="source-jurisdiction">Jurisdiction</label>
              <input
                id="source-jurisdiction"
                type="text"
                value={jurisdiction}
                onChange={(event) => setJurisdiction(event.target.value)}
                placeholder="Optional"
                maxLength={80}
                autoComplete="off"
              />
            </div>

            <div className="field field-wide">
              <label htmlFor="source-license">Data license</label>
              <input
                id="source-license"
                type="text"
                value={license}
                onChange={(event) => setLicense(event.target.value)}
                placeholder="e.g. Public Domain, CC-BY 4.0, Open Government Licence"
                maxLength={120}
                autoComplete="off"
              />
            </div>
          </div>

          <button
            type="button"
            className="advanced-toggle"
            aria-expanded={showAdvanced}
            onClick={() => setShowAdvanced((value) => !value)}
          >
            <ChevronDown size={15} className={showAdvanced ? 'rotated' : ''} aria-hidden="true" />
            Advanced options
            <span>Pagination, record limits, IDs, and ignored columns</span>
          </button>

          {showAdvanced && (
            <div className="advanced-fields">
              <div className="form-grid">
                {!isBuiltin && (
                  <>
                    <div className="field">
                      <label htmlFor="source-pagination">API pagination</label>
                      <div className="select-wrap">
                        <select
                          id="source-pagination"
                          value={paginationMode}
                          onChange={(event) => setPaginationMode(event.target.value as PaginationMode)}
                        >
                          {PAGINATION_OPTIONS.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                        <ChevronDown size={16} aria-hidden="true" />
                      </div>
                    </div>
                    <div className="field">
                      <label htmlFor="source-max-records">Max tracked records</label>
                      <div className="select-wrap">
                        <select
                          id="source-max-records"
                          value={maxRecords}
                          onChange={(event) => setMaxRecords(Number(event.target.value))}
                        >
                          {MAX_RECORD_OPTIONS.map((count) => (
                            <option key={count} value={count}>
                              Up to {count.toLocaleString('en-US')} records
                            </option>
                          ))}
                        </select>
                        <ChevronDown size={16} aria-hidden="true" />
                      </div>
                    </div>
                    <div className="field">
                      <label htmlFor="source-items-path">JSON items path</label>
                      <input
                        id="source-items-path"
                        type="text"
                        value={itemsPath}
                        onChange={(event) => setItemsPath(event.target.value)}
                        placeholder="e.g. result.records"
                        autoComplete="off"
                        spellCheck={false}
                      />
                      <p className="field-hint">Ignored for CSV/TSV; auto-detected if empty.</p>
                    </div>
                    <div className="field">
                      <label htmlFor="source-id-field">ID field / column</label>
                      <input
                        id="source-id-field"
                        type="text"
                        value={idField}
                        onChange={(event) => setIdField(event.target.value)}
                        placeholder="e.g. id or unique_key"
                        autoComplete="off"
                        spellCheck={false}
                      />
                      <p className="field-hint">Key used to match edited rows across versions.</p>
                    </div>
                    <div className="field">
                      <label htmlFor="source-title-field">Title field / column</label>
                      <input
                        id="source-title-field"
                        type="text"
                        value={titleField}
                        onChange={(event) => setTitleField(event.target.value)}
                        placeholder="e.g. title"
                        autoComplete="off"
                        spellCheck={false}
                      />
                    </div>
                  </>
                )}

                <div className="field field-wide">
                  <label htmlFor="source-ignored-fields">Ignored columns / fields</label>
                  <input
                    id="source-ignored-fields"
                    type="text"
                    value={ignoredFields}
                    onChange={(event) => setIgnoredFields(event.target.value)}
                    placeholder="e.g. fetched_at, last_sync, etag"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <p className="field-hint">
                    Comma-separated fields stripped during normalization so volatile timestamps do not create noise diffs.
                  </p>
                </div>
              </div>
            </div>
          )}

          {!isEdit && (
            <div className="modal-note">
              <Plus size={15} aria-hidden="true" />
              <p>
                We track up to <b>{maxRecords.toLocaleString('en-US')} records</b> and up to <b>8 MB</b> per response. Raw copies are gzip-archived with SHA-256 checksums.
              </p>
            </div>
          )}

          <footer className="modal-foot">
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? (
                <>
                  <span className="spinner spinner-light" aria-hidden="true" /> {isEdit ? 'Saving…' : 'Fetching feed…'}
                </>
              ) : isEdit ? (
                <>
                  <Save size={15} /> Save settings
                </>
              ) : (
                'Start monitoring'
              )}
            </button>
          </footer>
        </form>
      </div>
    </div>,
    document.body,
  );
}

import { useRef, useState } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, Smartphone } from 'lucide-react';
import { triggerJsonDownload } from '@/src/core/db/backup';
import { requestGoogleApisOriginPermission } from '@/src/core/extension/browserBridge';
import { useTranslation } from '@/src/core/i18n';
import {
  PORTABLE_BYTES, parseLibrary, serializeLibrary, type PortableLibrary,
} from '@/src/core/sync/portableCodec';
import {
  exportPortable, mergePortable, receivePortable, sendPortable, type ImportSummary,
} from '@/src/core/sync/portableExchange';

type Preview = { library: PortableLibrary; report: ImportSummary; includeNew: boolean };

const button = 'ky-btn-secondary inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-medium disabled:opacity-50';

export function PortableExchange({ connected, syncing }: { connected: boolean; syncing: boolean }) {
  const { t, formatDate, formatTime } = useTranslation();
  const file = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<Preview>();
  const [upload, setUpload] = useState<PortableLibrary>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  function cancel() {
    setPreview(undefined);
    setUpload(undefined);
    setMessage('');
  }

  async function run(action: () => Promise<void>, invalidFile = false) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      await action();
    } catch {
      setMessage(t(invalidFile ? 'portable.invalid' : 'portable.error'));
    } finally {
      setBusy(false);
    }
  }

  async function prepare(drive: boolean) {
    const data = await exportPortable();
    if (!data.items.length) return setMessage(t('portable.empty'));
    if (drive) return setUpload(data);
    const text = serializeLibrary(data);
    triggerJsonDownload('kumoyomi-portable-browser-v1.json', JSON.parse(text), true);
    setMessage(t('portable.saved', { count: data.items.length }));
  }

  async function review(library: PortableLibrary, includeNew: boolean) {
    const report = await mergePortable(library, includeNew);
    setPreview({ library, report, includeNew });
  }

  async function openFile(input: File) {
    if (input.size > PORTABLE_BYTES) throw new RangeError();
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await input.arrayBuffer());
    await review(parseLibrary(text), false);
  }

  async function drive(data?: PortableLibrary) {
    if (!(await requestGoogleApisOriginPermission())) return setMessage(t('sync.errorPermissionDenied'));
    if (data) {
      await sendPortable(data);
      setMessage(t('portable.uploaded', { count: data.items.length }));
      setUpload(undefined);
    } else {
      const library = await receivePortable();
      if (library) await review(library, false);
      else setMessage(t('portable.noFile'));
    }
  }

  async function apply(current: Preview) {
    const report = await mergePortable(current.library, current.includeNew, true);
    setMessage(t('portable.success', { favorites: report.favoriteChanges, progress: report.progressChanges })
      + (report.deferred ? ' · ' + t('portable.waiting', { count: report.deferred }) : ''));
    setPreview(undefined);
  }

  return (
    <details className="ky-surface group rounded-2xl border p-4 sm:p-5" data-exchange="android">
      <summary className="ky-heading cursor-pointer text-sm font-semibold">
        <Smartphone className="ky-muted mx-2 inline h-4 w-4 stroke-[1.75]" />
        {t('portable.title')}
      </summary>
      <div className="mt-3 space-y-3 text-xs leading-relaxed">
        <p className="ky-muted">{t('portable.description')}</p>
        <input ref={file} type="file" accept=".json,application/json" hidden onChange={event => {
          const chosen = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (chosen) void run(() => openFile(chosen), true);
        }} />
        {!upload && !preview && (
          <>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={button} disabled={busy} onClick={() => void run(() => prepare(false))}>
                <ArrowDownToLine size={15} />{t('portable.export')}
              </button>
              <button type="button" className={button} disabled={busy} onClick={() => file.current?.click()}>
                <ArrowUpFromLine size={15} />{t('portable.import')}
              </button>
              {connected && <>
                <button type="button" className={button} disabled={busy || syncing} onClick={() => void run(() => prepare(true))}>
                  {t('portable.push')}
                </button>
                <button type="button" className={button} disabled={busy || syncing} onClick={() => void run(() => drive())}>
                  {t('portable.pull')}
                </button>
              </>}
            </div>
            {!connected && <p className="ky-muted">{t('portable.driveHint')}</p>}
          </>
        )}
        {upload && <div className="ky-surface-2 space-y-3 rounded-xl border p-4">
          <p>{t('portable.sendCount', { count: upload.items.length })}</p>
          <p className="ky-muted">{t('portable.protection')}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={busy || syncing || !connected} onClick={() => void run(() => drive(upload))}>
              {t('portable.push')}
            </button>
            <button type="button" className={button} disabled={busy} onClick={cancel}>{t('portable.cancel')}</button>
          </div>
        </div>}
        {preview && <div data-exchange-preview className="ky-surface-2 space-y-3 rounded-xl border p-4">
          <p className="ky-muted">{t('portable.date', { date: formatDate(preview.library.exportedAt) + ' · ' + formatTime(preview.library.exportedAt) })}</p>
          <p className="ky-heading font-semibold">{t('portable.preview', {
            matched: preview.report.matched, favorites: preview.report.favoriteChanges, progress: preview.report.progressChanges,
          })}</p>
          <p>{t('portable.skips', { missing: preview.report.unmatched.length, skipped: preview.report.skippedProgress })}</p>
          {preview.report.deferred > 0 && <p>{t('portable.waiting', { count: preview.report.deferred })}</p>}
          {(preview.includeNew || preview.report.unmatched.length > 0) && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={preview.includeNew} disabled={busy}
                onChange={event => {
                  const value = event.currentTarget.checked;
                  setPreview({ ...preview, includeNew: value });
                  void run(async () => {
                    try {
                      await review(preview.library, value);
                    } catch (error) {
                      setPreview(preview);
                      throw error;
                    }
                  });
                }} />
              {t('portable.new')}
            </label>
          )}
          {preview.report.unmatched.length > 0 && <details>
            <summary className="cursor-pointer">{t('portable.more')}</summary>
            <ul className="ky-muted mt-2 max-h-32 overflow-y-auto break-words">
              {preview.report.unmatched.map((title, index) => <li key={index}>{title}</li>)}
            </ul>
          </details>}
          <p className="ky-muted">{t('portable.extra')}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="ky-btn-primary rounded-full px-4 py-2 font-semibold disabled:opacity-50"
              disabled={busy || syncing || !(preview.report.favoriteChanges || preview.report.progressChanges || preview.report.deferred)}
              onClick={() => void run(() => apply(preview))}>{t('portable.apply')}</button>
            <button type="button" className={button} disabled={busy} onClick={cancel}>{t('portable.cancel')}</button>
          </div>
        </div>}
        {(busy || message) && <p role="status" className="ky-heading">{busy ? t('portable.busy') : message}</p>}
      </div>
    </details>
  );
}

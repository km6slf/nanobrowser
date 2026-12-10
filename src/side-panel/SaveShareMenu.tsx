// The header's Save or share menu: the open conversation as a file, or through the system's share window. A screenshot
// of this tab's page goes with it only when the user ticks the box, which starts unticked every time the menu opens.
import { useEffect, useRef, useState } from 'react';
import { t } from '@src/ui/i18n';
import { ShareIcon } from '@src/ui/icons';
import { captureFiles, captureHtml, captureName, type Capture } from './capture';

export interface SaveShareProps {
  /** The panel's tab: its page is the one the screenshot shows. */
  tabId: number;
  title: string;
  /** The conversation as Markdown, with the export's file name. */
  transcript: () => Promise<{ filename: string; markdown: string }>;
  download: (filename: string, data: Blob) => void;
}

export function SaveShareMenu({ tabId, title, transcript, download }: SaveShareProps) {
  const [open, setOpen] = useState(false);
  const [withScreenshot, setWithScreenshot] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !box.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  const capture = async (): Promise<{ capture: Capture; filename: string }> => {
    const { filename, markdown } = await transcript();
    let screenshot: string | undefined;
    if (withScreenshot) {
      try {
        const tab = await chrome.tabs.get(tabId);
        screenshot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      } catch {
        setNote(t('saveShare.noScreenshot'));
      }
    }
    return { capture: { title, markdown, screenshot, at: new Date() }, filename };
  };

  const save = async () => {
    setBusy(true);
    setNote(null);
    try {
      const { capture: c, filename } = await capture();
      if (c.screenshot) {
        download(captureName(filename, '.html'), new Blob([captureHtml(c)], { type: 'text/html' }));
      } else {
        download(filename, new Blob([c.markdown], { type: 'text/markdown' }));
      }
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const share = async () => {
    setBusy(true);
    setNote(null);
    try {
      const { capture: c, filename } = await capture();
      const files = captureFiles(c, filename);
      if (navigator.canShare?.({ files })) {
        try {
          // The system's share window: nothing is sent until the user picks where to.
          await navigator.share({ files, title: c.title });
          setOpen(false);
        } catch (error) {
          if ((error as Error)?.name !== 'AbortError') setNote(t('saveShare.failed'));
        }
        return;
      }
      // No share window here: the conversation goes to the clipboard, and the picture, when asked for, is saved.
      await navigator.clipboard.writeText(c.markdown);
      if (c.screenshot) download(files[1].name, files[1]);
      setNote(c.screenshot ? t('saveShare.copiedAndSaved') : t('saveShare.copied'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative" ref={box}>
      <button
        type="button"
        title={t('saveShare.title')}
        aria-label={t('saveShare.title')}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="flex size-7 items-center justify-center rounded-lg text-nb-muted transition-colors hover:bg-nb-surface hover:text-nb-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-nb-accent"
        onClick={() => {
          setOpen(o => !o);
          setWithScreenshot(false);
          setNote(null);
        }}>
        <ShareIcon />
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label={t('saveShare.title')}
          className="absolute right-0 top-8 z-20 w-64 rounded-xl border border-nb-border bg-nb-bg p-3 text-sm shadow-lg">
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={withScreenshot}
              onChange={event => setWithScreenshot(event.target.checked)}
            />
            <span>{t('saveShare.screenshot')}</span>
          </label>
          <p className="mt-1 text-xs text-nb-muted">{t('saveShare.contains')}</p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              disabled={busy}
              className="flex-1 rounded-lg border border-nb-border px-2 py-1 hover:bg-nb-surface disabled:opacity-40"
              onClick={() => void save()}>
              {t('saveShare.save')}
            </button>
            <button
              type="button"
              disabled={busy}
              className="flex-1 rounded-lg border border-nb-border px-2 py-1 hover:bg-nb-surface disabled:opacity-40"
              onClick={() => void share()}>
              {t('saveShare.share')}
            </button>
          </div>
          {note ? (
            <p role="status" className="mt-2 text-xs text-nb-muted">
              {note}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

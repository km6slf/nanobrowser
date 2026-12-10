// Save or share: the conversation as Markdown, and, only when the user ticks it, a screenshot of the page in this tab.
// Saved, the two are one HTML file that opens in any browser (the picture inside it); shared, they are two files for the
// system's share window, which sends nothing until the user picks where to.

export interface Capture {
  title: string;
  /** The conversation, as the export writes it. */
  markdown: string;
  /** A PNG data URL of the page, when the user asked for one. */
  screenshot?: string;
  /** When it was captured. */
  at: Date;
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** One self-contained page: no script, no remote resource; the conversation as plain text, the picture inline. */
export function captureHtml(capture: Capture): string {
  const title = escapeHtml(capture.title);
  const when = escapeHtml(capture.at.toLocaleString());
  const picture =
    capture.screenshot && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(capture.screenshot)
      ? `<figure><img src="${capture.screenshot}" alt="Screenshot of the page"><figcaption>The page when this was saved</figcaption></figure>\n`
      : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
body { font: 15px/1.5 system-ui, sans-serif; max-width: 60rem; margin: 2rem auto; padding: 0 1rem; color: #1f2328; }
h1 { font-size: 1.4rem; margin-bottom: 0; }
.when { color: #59636e; margin-top: .25rem; }
figure { margin: 1.5rem 0; }
img { max-width: 100%; border: 1px solid #d1d9e0; border-radius: 6px; }
figcaption { color: #59636e; font-size: .85rem; }
pre { white-space: pre-wrap; word-wrap: break-word; background: #f6f8fa; border-radius: 6px; padding: 1rem; }
</style>
</head>
<body>
<h1>${title}</h1>
<p class="when">${when}</p>
${picture}<pre>${escapeHtml(capture.markdown)}</pre>
</body>
</html>
`;
}

/** The file name for a capture: the export's name with another ending. */
export function captureName(exportFilename: string, ending: string): string {
  return exportFilename.replace(/\.md$/, '') + ending;
}

/** The share window's files: the conversation as text, and the picture when there is one. */
export function captureFiles(capture: Capture, exportFilename: string): File[] {
  const files = [new File([capture.markdown], captureName(exportFilename, '.txt'), { type: 'text/plain' })];
  if (capture.screenshot) files.push(dataUrlFile(capture.screenshot, captureName(exportFilename, '.png')));
  return files;
}

export function dataUrlFile(dataUrl: string, name: string): File {
  const [head, body] = dataUrl.split(',', 2);
  const type = /^data:([^;]+)/.exec(head)?.[1] ?? 'image/png';
  return new File([Uint8Array.from(atob(body ?? ''), c => c.charCodeAt(0))], name, { type });
}

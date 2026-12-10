import { describe, expect, it } from 'vitest';
import { captureFiles, captureHtml, captureName } from '../capture';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const at = new Date(Date.UTC(2026, 11, 9, 18, 0));

describe('save or share', () => {
  it('saves the conversation as text, with no picture unless one was asked for', () => {
    const html = captureHtml({ title: 'Cheapest ESP32-C5', markdown: '**You:** find it', at });
    expect(html).toContain('<pre>**You:** find it</pre>');
    expect(html).not.toContain('<img');
  });

  it('puts the screenshot inside the page', () => {
    const html = captureHtml({ title: 't', markdown: 'm', screenshot: PNG, at });
    expect(html).toContain(`<img src="${PNG}"`);
  });

  it('keeps page text as text: no markup, script or remote resource gets in', () => {
    const html = captureHtml({
      title: '<script>alert(1)</script>',
      markdown: '<img src=x onerror=alert(1)> </pre><script>steal()</script>',
      screenshot: 'javascript:alert(1)',
      at,
    });
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain("default-src 'none'");
  });

  it('shares the conversation as a text file, and the picture only when there is one', () => {
    expect(captureName('Cheapest ESP32-C5.md', '.html')).toBe('Cheapest ESP32-C5.html');
    const plain = captureFiles({ title: 't', markdown: 'm', at }, 'chat.md');
    expect(plain.map(f => [f.name, f.type])).toEqual([['chat.txt', 'text/plain']]);
    const both = captureFiles({ title: 't', markdown: 'm', screenshot: PNG, at }, 'chat.md');
    expect(both.map(f => [f.name, f.type])).toEqual([
      ['chat.txt', 'text/plain'],
      ['chat.png', 'image/png'],
    ]);
  });
});

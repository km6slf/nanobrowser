// Attention: when a run needs the user, or finishes, while no panel of its conversation is in view, a system
// notification says so. Its text is the extension's own words and a site the extension read from the tab; never page or
// model text. A click opens the side panel on the run's tab and brings the tab to the front. Notifications need a
// permission the user may not have allowed yet; without it, the toolbar badge is the only signal.
import { siteOf } from '@src/browser-control';
import type { OpenPrompt } from '@src/ui/protocol';

/**
 * A notification's id carries its tab: the click must open the panel synchronously, inside the user's gesture, and the
 * worker may have stopped and started again since the notification was shown, so no lookup can come before it.
 */
export function notificationId(base: string, tabId: number | undefined): string {
  return tabId === undefined ? base : `${base}@tab${tabId}`;
}

export function tabOfNotificationId(id: string): number | undefined {
  const match = /@tab(\d+)$/.exec(id);
  return match ? Number(match[1]) : undefined;
}

/** What the last click on a notification did, for checking by hand (the worker's storage.session). */
export const NOTIFY_CLICK_KEY = 'nb.notifyClick';

const NEEDS: Record<string, (site: string) => string> = {
  'write-card': site => `Nanobrowser asks before it changes something on ${site}.`,
  handover: site => `Nanobrowser needs you: a step on ${site} is yours to do.`,
  'ask-takeover': site => `Nanobrowser needs you to do a step on ${site}.`,
  'ask-input': () => 'Nanobrowser has a question for you.',
  'save-file': () => 'Nanobrowser asks before it saves a file.',
  confirm: () => 'Nanobrowser has a question for you.',
};

async function siteOfTab(tabId: number | undefined): Promise<string> {
  if (tabId === undefined) return 'this site';
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  return siteOf(tab?.url ?? '') || 'this site';
}

export async function notifyNeeds(prompt: OpenPrompt, fallbackTab: number | undefined): Promise<void> {
  const tabId = prompt.tabId ?? fallbackTab;
  const site = await siteOfTab(tabId);
  await show(`needs-${prompt.id}`, (NEEDS[prompt.kind] ?? NEEDS.confirm)(site), tabId);
}

/**
 * An outside agent (the MCP bridge) started working in a tab. The client's name is what its program reported when it
 * connected, cut short; the rest is the extension's own words. A click opens the side panel on that tab.
 */
export async function notifyOutside(conversationId: string, client: string, tabId: number): Promise<void> {
  const name =
    client
      .replace(/[^\p{L}\p{N} ._-]/gu, '')
      .trim()
      .slice(0, 40) || 'An outside agent';
  const site = await siteOfTab(tabId);
  await show(
    `outside-${conversationId}`,
    `${name} is using the browser on ${site}. Click to watch it in the side panel.`,
    tabId,
  );
}

export async function notifyFinished(conversationId: string, ok: boolean, tabId: number | undefined): Promise<void> {
  await show(
    `done-${conversationId}`,
    ok ? 'Nanobrowser finished the task.' : 'Nanobrowser stopped before finishing.',
    tabId,
  );
}

async function show(base: string, message: string, tabId: number | undefined): Promise<void> {
  if (!globalThis.chrome?.notifications) return;
  await chrome.notifications
    .create(notificationId(base, tabId), {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('/icon-128.png'),
      title: 'Nanobrowser',
      message,
    })
    .catch(() => undefined);
}

export function clearNotification(id: string): void {
  void chrome.notifications?.clear(id).catch(() => undefined);
}

function onClicked(id: string): void {
  const tabId = tabOfNotificationId(id);
  clearNotification(id);
  if (tabId === undefined) return;
  // A click is a user gesture: the panel opens here, synchronously, as on a click on the toolbar icon. The tab has no
  // panel until one is enabled on it (the manifest sets no default path), so it is enabled first, as openPanel does.
  void chrome.sidePanel.setOptions({ tabId, path: 'sidepanel.html', enabled: true });
  const record = (opened: boolean, error?: string) =>
    void chrome.storage?.session
      ?.set({ [NOTIFY_CLICK_KEY]: { at: new Date().toISOString(), tabId, opened, ...(error ? { error } : {}) } })
      .catch(() => undefined);
  chrome.sidePanel
    .open({ tabId })
    .then(() => record(true))
    .catch(error => {
      console.warn('[notify] the side panel did not open from the notification', error);
      record(false, error instanceof Error ? error.message : String(error));
    });
  void chrome.tabs
    .update(tabId, { active: true })
    .then(tab => {
      if (tab?.windowId !== undefined) void chrome.windows.update(tab.windowId, { focused: true });
    })
    .catch(() => undefined);
}

/** The click listener, once chrome.notifications exists: when the worker starts, or when the user allows it later. */
function listen(): void {
  if (chrome.notifications && !chrome.notifications.onClicked.hasListener(onClicked)) {
    chrome.notifications.onClicked.addListener(onClicked);
  }
}

listen();
chrome.permissions?.onAdded.addListener(listen);

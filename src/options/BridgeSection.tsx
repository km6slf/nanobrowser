// Settings → Outside agents: the MCP bridge (nanobrowser#381). Off by default. When on, the worker connects to a bridge
// program on this computer that presents the pairing token shown here; outside agents such as coding assistants can
// then read pages in their own tabs, under the same rules as Nanobrowser's agent.
import { useState } from 'react';
import {
  BRIDGE_DEFAULT_PORT,
  DEFAULT_BRIDGE,
  DEFAULT_BRIDGE_STATUS,
  bridgeStatusStorage,
  bridgeStorage,
  isBridgePort,
  newBridgeToken,
} from '@src/store/bridge';
import type { BridgeStatus } from '@src/store/bridge';
import { Button, Input, Notice, Switch } from '@src/ui/components';
import { useStorage } from '@src/ui/hooks';
import { t } from '@src/ui/i18n';
import type { MessageKey } from '@src/ui/i18n';
import { SettingsCard, SettingsRow } from './SettingsCard';

const STATE_TEXT: Record<BridgeStatus['state'], MessageKey> = {
  off: 'bridge.state.off',
  connecting: 'bridge.state.connecting',
  connected: 'bridge.state.connected',
  refused: 'bridge.state.refused',
  unreachable: 'bridge.state.unreachable',
};

function Status({ status }: { status: BridgeStatus }) {
  const tone = status.state === 'connected' ? 'ok' : status.state === 'refused' ? 'error' : 'info';
  return (
    <Notice tone={tone}>
      {t(STATE_TEXT[status.state])}
      {status.state === 'refused' && status.detail === 'token' ? ` ${t('bridge.refused.token')}` : ''}
      {status.state === 'refused' && status.detail === 'extension' ? ` ${t('bridge.refused.extension')}` : ''}
      {status.state === 'connected' && status.clients.length > 0
        ? ` ${t('bridge.clients', { names: status.clients.map(c => c.client).join(', ') })}`
        : ''}
    </Notice>
  );
}

function Token({ token }: { token: string }) {
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <SettingsRow label={t('bridge.token')} description={t('bridge.tokenHint')}>
      <code className="max-w-full break-all rounded bg-nb-surface px-2 py-1 font-mono text-sm">
        {shown ? token : '•'.repeat(24)}
      </code>
      <Button onClick={() => setShown(s => !s)}>{shown ? t('bridge.hide') : t('bridge.show')}</Button>
      <Button
        onClick={() =>
          void navigator.clipboard.writeText(token).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          })
        }>
        {copied ? t('bridge.copied') : t('bridge.copy')}
      </Button>
      <Button onClick={() => void bridgeStorage.set(s => ({ ...s, token: newBridgeToken() }))}>
        {t('bridge.newToken')}
      </Button>
    </SettingsRow>
  );
}

function Port({ port }: { port: number }) {
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? String(port);
  const parsed = Number(value);
  return (
    <SettingsRow label={t('bridge.port')} description={t('bridge.portHint', { port: BRIDGE_DEFAULT_PORT })}>
      <Input
        aria-label={t('bridge.port')}
        inputMode="numeric"
        className="w-28"
        value={value}
        onChange={e => setDraft(e.target.value)}
        onBlur={() => {
          if (isBridgePort(parsed) && parsed !== port) void bridgeStorage.set(s => ({ ...s, port: parsed }));
          setDraft(null);
        }}
      />
    </SettingsRow>
  );
}

export function BridgeSection() {
  const settings = useStorage(bridgeStorage, DEFAULT_BRIDGE);
  const status = useStorage(bridgeStatusStorage, DEFAULT_BRIDGE_STATUS);
  const setEnabled = (on: boolean) =>
    void bridgeStorage.set(s => ({ ...s, enabled: on, token: s.token || newBridgeToken() }));
  return (
    <div className="flex flex-col gap-6">
      <h2 className="sr-only">{t('settings.nav.bridge')}</h2>
      <SettingsCard title={t('bridge.title')} description={t('bridge.description')} className="flex flex-col gap-6">
        <SettingsRow label={t('bridge.enable')} description={t('bridge.enableHint')}>
          <Switch aria-label={t('bridge.enable')} checked={settings.enabled} onChange={setEnabled} />
        </SettingsRow>
        {settings.enabled && settings.token ? (
          <>
            <Status status={status} />
            <Token token={settings.token} />
            <Port port={settings.port} />
          </>
        ) : null}
        <p className="text-sm leading-relaxed text-nb-muted">{t('bridge.rules')}</p>
        <p className="text-sm leading-relaxed text-nb-muted">{t('bridge.watch')}</p>
      </SettingsCard>
    </div>
  );
}

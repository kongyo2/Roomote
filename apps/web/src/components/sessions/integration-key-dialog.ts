export const INTEGRATION_KEY_DIALOG_HASH = '#integrations';

export function openIntegrationKeyDialog() {
  if (window.location.hash === INTEGRATION_KEY_DIALOG_HASH) return;
  window.location.hash = INTEGRATION_KEY_DIALOG_HASH;
}

export const INTEGRATION_KEYS_CHANGED_EVENT =
  'roomote:integration-keys-changed';

export function notifyIntegrationKeysChanged() {
  window.dispatchEvent(new Event(INTEGRATION_KEYS_CHANGED_EVENT));
}

const microphoneSetupKey = (accountId: string) =>
  `gather-space:media-setup:v1:${encodeURIComponent(accountId)}:microphone`;

export function hasMicrophoneSetup(accountId: string) {
  try {
    return window.localStorage.getItem(microphoneSetupKey(accountId)) === 'complete';
  } catch {
    return false;
  }
}

export function rememberMicrophoneSetup(accountId: string) {
  try {
    window.localStorage.setItem(microphoneSetupKey(accountId), 'complete');
    return true;
  } catch {
    // Media access continues when browser storage is unavailable.
    return false;
  }
}

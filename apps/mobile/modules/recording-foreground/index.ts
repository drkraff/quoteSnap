import { requireOptionalNativeModule } from 'expo-modules-core';
import { PermissionsAndroid, Platform } from 'react-native';

type FocusName = 'loss' | 'loss_transient';

type RecordingForegroundNative = {
  start: () => Promise<boolean>;
  stop: () => Promise<boolean>;
  concat: (inputs: string[], output: string) => Promise<void>;
  durationSeconds: (path: string) => Promise<number>;
  addListener: (
    event: 'onInterrupted',
    listener: (event: { focus?: FocusName }) => void,
  ) => { remove: () => void };
};

function nativeModule(): RecordingForegroundNative | null {
  if (Platform.OS !== 'android') return null;
  return requireOptionalNativeModule<RecordingForegroundNative>('RecordingForeground');
}

async function allowRecordingNotification(): Promise<void> {
  if (Platform.OS !== 'android') return;
  const version = typeof Platform.Version === 'number'
    ? Platform.Version
    : Number.parseInt(String(Platform.Version), 10);
  if (!Number.isFinite(version) || version < 33) return;
  try {
    const granted = await PermissionsAndroid.check(
      PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
    );
    if (granted) return;
    await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
  } catch {
    return;
  }
}

export async function startRecordingForeground(): Promise<void> {
  const native = nativeModule();
  if (!native) return;
  await allowRecordingNotification();
  try {
    await native.start();
  } catch {
    return;
  }
}

export async function stopRecordingForeground(): Promise<void> {
  const native = nativeModule();
  if (!native) return;
  try {
    await native.stop();
  } catch {
    return;
  }
}

export async function concatVoiceM4a(inputs: string[], output: string): Promise<void> {
  const native = nativeModule();
  if (!native) throw new Error('concat unavailable');
  await native.concat(inputs, output);
}

export async function voiceFileDurationSeconds(path: string): Promise<number> {
  const native = nativeModule();
  if (!native) return 0;
  try {
    const seconds = await native.durationSeconds(path);
    return Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  } catch {
    return 0;
  }
}

export function listenForMicCut(
  onCut: (focus: FocusName) => void,
): () => void {
  const native = nativeModule();
  if (!native) return () => {};
  const subscription = native.addListener('onInterrupted', (event) => {
    const focus = event?.focus === 'loss_transient' ? 'loss_transient' : 'loss';
    onCut(focus);
  });
  return () => subscription.remove();
}

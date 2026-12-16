import type { ExpoConfig } from 'expo/config';

const apiUrlFromEnv = process.env['EXPO_PUBLIC_API_URL'] as string | undefined;
const apiUrl = apiUrlFromEnv ?? 'http://10.0.2.2:3000';

// EAS cloud builds re-evaluate this file on the builder. If the preview
// environment is missing EXPO_PUBLIC_API_URL, extra.apiUrl would silently
// become the emulator loopback and a physical APK could not reach the API.
if (process.env['EAS_BUILD'] === 'true') {
  const trimmed = apiUrlFromEnv?.trim();
  if (!trimmed || !trimmed.startsWith('https://')) {
    throw new Error(
      'EAS builds require EXPO_PUBLIC_API_URL to be an https:// origin (Railway). See docs/EAS-ANDROID.md and docs/IOS-TESTFLIGHT.md.'
    );
  }
}

const config: ExpoConfig = {
  name: 'Vela',
  slug: 'quotesnap',
  scheme: 'quotesnap',
  version: '1.0.0',
  orientation: 'portrait',
  icon: './assets/icon.png',
  userInterfaceStyle: 'dark',
  // Root view behind React. Same as the splash so a late first frame is not white.
  backgroundColor: '#141414',
  androidStatusBar: {
    backgroundColor: '#141414',
    barStyle: 'light-content',
    translucent: false,
  },
  // Explicitly off for the first device build — WatermelonDB 0.27 JSI is more
  // stable on the old architecture. Once confirmed working, flip to true and rebuild.
  newArchEnabled: false,
  splash: {
    image: './assets/splash.png',
    resizeMode: 'contain',
    backgroundColor: '#141414',
  },
  ios: {
    supportsTablet: false,
    bundleIdentifier: 'com.quotesnap.app',
    buildNumber: '1',
    infoPlist: {
      // Scheme name only. canOpenURL still passes `sms:` with the colon.
      LSApplicationQueriesSchemes: ['sms'],
      NSMicrophoneUsageDescription:
        'Vela needs microphone access to record voice quotes.',
      UIBackgroundModes: ['audio'],
      NSCameraUsageDescription:
        'Vela needs camera access to attach job photos to a quote.',
      NSPhotoLibraryUsageDescription:
        'Vela needs photo library access to attach job photos to a quote.',
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  android: {
    adaptiveIcon: {
      foregroundImage: './assets/adaptive-icon.png',
      backgroundColor: '#141414',
    },
    package: 'com.quotesnap.app',
  },
  // No Expo web target (A-19). Product is mobile-first; the API has no CORS.
  plugins: [
    'expo-router',
    [
      'expo-av',
      {
        microphonePermission:
          'Vela needs microphone access to record voice quotes.',
      },
    ],
    [
      'expo-image-picker',
      {
        cameraPermission:
          'Vela needs camera access to attach job photos to a quote.',
        photosPermission:
          'Vela needs photo library access to attach job photos to a quote.',
      },
    ],
    // Wires WatermelonDB native Gradle into android/. disableJsi: true (camelCase,
    // not disableJSI) stops the plugin from compiling Android JSI — modern RN
    // removed JSIModulePackage / JSIModuleSpec. Keep SQLiteAdapter jsi: false
    // (apps/mobile/src/db/index.ts) and newArchEnabled: false — do not flip
    // without a native rebuild and device verification (RN 0.76).
    ['@morrowdigital/watermelondb-expo-plugin', { disableJsi: true }],
    // Pins the Android Kotlin version the WatermelonDB native build needs.
    ['expo-build-properties', { android: { kotlinVersion: '1.9.24' } }],
    './with-sms-queries',
  ],
  experiments: {
    typedRoutes: true,
  },
  extra: {
    eas: {
      // Replace after `cd apps/mobile && npx eas-cli init` (see docs/EAS-ANDROID.md).
      // The real UUID is not a secret; commit it. Do not invent a live Expo project id.
      projectId:
        (process.env['EAS_PROJECT_ID'] as string | undefined) ??
        '00000000-0000-4000-8000-000000000000',
    },
    // Populated from EXPO_PUBLIC_API_URL in apps/mobile/.env at Metro time, or
    // from the EAS preview environment at cloud build time. Falls back to the
    // Android-emulator loopback so existing emulator builds are unaffected
    // when no .env is present. Physical APKs must use Railway HTTPS — never
    // ship 10.0.2.2 (see docs/EAS-ANDROID.md).
    apiUrl,
  },
};

export default config;

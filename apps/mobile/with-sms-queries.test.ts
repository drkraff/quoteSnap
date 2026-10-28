import type { AndroidManifest } from '@expo/config-plugins';
import type { ExpoConfig } from 'expo/config';
import config from './app.config';
import withSmsQueries from './with-sms-queries';

type ManifestMod = (input: {
  modResults: AndroidManifest;
}) => Promise<{ modResults: AndroidManifest }>;

function manifestWithHttpsFilter(): AndroidManifest {
  return {
    manifest: {
      $: { 'xmlns:android': 'http://schemas.android.com/apk/res/android' },
      queries: [],
      application: [
        {
          $: { 'android:name': '.MainApplication' },
          activity: [
            {
              $: { 'android:name': '.MainActivity' },
              'intent-filter': [
                {
                  action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
                  data: [{ $: { 'android:scheme': 'https' } }],
                },
              ],
            },
          ],
        },
      ],
    },
  };
}

function intentFilterSchemes(manifest: AndroidManifest): string[] {
  const schemes: string[] = [];
  for (const application of manifest.manifest.application ?? []) {
    for (const activity of application.activity ?? []) {
      for (const filter of activity['intent-filter'] ?? []) {
        for (const data of filter.data ?? []) {
          const scheme = data.$['android:scheme'];
          if (scheme) schemes.push(scheme);
        }
      }
    }
  }
  return schemes;
}

describe('sms package visibility', () => {
  it('adds one VIEW query for the sms scheme and leaves intent filters alone', async () => {
    const configured = withSmsQueries({ name: 'Vela', slug: 'quotesnap' }) as ExpoConfig & {
      mods?: { android?: { manifest?: ManifestMod } };
    };
    const mod = configured.mods?.android?.manifest;
    if (!mod) {
      throw new Error('sms query plugin did not register a manifest mod');
    }
    const once = await mod({ modResults: manifestWithHttpsFilter() });
    const twice = await mod({ modResults: once.modResults });

    expect(twice.modResults.manifest.queries).toEqual([
      {
        intent: [
          {
            action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
            data: [{ $: { 'android:scheme': 'sms' } }],
          },
        ],
      },
    ]);
    expect(intentFilterSchemes(twice.modResults)).toEqual(['https']);
  });

  it('declares sms for iOS queries and wires the Android plugin', () => {
    expect(config.ios?.infoPlist?.LSApplicationQueriesSchemes).toEqual(['sms']);
    expect(config.plugins).toContain('./with-sms-queries');
  });
});

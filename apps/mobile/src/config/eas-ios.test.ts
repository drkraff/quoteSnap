import fs from 'fs';
import path from 'path';
import config from '../../app.config';

const easPath = path.join(__dirname, '../../eas.json');

describe('EAS iOS production config', () => {
  const raw = fs.readFileSync(easPath, 'utf8');
  const eas = JSON.parse(raw) as {
    cli?: { appVersionSource?: string };
    build?: {
      preview?: {
        distribution?: string;
        environment?: string;
        android?: { buildType?: string };
      };
      production?: {
        distribution?: string;
        environment?: string;
        autoIncrement?: boolean;
        developmentClient?: boolean;
      };
    };
  };

  it('stores app versions on EAS', () => {
    expect(eas.cli?.appVersionSource).toBe('remote');
  });

  it('ships a store production profile that bumps the build number', () => {
    const production = eas.build?.production;
    expect(production?.distribution).toBe('store');
    expect(production?.environment).toBe('production');
    expect(production?.autoIncrement).toBe(true);
    expect(production?.developmentClient).toBeUndefined();
    const submit = JSON.parse(raw) as { submit?: { production?: Record<string, never> } };
    expect(submit.submit?.production).toEqual({});
  });

  it('keeps the Android preview APK profile', () => {
    const preview = eas.build?.preview;
    expect(preview?.distribution).toBe('internal');
    expect(preview?.environment).toBe('preview');
    expect(preview?.android?.buildType).toBe('apk');
  });

  it('does not bake a Railway host or API URL into eas.json', () => {
    expect(raw).not.toMatch(/up\.railway\.app/);
    expect(raw).not.toMatch(/EXPO_PUBLIC_API_URL/);
  });

  it('declares the iOS bundle, starting build number, and privacy strings', () => {
    const infoPlist = config.ios?.infoPlist;
    expect(config.ios?.bundleIdentifier).toBe('com.quotesnap.app');
    expect(config.ios?.buildNumber).toBe('1');
    expect(infoPlist?.ITSAppUsesNonExemptEncryption).toBe(false);
    expect(infoPlist?.NSMicrophoneUsageDescription).toBe(
      'Vela needs microphone access to record voice quotes.',
    );
    expect(infoPlist?.NSCameraUsageDescription).toBe(
      'Vela needs camera access to attach job photos to a quote.',
    );
    expect(infoPlist?.NSPhotoLibraryUsageDescription).toBe(
      'Vela needs photo library access to attach job photos to a quote.',
    );
    expect(infoPlist?.LSApplicationQueriesSchemes).toEqual(['sms']);
    expect(config.extra?.eas?.projectId).toBe('00000000-0000-4000-8000-000000000000');
  });
});

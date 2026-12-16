import { useEffect } from 'react';
import { useRouter } from 'expo-router';
import { saveOnboardingProfile } from '../../src/api/onboarding';
import { useAuthStore } from '../../src/store/auth-store';

const ENABLED = process.env.EXPO_PUBLIC_E2E_BOOTSTRAP === '1';

export default function E2eBootstrap(): null {
  const router = useRouter();

  useEffect(() => {
    if (!ENABLED) {
      router.replace('/(auth)/login');
      return;
    }
    void (async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 20000);
      });
      const store = useAuthStore.getState();
      try {
        await store.register({
          email: 'e2e-contractor@example.com',
          password: 'e2e-password',
          displayName: 'E2E Contractor',
        });
      } catch {
        await store.login({
          email: 'e2e-contractor@example.com',
          password: 'e2e-password',
        });
      }
      try {
        await saveOnboardingProfile({
          trade: 'plumbing',
          hourlyRateCents: 7500,
          currencyCode: 'USD',
          unitSystem: 'imperial',
          vatPercent: 0,
          countryCode: 'US',
        });
      } catch (err: unknown) {
        console.log('e2e-bootstrap profile', err);
      }
      await store.setOnboardingComplete({
        trade: 'plumbing',
        hourlyRateCents: 7500,
      });
      setTimeout(() => {
        router.replace('/voice-record?start=1');
      }, 1500);
    })().catch((err: unknown) => {
      console.log('e2e-bootstrap failed', err);
    });
  }, [router]);

  return null;
}

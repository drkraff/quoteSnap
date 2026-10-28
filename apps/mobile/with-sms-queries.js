const { withAndroidManifest } = require('@expo/config-plugins');

const SMS_VIEW_ACTION = 'android.intent.action.VIEW';

function hasSmsViewQuery(queries) {
  return (queries ?? []).some((query) =>
    (query.intent ?? []).some((intent) => {
      const view = (intent.action ?? []).some(
        (action) => action.$['android:name'] === SMS_VIEW_ACTION,
      );
      const sms = (intent.data ?? []).some((data) => data.$['android:scheme'] === 'sms');
      return view && sms;
    }),
  );
}

// A VIEW query lets canOpenURL('sms:') see Messages on API 30+.
// An intent-filter would register this app as an SMS target.
function ensureSmsViewQuery(manifest) {
  const queries = manifest.manifest.queries ?? [];
  if (!hasSmsViewQuery(queries)) {
    queries.push({
      intent: [
        {
          action: [{ $: { 'android:name': SMS_VIEW_ACTION } }],
          data: [{ $: { 'android:scheme': 'sms' } }],
        },
      ],
    });
  }
  manifest.manifest.queries = queries;
  return manifest;
}

function withSmsQueries(config) {
  return withAndroidManifest(config, (mod) => {
    mod.modResults = ensureSmsViewQuery(mod.modResults);
    return mod;
  });
}

module.exports = withSmsQueries;

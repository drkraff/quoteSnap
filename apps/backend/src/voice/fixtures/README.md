# Voice quote fixtures

A parser fix adds a directory here.

- `transcript.txt` is the contractor's words.
- `model.json` is the model tool-call arguments.
- `settings.json` is optional.
- `quote.txt` is the printed quote.

From `apps/backend`, run:

```bash
node --import tsx --test --test-update-snapshots src/voice/voice-quote-fixtures.test.ts
```

Commit the `quote.txt` that command writes. CI does not pass `--test-update-snapshots`.

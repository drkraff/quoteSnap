/**
 * In-memory API for the Android emulator flow.
 * Voice upload never calls Whisper or GPT. Any audio, including
 * e2e/android/fixtures/sample-quote.wav, becomes a fixed draft.
 * The Kitchen faucet stays last so the voice flow can tap it.
 */
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AFTER_LINE, BEFORE_LINE, speechLinesInUpload } from './segment-speech.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..', '..');
const backendRequire = createRequire(path.join(repoRoot, 'apps/backend/package.json'));
export const FIXTURE_LINE_NAME = 'Kitchen faucet';
const FIXTURE_PRICE_CENTS = 8500;
const FIXTURE_QUANTITY = 3;
const FIXTURE_ROOM_ID = '11111111-1111-4111-8111-111111111111';
const FIXTURE_ROOM_NAME = 'Kitchen';

const users = new Map();
const tokens = new Map();
const quotes = new Map();
const clientKeys = new Map();
const catalog = new Map();
const catalogKeys = new Map();

function nowIso() {
  return new Date().toISOString();
}

function sampleWavBytes() {
  const sampleRate = 8000;
  const count = Math.floor(sampleRate * 0.25);
  const data = Buffer.alloc(count * 2);
  for (let i = 0; i < count; i += 1) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 8000);
    data.writeInt16LE(sample, i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

export function writeSampleWav(filePath) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const bytes = sampleWavBytes();
  writeFileSync(filePath, bytes);
  return bytes;
}

function publicContractor(user) {
  return {
    id: user.id,
    email: user.email,
    phone: user.phone,
    displayName: user.displayName,
    trade: user.trade,
    hourlyRateCents: user.hourlyRateCents,
    markupPercent: user.markupPercent,
    currencyCode: user.currencyCode,
    unitSystem: user.unitSystem,
    vatPercent: user.vatPercent,
    countryCode: user.countryCode,
  };
}

function issueTokens(userId) {
  const accessToken = `access-${randomUUID()}`;
  const refreshToken = `refresh-${randomUUID()}`;
  tokens.set(accessToken, { userId, kind: 'access' });
  tokens.set(refreshToken, { userId, kind: 'refresh' });
  return { accessToken, refreshToken };
}

function bearerUser(req) {
  const header = req.headers.authorization ?? '';
  const match = /^Bearer\s+(\S+)$/.exec(header);
  if (!match) return null;
  const row = tokens.get(match[1]);
  if (!row || row.kind !== 'access') return null;
  return users.get(row.userId) ?? null;
}

function originLine(fields) {
  return {
    id: randomUUID(),
    catalogItemId: null,
    name: fields.name,
    quantity: fields.quantity,
    unitPriceCents: fields.unitPriceCents,
    unit: 'each',
    confidence: fields.confidence ?? 0.92,
    priceSource: fields.priceSource,
    quantitySource: fields.quantitySource,
    roomId: FIXTURE_ROOM_ID,
    clientId: randomUUID(),
    privateNote: null,
  };
}

function fixtureLines() {
  return [
    originLine({
      name: 'Blank valve',
      quantity: 1,
      unitPriceCents: null,
      priceSource: 'unknown',
      quantitySource: 'heard',
    }),
    originLine({
      name: 'Catalog outlet',
      quantity: 2,
      unitPriceCents: 17500,
      priceSource: 'catalog',
      quantitySource: 'heard',
    }),
    originLine({
      name: 'Rate card socket',
      quantity: 4,
      unitPriceCents: 5200,
      priceSource: 'learned',
      quantitySource: 'heard',
    }),
    originLine({
      name: 'Hourly labor',
      quantity: 1,
      unitPriceCents: 7500,
      priceSource: 'computed',
      quantitySource: 'defaulted',
    }),
    originLine({
      name: 'Typed disposal',
      quantity: 2,
      unitPriceCents: 4000,
      priceSource: 'known',
      quantitySource: 'typed',
    }),
    originLine({
      name: FIXTURE_LINE_NAME,
      quantity: FIXTURE_QUANTITY,
      unitPriceCents: FIXTURE_PRICE_CENTS,
      priceSource: 'spoken',
      quantitySource: 'heard',
    }),
  ];
}

function fixtureTotalCents(lines) {
  return lines.reduce((sum, line) => {
    const cents = typeof line.unitPriceCents === 'number' ? line.unitPriceCents : 0;
    return sum + Math.round(cents * line.quantity);
  }, 0);
}

function quoteJson(quote) {
  return {
    id: quote.id,
    status: quote.status,
    customerPhone: quote.customerPhone,
    totalCents: quote.totalCents,
    createdAt: quote.createdAt,
    updatedAt: quote.updatedAt,
    sentAt: quote.sentAt,
    voiceJobId: quote.voiceJobId,
    isArchived: quote.isArchived,
    privateNote: quote.privateNote,
    clientSentence: quote.clientSentence,
    customerName: quote.customerName,
    exclusions: quote.exclusions,
    rooms: quote.rooms,
  };
}

function voiceSampleMode() {
  return process.env.ANDROID_E2E_VOICE_SAMPLE === '1';
}

function backgroundProofMode() {
  return process.env.ANDROID_E2E_BACKGROUND_PROOF === '1';
}

function uploadHasSample(raw) {
  return raw.includes(readFileSync(path.join(here, 'fixtures', 'sample-quote.wav')));
}

function spokenDraftFor(user) {
  const fixtureDir = path.join(repoRoot, 'apps/backend/src/voice/fixtures/labour-100');
  const transcript = readFileSync(path.join(fixtureDir, 'transcript.txt'), 'utf8').replace(/\n$/, '');
  const model = JSON.parse(readFileSync(path.join(fixtureDir, 'model.json'), 'utf8'));
  const rows = [...catalog.values()]
    .filter((item) => item.contractorId === user.id && item.isArchived !== true)
    .map((item) => ({
      id: item.id,
      name: item.name,
      unit: item.unit,
      unitPriceCents: item.unitPriceCents,
    }));
  const cli = path.join(repoRoot, 'apps/backend/src/voice/draft-spoken-quote-main.ts');
  const result = spawnSync(
    process.execPath,
    ['--import', backendRequire.resolve('tsx'), cli],
    {
      input: JSON.stringify({
        transcript,
        model,
        currencyCode: user.currencyCode,
        hourlyRateCents: user.hourlyRateCents,
        catalog: rows,
      }),
      encoding: 'utf8',
      cwd: path.join(repoRoot, 'apps/backend'),
    },
  );
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || 'spoken draft failed');
  }
  return JSON.parse(result.stdout);
}

function writeQuoteText(text) {
  const file = process.env.ANDROID_E2E_QUOTE_PATH;
  if (!file) throw new Error('ANDROID_E2E_QUOTE_PATH is unset');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function linesFromDraft(draft) {
  return draft.lineItems.map((line) => ({
    id: randomUUID(),
    catalogItemId: line.catalogItemId ?? null,
    name: line.name,
    quantity: line.quantity,
    unitPriceCents: line.unitPriceCents ?? 0,
    unit: line.unit,
    confidence: line.confidence ?? null,
    priceSource: line.priceSource ?? null,
    roomId: null,
    clientId: randomUUID(),
    privateNote: null,
  }));
}

function createVoiceQuote(user, clientKey, draft) {
  const existingId = clientKey ? clientKeys.get(`${user.id}:${clientKey}`) : undefined;
  if (existingId && quotes.has(existingId)) {
    return quotes.get(existingId);
  }
  const createdAt = nowIso();
  const quote = {
    id: randomUUID(),
    contractorId: user.id,
    clientKey: clientKey ?? null,
    status: 'draft_local',
    customerPhone: null,
    totalCents: draft ? draft.totalCents : fixtureTotalCents(fixtureLines()),
    createdAt,
    updatedAt: createdAt,
    sentAt: null,
    voiceJobId: randomUUID(),
    isArchived: false,
    privateNote: null,
    clientSentence: null,
    customerName: null,
    exclusions: null,
    rooms: draft ? [] : [{ id: FIXTURE_ROOM_ID, name: FIXTURE_ROOM_NAME, privateNote: null }],
    lineItems: draft ? linesFromDraft(draft) : fixtureLines(),
  };
  quotes.set(quote.id, quote);
  if (clientKey) clientKeys.set(`${user.id}:${clientKey}`, quote.id);
  return quote;
}

function multipartField(body, name) {
  const text = body.toString('latin1');
  const marker = `name="${name}"`;
  const at = text.indexOf(marker);
  if (at < 0) return null;
  const headerEnd = text.indexOf('\r\n\r\n', at);
  if (headerEnd < 0) return null;
  const valueStart = headerEnd + 4;
  const valueEnd = text.indexOf('\r\n', valueStart);
  if (valueEnd < 0) return null;
  const value = text.slice(valueStart, valueEnd).trim();
  return value.length > 0 ? value : null;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function send(res, status, body) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function mpeg4DurationSeconds(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const at = bytes.indexOf(Buffer.from('mvhd'));
  if (at < 0) return null;
  const version = bytes[at + 4];
  if (version === 0 && at + 23 < bytes.length) {
    const timescale = bytes.readUInt32BE(at + 16);
    const duration = bytes.readUInt32BE(at + 20);
    if (!timescale) return null;
    return duration / timescale;
  }
  if (version === 1 && at + 35 < bytes.length) {
    const timescale = bytes.readUInt32BE(at + 24);
    const hi = bytes.readUInt32BE(at + 28);
    const lo = bytes.readUInt32BE(at + 32);
    if (!timescale) return null;
    return (hi * 2 ** 32 + lo) / timescale;
  }
  return null;
}

function logLine(message) {
  console.error(`${new Date().toISOString()} ${message}`);
}

function catalogJson(item) {
  return {
    id: item.id,
    name: item.name,
    unit: item.unit,
    unitPriceCents: item.unitPriceCents,
    tradeCategory: item.tradeCategory,
    isArchived: item.isArchived === true,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

function applyQuoteWrite(quote, body) {
  if (typeof body.status === 'string' && body.status.trim() !== '') quote.status = body.status;
  if (body.customerPhone !== undefined) quote.customerPhone = body.customerPhone ?? null;
  if (typeof body.totalCents === 'number') quote.totalCents = body.totalCents;
  if (body.privateNote !== undefined) quote.privateNote = body.privateNote;
  if (body.clientSentence !== undefined) quote.clientSentence = body.clientSentence;
  if (body.customerName !== undefined) quote.customerName = body.customerName;
  if (body.exclusions !== undefined) quote.exclusions = body.exclusions;
  if (Array.isArray(body.rooms)) quote.rooms = body.rooms;
  if (Array.isArray(body.lineItems)) {
    quote.lineItems = body.lineItems.map((line) => ({
      id: typeof line.id === 'string' ? line.id : randomUUID(),
      catalogItemId: line.catalogItemId ?? null,
      name: typeof line.name === 'string' ? line.name : '',
      quantity: typeof line.quantity === 'number' ? line.quantity : 1,
      unitPriceCents: typeof line.unitPriceCents === 'number' ? line.unitPriceCents : 0,
      unit: line.unit ?? null,
      confidence: line.confidence ?? null,
      priceSource: line.priceSource ?? null,
      quantitySource: line.quantitySource ?? null,
      roomId: line.roomId ?? null,
      clientId: line.clientId ?? null,
      privateNote: line.privateNote ?? null,
    }));
  }
  quote.updatedAt = nowIso();
}

async function handle(req, res) {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const { pathname } = url;
  const method = req.method ?? 'GET';
  logLine(`-> ${method} ${pathname}${url.search}`);
  const raw = await readBody(req);
  const isJson = (req.headers['content-type'] ?? '').includes('application/json');
  let body = {};
  if (isJson && raw.length > 0) {
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      send(res, 400, { error: 'Invalid JSON' });
      return;
    }
  }

  if (method === 'GET' && pathname === '/health') {
    send(res, 200, { status: 'ok', voice: 'stub' });
    return;
  }

  if (method === 'POST' && pathname === '/auth/register') {
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || password.length < 8) {
      send(res, 400, { error: 'Email or phone and password are required.' });
      return;
    }
    if ([...users.values()].some((user) => user.email === email)) {
      send(res, 409, { error: 'Account already exists' });
      return;
    }
    const user = {
      id: randomUUID(),
      email,
      phone: null,
      password,
      displayName: typeof body.displayName === 'string' ? body.displayName : null,
      trade: null,
      hourlyRateCents: null,
      markupPercent: null,
      currencyCode: 'USD',
      unitSystem: 'imperial',
      vatPercent: 0,
      countryCode: null,
    };
    users.set(user.id, user);
    send(res, 201, { contractor: publicContractor(user), ...issueTokens(user.id) });
    return;
  }

  if (method === 'POST' && pathname === '/auth/login') {
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const user = [...users.values()].find((row) => row.email === email);
    if (!user || user.password !== password) {
      send(res, 401, { error: 'Invalid email or password' });
      return;
    }
    send(res, 200, { contractor: publicContractor(user), ...issueTokens(user.id) });
    return;
  }

  if (method === 'POST' && pathname === '/auth/refresh') {
    const refreshToken = typeof body.refreshToken === 'string' ? body.refreshToken : '';
    const row = tokens.get(refreshToken);
    if (!row || row.kind !== 'refresh') {
      send(res, 401, { error: 'Unauthorized' });
      return;
    }
    send(res, 200, issueTokens(row.userId));
    return;
  }

  if (method === 'POST' && pathname === '/auth/logout') {
    send(res, 204);
    return;
  }

  const user = bearerUser(req);
  if (!user) {
    send(res, 401, { error: 'Unauthorized' });
    return;
  }

  if (method === 'POST' && pathname === '/onboarding/profile') {
    user.trade = typeof body.trade === 'string' ? body.trade : user.trade;
    user.hourlyRateCents = typeof body.hourlyRateCents === 'number' ? body.hourlyRateCents : user.hourlyRateCents;
    user.markupPercent = body.markupPercent === undefined ? user.markupPercent : body.markupPercent;
    if (typeof body.currencyCode === 'string') user.currencyCode = body.currencyCode;
    if (typeof body.unitSystem === 'string') user.unitSystem = body.unitSystem;
    if (typeof body.vatPercent === 'number') user.vatPercent = body.vatPercent;
    if (typeof body.countryCode === 'string') user.countryCode = body.countryCode;
    send(res, 200, { contractor: publicContractor(user) });
    return;
  }

  if (method === 'GET' && pathname === '/catalog') {
    const items = [...catalog.values()]
      .filter((item) => item.contractorId === user.id && item.isArchived !== true)
      .map(catalogJson);
    logLine(`GET /catalog user=${user.id} items=${items.length}`);
    send(res, 200, { items });
    return;
  }

  if (method === 'POST' && pathname === '/catalog') {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const unit = typeof body.unit === 'string' ? body.unit.trim() : '';
    const cents = body.unitPriceCents;
    if (name === '' || unit === '' || !Number.isInteger(cents) || cents <= 0) {
      logLine(`POST /catalog 400 name=${JSON.stringify(name)} unit=${JSON.stringify(unit)}`);
      send(res, 400, { error: 'name, unit, and unitPriceCents are required' });
      return;
    }
    const clientKey = typeof body.clientKey === 'string' ? body.clientKey : '';
    const existingId = clientKey ? catalogKeys.get(`${user.id}:${clientKey}`) : undefined;
    if (existingId && catalog.has(existingId)) {
      logLine(`POST /catalog replay ${existingId}`);
      send(res, 200, { item: catalogJson(catalog.get(existingId)) });
      return;
    }
    const createdAt = nowIso();
    const item = {
      id: randomUUID(),
      contractorId: user.id,
      name,
      unit,
      unitPriceCents: cents,
      tradeCategory: typeof body.tradeCategory === 'string' ? body.tradeCategory : null,
      isArchived: false,
      createdAt,
      updatedAt: createdAt,
    };
    catalog.set(item.id, item);
    if (clientKey) catalogKeys.set(`${user.id}:${clientKey}`, item.id);
    logLine(`POST /catalog created ${item.id} ${name}`);
    send(res, 201, { item: catalogJson(item) });
    return;
  }

  const catalogMatch = /^\/catalog\/([^/]+)$/.exec(pathname);
  if (catalogMatch && method === 'PUT') {
    const item = catalog.get(catalogMatch[1]);
    if (!item || item.contractorId !== user.id) {
      send(res, 404, { error: 'Catalog item not found' });
      return;
    }
    if (typeof body.name === 'string' && body.name.trim() !== '') item.name = body.name.trim();
    if (typeof body.unit === 'string' && body.unit.trim() !== '') item.unit = body.unit.trim();
    if (Number.isInteger(body.unitPriceCents) && body.unitPriceCents > 0) {
      item.unitPriceCents = body.unitPriceCents;
    }
    if (typeof body.tradeCategory === 'string') item.tradeCategory = body.tradeCategory;
    item.updatedAt = nowIso();
    send(res, 200, { item: catalogJson(item) });
    return;
  }
  const catalogArchive = /^\/catalog\/([^/]+)\/archive$/.exec(pathname);
  if (catalogArchive && method === 'PATCH') {
    const item = catalog.get(catalogArchive[1]);
    if (!item || item.contractorId !== user.id) {
      send(res, 404, { error: 'Catalog item not found' });
      return;
    }
    item.isArchived = body.archived !== false;
    item.updatedAt = nowIso();
    send(res, 200, { archived: item.isArchived });
    return;
  }

  if (method === 'GET' && pathname === '/quotes') {
    const archived = url.searchParams.get('archived') === 'true';
    const owned = [...quotes.values()].filter((quote) => quote.contractorId === user.id);
    const list = owned
      .filter((quote) => (quote.isArchived === true) === archived)
      .map((quote) => ({ ...quoteJson(quote), lineItems: quote.lineItems }));
    logLine(
      `GET /quotes user=${user.id} archived=${archived} returned=${list.length} owned=${owned.length} all=${quotes.size}`,
    );
    send(res, 200, { quotes: list });
    return;
  }

  if (method === 'POST' && pathname === '/quotes') {
    const clientKey = typeof body.clientKey === 'string' ? body.clientKey : '';
    const existingId = clientKey ? clientKeys.get(`${user.id}:${clientKey}`) : undefined;
    if (existingId && quotes.has(existingId)) {
      send(res, 200, { quote: quoteJson(quotes.get(existingId)) });
      return;
    }
    const createdAt = nowIso();
    const quote = {
      id: randomUUID(),
      contractorId: user.id,
      clientKey: clientKey || null,
      status: typeof body.status === 'string' ? body.status : 'draft_local',
      customerPhone: body.customerPhone ?? null,
      totalCents: typeof body.totalCents === 'number' ? body.totalCents : 0,
      createdAt,
      updatedAt: createdAt,
      sentAt: null,
      voiceJobId: null,
      isArchived: false,
      privateNote: body.privateNote ?? null,
      clientSentence: body.clientSentence ?? null,
      customerName: body.customerName ?? null,
      exclusions: body.exclusions ?? null,
      rooms: [],
      lineItems: [],
    };
    quotes.set(quote.id, quote);
    if (clientKey) clientKeys.set(`${user.id}:${clientKey}`, quote.id);
    send(res, 201, { quote: quoteJson(quote) });
    return;
  }

  const quoteMatch = /^\/quotes\/([^/]+)$/.exec(pathname);
  if (quoteMatch && method === 'GET') {
    const quote = quotes.get(quoteMatch[1]);
    if (!quote || quote.contractorId !== user.id) {
      send(res, 404, { error: 'Quote not found' });
      return;
    }
    send(res, 200, { quote: quoteJson(quote), lineItems: quote.lineItems });
    return;
  }
  const sendMatch = /^\/quotes\/([^/]+)\/send$/.exec(pathname);
  if (sendMatch && method === 'POST') {
    const quote = quotes.get(sendMatch[1]);
    if (!quote || quote.contractorId !== user.id) {
      send(res, 404, { error: 'Quote not found' });
      return;
    }
    const facing = (quote.lineItems ?? []).filter((line) => line.optionRole !== 'alt');
    if (facing.length === 0) {
      send(res, 400, { error: 'Add at least one item before sending' });
      return;
    }
    if (quote.approvalToken) {
      send(res, 409, { error: 'Quote snapshot already exists' });
      return;
    }
    quote.approvalToken = randomUUID().replace(/-/g, '');
    const linkOnly = body.linkOnly === true;
    const phone = typeof body.customerPhone === 'string' ? body.customerPhone.trim() : '';
    if (!linkOnly) {
      quote.status = 'sent';
      quote.sentAt = quote.sentAt ?? nowIso();
      if (phone) quote.customerPhone = phone;
    }
    send(res, 201, {
      quoteId: quote.id,
      status: linkOnly ? quote.status : 'sent',
      sentAt: quote.sentAt,
      expiresAt: nowIso(),
      sms: { mode: 'dry-run' },
      approvalUrl: `http://10.0.2.2:3000/q/${quote.approvalToken}`,
    });
    return;
  }

  if (quoteMatch && method === 'PUT') {
    const quote = quotes.get(quoteMatch[1]);
    if (!quote || quote.contractorId !== user.id) {
      send(res, 404, { error: 'Quote not found' });
      return;
    }
    applyQuoteWrite(quote, body);
    send(res, 200, { quote: quoteJson(quote) });
    return;
  }

  if (method === 'POST' && pathname === '/voice/upload') {
    const clientKey = multipartField(raw, 'clientKey');
    let draft = null;
    if (voiceSampleMode()) {
      if (!uploadHasSample(raw)) {
        logLine('POST /voice/upload rejected: body is not the sample recording');
        send(res, 400, { error: 'Voice sample upload did not contain the sample recording' });
        return;
      }
      draft = spokenDraftFor(user);
      writeQuoteText(draft.text);
    } else if (backgroundProofMode()) {
      const names = speechLinesInUpload(raw);
      logLine(
        `speechBefore=${names.includes(BEFORE_LINE) ? 'yes' : 'no'} speechAfter=${names.includes(AFTER_LINE) ? 'yes' : 'no'}`,
      );
      const lineItems = names.map((name) => ({
        name,
        quantity: 1,
        unitPriceCents: 1000,
        unit: 'each',
        confidence: 1,
        priceSource: 'spoken',
      }));
      draft = {
        lineItems,
        totalCents: lineItems.length * 1000,
        text: names.join('\n'),
      };
      writeQuoteText(draft.text);
    }
    const quote = createVoiceQuote(user, clientKey, draft);
    const audioDir = process.env.ANDROID_E2E_AUDIO_DIR;
    if (audioDir) {
      mkdirSync(audioDir, { recursive: true });
      writeFileSync(path.join(audioDir, `${quote.id}.bin`), raw);
    }
    const audioSeconds = mpeg4DurationSeconds(raw);
    logLine(
      `POST /voice/upload user=${user.id} quote=${quote.id} clientKey=${clientKey ?? ''} quotes=${quotes.size} audioSeconds=${audioSeconds ?? 'missing'} audioBytes=${raw.length}`,
    );
    send(res, 202, { jobId: quote.voiceJobId, quoteId: quote.id });
    return;
  }

  const statusMatch = /^\/voice\/status\/([^/]+)$/.exec(pathname);
  if (statusMatch && method === 'GET') {
    const quote = [...quotes.values()].find(
      (row) => row.contractorId === user.id && row.voiceJobId === statusMatch[1],
    );
    if (!quote) {
      send(res, 404, { error: 'Job not found' });
      return;
    }
    send(res, 200, { status: 'complete', draftId: quote.id });
    return;
  }

  const draftMatch = /^\/voice\/draft\/([^/]+)$/.exec(pathname);
  if (draftMatch && method === 'GET') {
    const quote = quotes.get(draftMatch[1]);
    if (!quote || quote.contractorId !== user.id) {
      send(res, 404, { error: 'Draft not found' });
      return;
    }
    logLine(
      `GET /voice/draft/${quote.id} rooms=${quote.rooms.length} lineRoom=${quote.lineItems[0]?.roomId ?? ''} qty=${quote.lineItems[0]?.quantity ?? ''}`,
    );
    send(res, 200, {
      quoteId: quote.id,
      totalCents: quote.totalCents,
      clientSentence: quote.clientSentence,
      exclusions: quote.exclusions,
      rooms: quote.rooms,
      lineItems: quote.lineItems.map((line) => ({
        catalogItemId: line.catalogItemId,
        name: line.name,
        quantity: line.quantity,
        unitPriceCents: line.unitPriceCents > 0 ? line.unitPriceCents : null,
        unit: line.unit,
        confidence: line.confidence ?? undefined,
        priceSource: line.priceSource,
        quantitySource: line.quantitySource ?? null,
        roomId: line.roomId,
      })),
    });
    return;
  }

  logLine(`${method} ${pathname} 404`);
  send(res, 404, { error: 'Not found' });
}

export function createMockServer() {
  return createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(err);
      if (!res.headersSent) send(res, 500, { error: 'Internal server error' });
    });
  });
}

async function runSelfTest(port) {
  delete process.env.ANDROID_E2E_BACKGROUND_PROOF;
  const timed = Buffer.alloc(40);
  timed.write('mvhd', 4);
  timed[8] = 0;
  timed.writeUInt32BE(1000, 20);
  timed.writeUInt32BE(2500, 24);
  if (mpeg4DurationSeconds(timed) !== 2.5) {
    throw new Error(`mpeg4 duration parse failed ${mpeg4DurationSeconds(timed)}`);
  }
  const base = `http://127.0.0.1:${port}`;
  const fixture = path.join(here, 'fixtures', 'sample-quote.wav');
  const wav = writeSampleWav(fixture);
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF') {
    throw new Error('sample wav was not written');
  }

  const register = await fetch(`${base}/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'e2e-contractor@example.com',
      password: 'e2e-password',
      displayName: 'E2E Contractor',
    }),
  });
  if (register.status !== 201) throw new Error(`register ${register.status}`);
  const registered = await register.json();
  const auth = { authorization: `Bearer ${registered.accessToken}` };

  const profile = await fetch(`${base}/onboarding/profile`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({
      trade: 'plumbing',
      hourlyRateCents: 7500,
      markupPercent: null,
      currencyCode: 'USD',
      unitSystem: 'imperial',
      vatPercent: 0,
      countryCode: 'US',
    }),
  });
  if (profile.status !== 200) throw new Error(`profile ${profile.status}`);

  const labor = await fetch(`${base}/catalog`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Labor',
      unit: 'hour',
      unitPriceCents: 7500,
      tradeCategory: 'plumbing',
      clientKey: 'local-labor',
    }),
  });
  if (labor.status !== 201) throw new Error(`catalog ${labor.status}`);
  const laborAgain = await fetch(`${base}/catalog`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Labor',
      unit: 'hour',
      unitPriceCents: 7500,
      tradeCategory: 'plumbing',
      clientKey: 'local-labor',
    }),
  });
  const laborBody = await labor.json();
  const laborReplay = await laborAgain.json();
  if (laborAgain.status !== 200 || laborReplay.item?.id !== laborBody.item?.id) {
    throw new Error('catalog clientKey did not replay');
  }

  if (voiceSampleMode()) {
    if (!process.env.ANDROID_E2E_QUOTE_PATH) {
      throw new Error('ANDROID_E2E_QUOTE_PATH is unset');
    }
    const bad = new FormData();
    bad.append('audio', new Blob([Buffer.from('not-the-sample')]), 'nope.wav');
    bad.append('clientKey', 'not-the-sample');
    const rejected = await fetch(`${base}/voice/upload`, { method: 'POST', headers: auth, body: bad });
    if (rejected.status !== 400) throw new Error(`sample guard ${rejected.status}`);
    const sampleForm = new FormData();
    sampleForm.append('audio', new Blob([wav], { type: 'audio/wav' }), 'sample-quote.wav');
    sampleForm.append('clientKey', 'local-quote-1');
    const sampleUpload = await fetch(`${base}/voice/upload`, {
      method: 'POST',
      headers: auth,
      body: sampleForm,
    });
    if (sampleUpload.status !== 202) throw new Error(`sample upload ${sampleUpload.status}`);
    const sampleUploaded = await sampleUpload.json();
    const sampleDraft = await fetch(`${base}/voice/draft/${sampleUploaded.quoteId}`, { headers: auth });
    const sampleBody = await sampleDraft.json();
    const sampleLine = sampleBody.lineItems?.[0];
    if (
      sampleLine?.name !== 'Labor'
      || sampleLine.quantity !== 1
      || sampleLine.unit !== 'job'
      || sampleLine.unitPriceCents !== 10000
      || sampleLine.priceSource !== 'spoken'
      || sampleBody.totalCents !== 10000
      || (sampleBody.rooms ?? []).length !== 0
    ) {
      throw new Error(`voice sample draft ${JSON.stringify(sampleBody)}`);
    }
    const quoteText = readFileSync(process.env.ANDROID_E2E_QUOTE_PATH, 'utf8');
    if (quoteText !== 'Labor | 1 job | $100.00 | $100.00\nSubtotal | $100.00\n') {
      throw new Error(`quote text ${JSON.stringify(quoteText)}`);
    }
    console.log('mock-api voice-sample self-test ok');
    return;
  }

  const form = new FormData();
  form.append('audio', new Blob([wav], { type: 'audio/wav' }), 'sample-quote.wav');
  form.append('clientKey', 'local-quote-1');
  const upload = await fetch(`${base}/voice/upload`, { method: 'POST', headers: auth, body: form });
  if (upload.status !== 202) throw new Error(`upload ${upload.status}`);
  const uploaded = await upload.json();
  if (!uploaded.jobId || !uploaded.quoteId) throw new Error('upload missing ids');

  const status = await fetch(`${base}/voice/status/${uploaded.jobId}`, { headers: auth });
  const statusBody = await status.json();
  if (statusBody.status !== 'complete' || statusBody.draftId !== uploaded.quoteId) {
    throw new Error(`unexpected voice status ${JSON.stringify(statusBody)}`);
  }

  const draft = await fetch(`${base}/voice/draft/${uploaded.quoteId}`, { headers: auth });
  const draftBody = await draft.json();
  const faucet = draftBody.lineItems?.find((line) => line.name === FIXTURE_LINE_NAME);
  if (!faucet || draftBody.lineItems.at(-1)?.name !== FIXTURE_LINE_NAME) {
    throw new Error(`draft line missing ${JSON.stringify(draftBody)}`);
  }
  const originKey = draftBody.lineItems
    .map((line) => `${line.priceSource}:${line.quantitySource}:${line.unitPriceCents ?? 0}`)
    .join(',');
  if (
    originKey !==
    'unknown:heard:0,catalog:heard:17500,learned:heard:5200,computed:defaulted:7500,known:typed:4000,spoken:heard:8500'
  ) {
    throw new Error(`draft origins ${originKey}`);
  }
  if (faucet.quantity !== FIXTURE_QUANTITY || draftBody.totalCents !== fixtureTotalCents(draftBody.lineItems)) {
    throw new Error(`draft should already be quantity ${FIXTURE_QUANTITY} ${JSON.stringify(draftBody)}`);
  }
  if (
    draftBody.rooms?.[0]?.name !== FIXTURE_ROOM_NAME ||
    draftBody.lineItems.some((line) => line.roomId !== FIXTURE_ROOM_ID)
  ) {
    throw new Error(`draft should already be in ${FIXTURE_ROOM_NAME} ${JSON.stringify(draftBody)}`);
  }

  const roomId = randomUUID();
  const updated = await fetch(`${base}/quotes/${uploaded.quoteId}`, {
    method: 'PUT',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({
      totalCents: FIXTURE_PRICE_CENTS * 3,
      rooms: [{ id: roomId, name: 'Kitchen' }],
      lineItems: [{ ...faucet, quantity: 3, roomId }],
    }),
  });
  if (updated.status !== 200) throw new Error(`put ${updated.status}`);

  const login = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'e2e-contractor@example.com', password: 'e2e-password' }),
  });
  const loggedIn = await login.json();
  if (loggedIn.contractor?.trade !== 'plumbing') throw new Error('login did not keep trade');
  const list = await fetch(`${base}/quotes`, {
    headers: { authorization: `Bearer ${loggedIn.accessToken}` },
  });
  const quotesBody = await list.json();
  const line = quotesBody.quotes?.[0]?.lineItems?.[0];
  if (line?.quantity !== 3 || line?.roomId !== roomId) {
    throw new Error(`synced quote missing edit ${JSON.stringify(quotesBody)}`);
  }

  const sent = await fetch(`${base}/quotes/${uploaded.quoteId}/send`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ linkOnly: true }),
  });
  const sentBody = await sent.json();
  if (sent.status !== 201 || typeof sentBody.approvalUrl !== 'string' || sentBody.status === 'sent') {
    throw new Error(`send should mint a link without marking sent ${sent.status} ${JSON.stringify(sentBody)}`);
  }
  const again = await fetch(`${base}/quotes/${uploaded.quoteId}/send`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ linkOnly: true }),
  });
  if (again.status !== 409) throw new Error(`second send ${again.status}`);
  console.log('mock-api self-test ok');
}

const isSelfTest = process.argv.includes('--self-test');
const server = createMockServer();
if (isSelfTest) {
  process.env.ANDROID_E2E_AUDIO_DIR = path.join(tmpdir(), 'vela-android-e2e-audio');
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    runSelfTest(port)
      .then(() => {
        server.close();
        process.exit(0);
      })
      .catch((err) => {
        console.error(err);
        server.close();
        process.exit(1);
      });
  });
} else if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const port = Number(process.env.PORT ?? 3000);
  server.listen(port, '0.0.0.0', () => {
    console.log(`android-e2e mock listening on ${port}`);
  });
}

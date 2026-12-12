import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { GET as caseCard } from '../app/case/[id]/card/route.ts';
import { GET as casePacket } from '../app/case/[id]/packet/route.ts';
import { GET as casePage } from '../app/case/[id]/route.ts';
import { CARD_HEIGHT, CARD_INK, CARD_WIDTH, renderCaseCard } from '../lib/proof/case-card.mjs';
import { caseOrigin, renderCaseHtml } from '../lib/proof/case-page.mjs';
import { packetBodyDigest, sealEvidencePacket, sha256Bytes } from '../lib/proof/evidence-packet.mjs';
import { ABR_MINT, DOLLY_MINT, guestCase, resolveGuestCaseId } from '../lib/proof/guest-cases.mjs';
import { sha256 } from '../lib/proof/store.mjs';
import { supplyFromReads } from '../lib/proof/supply-read.mjs';

const abrFile = readFileSync(new URL('../lib/proof/fixtures/abr-buyer-sample.json', import.meta.url));
const dollyFile = readFileSync(new URL('./fixtures/historical-reference/receipts.json', import.meta.url));
const supplyFixtures = {
  abr: JSON.parse(readFileSync(new URL('../lib/proof/fixtures/supply-abr.json', import.meta.url), 'utf8')),
  dolly: JSON.parse(readFileSync(new URL('../lib/proof/fixtures/supply-dolly.json', import.meta.url), 'utf8')),
};
const SUPPLY_LABELS = [
  'On-chain mint supply',
  'Circulating supply',
  'All resolved owners in this sample / observed holder supply',
  'Resolved owners excluding labeled program-owned accounts / observed holder supply after exclusions',
];

function call(handler, id, url = 'https://proofoftouch.com/case/' + id) {
  return handler(new Request(url), { params: Promise.resolve({ id }) });
}

function digitsLeft(html) {
  const body = html.slice(html.indexOf('<body'), html.lastIndexOf('</body>'));
  return body
    .replace(/<data value="[^"]*">[^<]*<\/data>/g, '')
    .replace(/<code>[a-f0-9]{64}<\/code>/g, '')
    .replace(/Top 10 resolved owners in this sample \/ observed holder supply/g, '')
    .replace(/<[^>]+>/g, '');
}

test('guest ids accept only the two fixtures and their mints', () => {
  assert.equal(resolveGuestCaseId('abr'), 'abr');
  assert.equal(resolveGuestCaseId('dolly'), 'dolly');
  assert.equal(resolveGuestCaseId(ABR_MINT), 'abr');
  assert.equal(resolveGuestCaseId(DOLLY_MINT), 'dolly');
  for (const bad of ['ABR', 'abr ', '../abr', 'abr/packet', '<script>', 'abr\r\nSet-Cookie: a=b', '', '0'.repeat(45), 'So11111111111111111111111111111111111111112']) {
    assert.equal(resolveGuestCaseId(bad), null, bad);
  }
});

test('packet keeps the original file digest and versions its own digest', async () => {
  const abr = await guestCase('abr');
  const dolly = await guestCase('dolly');
  assert.equal(abr.packet.original.digest, await sha256Bytes(abrFile));
  assert.equal(abr.packet.original.byteLength, abrFile.byteLength);
  assert.equal(dolly.packet.original.digest, await sha256Bytes(dollyFile));
  assert.equal(abr.packet.packetDigest, await packetBodyDigest(abr.packet));
  assert.notEqual(abr.packet.packetDigest, abr.packet.original.digest);
  assert.equal(abr.packet.packetVersion, 3);
  assert.equal(abr.packet.format, 'proof-of-touch-evidence-packet/3');
  assert.equal(abr.packet.coverage.accountsExamined, null);
  assert.equal(abr.packet.coverage.unresolvedUnits, null);
  assert.equal(dolly.packet.coverage.accountsExamined, null);
  assert.equal(dolly.packet.coverage.unresolvedUnits, null);
  assert.equal(abr.packet.coverage.slot, null);
  assert.equal(abr.packet.coverage.slotStart, Math.min(...abr.packet.figures.flatMap(row => row.citations.map(cite => cite.slot))));
  assert.equal(abr.packet.coverage.slotEnd, Math.max(...abr.packet.figures.flatMap(row => row.citations.map(cite => cite.slot))));
  const { packetDigest, ...body } = abr.packet;
  const reversed = value => Array.isArray(value) ? value.map(reversed) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).reverse().map(key => [key, reversed(value[key])])) : value;
  assert.equal(await sha256(reversed(body)), packetDigest);
  const revised = await sealEvidencePacket({ ...body, packetVersion: 4 });
  assert.equal(revised.original.digest, abr.packet.original.digest);
  assert.notEqual(revised.packetDigest, abr.packet.packetDigest);
  const changed = structuredClone(body);
  changed.figures.find(row => row.id === 'buy:0').value = '0';
  assert.notEqual((await sealEvidencePacket(changed)).packetDigest, abr.packet.packetDigest);
});

function assertRecordedSupply(packet, snapshot) {
  const expected = supplyFromReads(snapshot.mint, snapshot);
  assert.equal(packet.subject.mint, snapshot.mint);
  const endpointMarker = ['api', 'key'].join('-');
  assert.equal(JSON.stringify(snapshot).includes(endpointMarker), false);
  assert.equal(JSON.stringify(packet.supply).includes('http'), false);
  assert.equal(JSON.stringify(packet.supply).includes(endpointMarker), false);
  assert.deepEqual(packet.supply.windows.map(row => row.id), ['creation-slot', 'opening-window', 'later-accumulation', 'current-holdings']);
  for (const id of ['opening-window', 'later-accumulation']) {
    const window = packet.supply.windows.find(row => row.id === id);
    const want = expected.windows.find(row => row.id === id);
    assert.equal(window.anchor, null);
    assert.equal(window.note, want.note);
    for (const row of window.denominators) {
      assert.equal(row.status, 'unknown');
      assert.equal(row.value, null);
      assert.equal(row.signature, null);
      assert.equal(row.contextSlot, null);
    }
    assert.equal(window.coverage.slot, null);
    assert.equal(window.coverage.accountsExamined, null);
  }
  for (const window of packet.supply.windows) {
    assert.equal(window.mint, snapshot.mint);
    assert.equal(window.grouping, 'token-account-owner');
    assert.deepEqual(window.denominators.map(row => row.label), SUPPLY_LABELS);
    assert.equal(window.denominators.find(row => row.id === 'circulating').status, 'unknown');
    assert.equal(window.denominators.find(row => row.id === 'circulating').value, null);
  }
  const creation = packet.supply.windows[0];
  const expectedCreation = expected.windows[0];
  assert.equal(creation.anchor.status, 'cited');
  assert.equal(creation.anchor.method, expectedCreation.anchor.method);
  assert.equal(creation.anchor.signature, expectedCreation.anchor.signature);
  assert.equal(creation.anchor.slot, expectedCreation.anchor.slot);
  assert.equal(creation.anchor.contextSlot, expectedCreation.anchor.contextSlot);
  assert.equal(creation.anchor.value, String(expectedCreation.anchor.slot));
  assert.equal(creation.denominators.every(row => row.value === null), true);
  assert.equal(creation.coverage.slot, expectedCreation.anchor.slot);
  const current = packet.supply.windows[3];
  const expectedCurrent = expected.windows[3];
  for (const id of ['mint-supply', 'observed-holder-supply', 'excluding-program-owned']) {
    const got = current.denominators.find(row => row.id === id);
    const want = expectedCurrent.denominators.find(row => row.id === id);
    assert.equal(got.status, want.status);
    assert.equal(got.value, want.value);
    assert.equal(got.method, want.method);
    assert.equal(got.contextSlot, want.contextSlot);
    assert.equal(got.signature, null);
    if (id === 'mint-supply') {
      assert.equal(got.confirmingMethod, want.confirmingMethod);
      assert.equal(got.confirmingContextSlot, want.confirmingContextSlot);
      assert.equal(got.decimals, want.decimals);
    }
  }
  const observed = current.denominators.find(row => row.id === 'observed-holder-supply');
  const excluding = current.denominators.find(row => row.id === 'excluding-program-owned');
  const wantOwners = expectedCurrent.denominators.find(row => row.id === 'observed-holder-supply').owners;
  assert.deepEqual(observed.owners.map(row => [row.owner, row.label, row.amount, row.programOwned]), wantOwners.map(row => [row.owner, row.label, row.amount, row.programOwned]));
  assert.deepEqual(excluding.owners.map(row => [row.owner, row.label, row.amount]), wantOwners.filter(row => !row.programOwned).map(row => [row.owner, row.label, row.amount]));
  assert.equal(observed.ownerMethod, 'getMultipleAccounts');
  assert.equal(observed.ownerContextSlot, expectedCurrent.denominators.find(row => row.id === 'observed-holder-supply').ownerContextSlot);
  assert.equal(current.coverage.accountsExamined, expectedCurrent.coverage.accountsExamined);
  assert.equal(current.coverage.resolvedOwners, expectedCurrent.coverage.resolvedOwners);
  assert.equal(current.coverage.observedHolderSupply, expectedCurrent.coverage.observedHolderSupply);
  assert.equal(current.coverage.excludedUnits, expectedCurrent.coverage.excludedUnits);
  assert.equal(current.coverage.programOwnedUnits, expectedCurrent.coverage.programOwnedUnits);
  assert.equal(current.coverage.unresolvedUnits, expectedCurrent.coverage.unresolvedUnits);
  assert.equal(current.coverage.slot, expectedCurrent.coverage.slot);
}

test('supply windows show recorded reads and leave unproven quantities unknown', async () => {
  const windows = ['Creation slot', 'Opening window', 'Later accumulation', 'Current holdings'];
  for (const id of ['abr', 'dolly']) {
    const { packet } = await guestCase(id);
    assertRecordedSupply(packet, supplyFixtures[id]);
    const page = await (await call(casePage, id)).text();
    for (const label of [...SUPPLY_LABELS, ...windows]) assert.equal(page.includes(label), true, label);
    assert.match(page, /Earliest signature/);
    assert.match(page, /getTransactionsForAddress/);
    assert.match(page, /getAccountInfo/);
    assert.match(page, /getTokenSupply/);
    assert.match(page, /getTokenLargestAccounts/);
    assert.match(page, /getMultipleAccounts/);
    assert.match(page, /signature unknown/);
    assert.match(page, /system-account/);
    assert.match(page, /unlabeled/);
    assert.match(page, new RegExp(packet.supply.windows[0].anchor.signature));
    const current = packet.supply.windows.find(row => row.id === 'current-holdings');
    assert.match(page, new RegExp(current.denominators.find(row => row.id === 'mint-supply').value));
    assert.match(page, new RegExp(current.denominators.find(row => row.id === 'excluding-program-owned').value));
  }
  const abrPage = await (await call(casePage, 'abr')).text();
  const dollyPage = await (await call(casePage, 'dolly')).text();
  assert.match(abrPage, /pumpswap/);
  assert.match(dollyPage, /pump-bonding-curve/);
  assert.equal(dollyPage.includes('Nietzschean'), false);
  await assert.rejects(() => sealEvidencePacket({
    packetVersion: 2,
    original: { status: 'unknown', digest: null, byteLength: null },
    subject: { chain: 'solana', mint: ABR_MINT, symbol: null, name: null, pool: null },
    figures: [],
    supply: { windows: [{ id: 'creation-slot', note: 'No creation transaction is in this fixture.', value: '1' }] },
  }), /signature and a slot|four windows|Supply windows/);
  const abr = await guestCase('abr');
  const stripped = structuredClone(abr.packet);
  delete stripped.packetDigest;
  delete stripped.format;
  const mintRow = stripped.supply.windows.find(row => row.id === 'current-holdings').denominators.find(row => row.id === 'mint-supply');
  mintRow.method = null;
  mintRow.contextSlot = null;
  mintRow.confirmingMethod = null;
  mintRow.confirmingContextSlot = null;
  await assert.rejects(() => sealEvidencePacket(stripped), /signature and a slot/);
});

test('every packet figure is cited with a signature and slot, or explicitly unknown', async () => {
  for (const id of ['abr', 'dolly']) {
    const { packet } = await guestCase(id);
    const serialized = JSON.stringify(packet);
    assert.equal(serialized.includes('logMessages'), false);
    assert.equal(serialized.includes('innerInstructions'), false);
    assert.doesNotMatch(serialized, /secret|password|api[_-]?key|private key|seed/i);
    assert.equal(packet.subject.name, null);
    assert.equal(packet.subject.pool, null);
    for (const figure of packet.figures) {
      assert.doesNotMatch(figure.label, /\d/);
      assert.doesNotMatch(figure.reason, /\d/);
      if (figure.status === 'unknown') {
        assert.equal(figure.value, null);
        assert.equal(figure.citations.length, 0);
      } else {
        assert.equal(typeof figure.value, 'string');
        assert.ok(figure.citations.length > 0, figure.id);
        for (const cite of figure.citations) {
          assert.match(cite.signature, /^[1-9A-HJ-NP-Za-km-z]{80,88}$/);
          assert.equal(Number.isSafeInteger(cite.slot), true);
        }
      }
    }
  }
  const abr = await guestCase('abr');
  const quotes = abr.packet.figures.filter(row => row.id.startsWith('buy:'));
  assert.equal(quotes.length, 14);
  assert.equal(abr.packet.figures.find(row => row.id === 'sells').value, null);
  assert.equal(JSON.parse(new TextDecoder().decode(abrFile)).sells, 1);
  assert.equal(abr.packet.figures.some(row => row.label === 'Sells' && row.value === '1'), false);
  const dolly = await guestCase('dolly');
  const lower = dolly.packet.figures.find(row => row.id === 'first-sale-min');
  assert.equal(lower.status, 'derived');
  assert.equal(lower.value, '0');
  assert.ok(lower.citations.length >= 2);
  assert.equal(dolly.packet.subject.symbol, null);
  assert.equal(dolly.packet.figures.find(row => row.id === 'token-symbol').value, null);
});

test('case page escapes text, cites every number, and publishes share metadata', async () => {
  const model = await guestCase('abr');
  const hostile = structuredClone(model);
  hostile.lede = '</style><script>alert(1)</script>';
  hostile.packet.figures[0].label = '<img src=x onerror=alert(1)>';
  const evil = renderCaseHtml(hostile, 'https://proofoftouch.com');
  assert.match(evil, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(evil, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.equal(evil.includes('<script'), false);
  assert.equal(evil.includes('<img'), false);
  assert.equal(caseOrigin('https://evil.example/case/abr'), 'https://proofoftouch.com');
  assert.equal(caseOrigin('http://127.0.0.1:5173/case/abr'), 'http://127.0.0.1:5173');

  for (const id of ['abr', 'dolly']) {
    const response = await call(casePage, id, 'https://evil.example/case/' + id);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-security-policy'), /default-src 'none'/);
    assert.match(response.headers.get('content-security-policy'), /script-src 'none'/);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('cache-control'), 'public, max-age=300, must-revalidate');
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal(html.includes('evil.example'), false);
    assert.match(html, /property="og:image" content="https:\/\/proofoftouch\.com\/case\/[a-z]+\/card"/);
    assert.match(html, /property="og:image:width" content="1200"/);
    assert.match(html, /property="og:image:height" content="630"/);
    assert.match(html, /name="twitter:card" content="summary_large_image"/);
    assert.match(html, new RegExp(`rel="canonical" href="https://proofoftouch.com/case/${id}"`));
    assert.match(html, /href="\/case\/[a-z]+\/packet"/);
    assert.doesNotMatch(html, /<script|javascript:|onerror=|x\.com|intent|Nietzschean/i);
    assert.doesNotMatch(digitsLeft(html), /\d/);
    const shown = await guestCase(id);
    const cited = new Set(shown.packet.figures.flatMap(row => row.value == null ? [] : [row.value]));
    cited.add(shown.packet.subject.mint);
    for (const slot of shown.packet.figures.flatMap(row => row.citations.map(cite => String(cite.slot)))) cited.add(slot);
    cited.add(String(shown.packet.packetVersion));
    for (const window of shown.packet.supply.windows) {
      const anchor = window.anchor;
      if (anchor?.status === 'cited') {
        if (anchor.signature) cited.add(anchor.signature);
        if (anchor.slot != null) cited.add(String(anchor.slot));
        if (anchor.contextSlot != null) cited.add(String(anchor.contextSlot));
      }
      for (const row of window.denominators) {
        if (row.value != null) cited.add(String(row.value));
        if (row.contextSlot != null) cited.add(String(row.contextSlot));
        if (row.confirmingContextSlot != null) cited.add(String(row.confirmingContextSlot));
        if (row.ownerContextSlot != null) cited.add(String(row.ownerContextSlot));
        if (row.signature) cited.add(row.signature);
        if (row.slot != null) cited.add(String(row.slot));
        if (row.decimals != null) cited.add(String(row.decimals));
        for (const owner of row.owners || []) {
          cited.add(owner.owner);
          cited.add(String(owner.amount));
        }
      }
      for (const key of ['accountsExamined', 'resolvedOwners', 'observedHolderSupply', 'excludedUnits', 'unresolvedUnits', 'slot']) {
        if (window.coverage?.[key] != null) cited.add(String(window.coverage[key]));
      }
    }
    for (const value of html.matchAll(/<data value="([^"]*)"/g)) assert.equal(cited.has(value[1]), true, value[1]);
  }
  const dollyPage = await (await call(casePage, 'dolly')).text();
  assert.match(dollyPage, /does not establish that the transferred units were the units spent/);
  const missed = await call(casePage, '<script>alert(1)</script>');
  assert.equal(missed.status, 404);
  assert.equal(await missed.text(), 'Not found.\n');
  assert.equal(missed.headers.get('cache-control'), 'no-store');
  assert.equal(missed.headers.get('content-type'), 'text/plain; charset=utf-8');
});

test('packet download and card image use safe headers', async () => {
  const packet = await call(casePacket, ABR_MINT);
  assert.equal(packet.status, 200);
  assert.match(packet.headers.get('content-type'), /^application\/json/);
  assert.equal(packet.headers.get('content-disposition'), 'attachment; filename="pot-case-abr.json"');
  assert.equal(packet.headers.get('x-content-type-options'), 'nosniff');
  const body = await packet.json();
  assert.equal(body.packetDigest, (await guestCase('abr')).packet.packetDigest);
  assert.equal(body.subject.mint, ABR_MINT);
  const card = await call(caseCard, 'dolly');
  const bytes = Buffer.from(await card.arrayBuffer());
  assert.equal(card.headers.get('content-type'), 'image/png');
  assert.equal(card.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(card.headers.get('cache-control'), 'public, max-age=300, must-revalidate');
  const image = decodePng(bytes);
  assert.equal(image.width, CARD_WIDTH);
  assert.equal(image.height, CARD_HEIGHT);
  assert.deepEqual(image.pixel(0, 0), [16, 38, 28]);
  assert.deepEqual(image.pixel(CARD_INK.x, CARD_INK.y), [244, 239, 226]);
  assert.notEqual(Buffer.compare(bytes, renderCaseCard((await guestCase('abr')).cardLines)), 0);
  const missed = await call(casePacket, '../abr-buyer-sample.json');
  assert.equal(missed.status, 404);
  assert.equal(missed.headers.get('cache-control'), 'no-store');
});

function decodePng(png) {
  let offset = 8, width = 0, height = 0;
  const parts = [];
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString();
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); }
    if (type === 'IDAT') parts.push(data);
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(parts));
  return { width, height, pixel(x, y) { const index = y * (width * 3 + 1) + 1 + x * 3; return [raw[index], raw[index + 1], raw[index + 2]]; } };
}

import { createElement as h } from 'react';
import { VERDICT_LABELS } from './token-page.mjs';
import { checkSummary } from './verdict-receipt.mjs';

const verdictLabels = new Set(VERDICT_LABELS);

const TONE = {
  safe: '#3DDB94',
  watch: '#F6B84B',
  risk: '#FF5C5C',
  idle: '#8B9A93',
};

function toneColor(tone) {
  return TONE[tone] || TONE.idle;
}

function pillWash(tone) {
  if (tone === 'risk') return 'rgba(255,92,92,.16)';
  if (tone === 'watch') return 'rgba(246,184,75,.16)';
  if (tone === 'safe') return 'rgba(61,219,148,.16)';
  return 'rgba(139,154,147,.16)';
}

function clip(value, max) {
  const text = String(value || '');
  if (text.length <= max) return text;
  return text.slice(0, max - 1).replace(/[.,;:]$/, '') + '…';
}

/** The receipt already chose the word. A missing label stays hidden. */
function reasonPillLabel(reason) {
  const label = typeof reason?.label === 'string' ? reason.label.trim() : '';
  return label;
}

function heroLabel(model) {
  return verdictLabels.has(model?.label) ? model.label : '';
}

function linesOf(value, width, maxLines) {
  const words = String(value || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const next = line ? line + ' ' + word : word;
    if (line && next.length > width) {
      lines.push(line);
      line = word;
      if (lines.length === maxLines) break;
    } else line = next;
  }
  if (line && lines.length < maxLines) lines.push(line);
  const shown = lines.join(' ');
  if (shown.length < words.join(' ').length && lines.length) {
    lines[lines.length - 1] = lines[lines.length - 1].replace(/[.,;:]$/, '') + '…';
  }
  return lines;
}

/** Satori tree. The mark is the PNG data URL, never a redrawn path. */
export function verdictCardElement(model, logoUrl) {
  if (typeof logoUrl !== 'string' || !logoUrl.startsWith('data:image/png;base64,')) {
    throw new Error('The proof mark PNG is required.');
  }
  const tone = toneColor(model?.tone);
  const wash = model?.tone === 'risk' ? 'rgba(255,92,92,.16)' : model?.tone === 'watch' ? 'rgba(246,184,75,.16)' : model?.tone === 'safe' ? 'rgba(61,219,148,.16)' : 'rgba(139,154,147,.16)';
  const name = model?.name || model?.mintShort || 'Solana token';
  const sentence = linesOf(model?.sentence || (model?.unavailable && !model?.breadth ? 'source unavailable' : ''), 42, 2);
  const checks = Array.isArray(model?.checks) && model.checks.length ? model.checks : null;
  const counts = checks ? null : model?.counts;
  const tiles = counts ? [
    ['Concern', counts.red, 'risk'],
    ['Watch', counts.amber, 'watch'],
    ['Clean', counts.green, 'safe'],
    ['Not checked', counts.grey, 'idle'],
  ].filter(([, count]) => count > 0) : [];
  const reasons = checks || (Array.isArray(model?.reasons) ? model.reasons : []).slice(0, 3);
  const breadth = linesOf((checks ? checkSummary(checks) : model?.breadth) || '', 72, 3);
  const figures = Array.isArray(model?.figures) ? model.figures : [];
  const live = figures.filter(row =>
    (row.label === 'Holders' || row.label === 'Liquidity') && row.evidence && row.value && row.value !== 'source unavailable' && row.value !== 'N/A' && !/placeholder/i.test(row.value));
  const partials = figures.filter(row => row?.source === 'partial' && row.value && !/placeholder/i.test(row.value));
  const hero = heroLabel(model);
  return h('div', {
    style: {
      width: '1200px', height: '630px', display: 'flex', flexDirection: 'column',
      padding: '36px 56px 30px', backgroundColor: '#090D0C', backgroundImage: `linear-gradient(90deg, ${tone} 6px, transparent 6px), radial-gradient(640px 360px at 100% 0%, ${wash}, transparent 70%), radial-gradient(760px 340px at 0% -10%, rgba(182,215,156,.14), transparent 70%)`,
      color: '#EEF4EF',
    },
  },
  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
    h('div', { style: { display: 'flex', alignItems: 'center' } },
      h('img', { src: logoUrl, width: 44, height: 44, style: { borderRadius: '10px' } }),
      h('span', { style: { marginLeft: '14px', fontSize: '26px', fontWeight: 600 } }, 'Proof of Touch'),
    ),
    h('span', { style: { fontSize: '14px', letterSpacing: '0.08em', color: '#7F8F87' } },
      model?.checkedAt ? 'VERDICT · CHECKED ' + [model.observedAt?.slice(0, 10), model.checkedAt].filter(Boolean).join(' · ') : 'VERDICT'),
  ),
  h('div', { style: { display: 'flex', flex: 1, marginTop: '28px', alignItems: 'flex-start' } },
    h('div', { style: { display: 'flex', flexDirection: 'column', flex: 1, paddingRight: '28px' } },
      h('div', { style: { display: 'flex', alignItems: 'baseline' } },
        h('span', { style: { fontSize: '44px', fontWeight: 700 } }, name),
        model?.symbol ? h('span', { style: { marginLeft: '12px', fontSize: '24px', color: '#7F8F87' } }, model.symbol) : null,
      ),
      model?.mintShort ? h('span', { style: { marginTop: '8px', fontSize: '15px', color: '#AEBCB4' } }, model.mintShort) : null,
      hero ? h('span', { style: { marginTop: '18px', fontSize: '20px', fontWeight: 600, color: tone } }, hero) : null,
      model?.figure ? h('div', { style: { display: 'flex', alignItems: 'flex-end', marginTop: '8px' } },
        h('span', { style: { fontSize: '120px', fontWeight: 800, lineHeight: 0.9, color: tone } }, model.figure),
        model.unit ? h('span', { style: { marginLeft: '16px', marginBottom: '14px', fontSize: '36px', fontWeight: 700, color: tone } }, model.unit) : null,
      ) : null,
      ...sentence.map((line, index) => h('span', { key: index, style: { marginTop: index ? '0' : '12px', fontSize: '27px', fontWeight: 500, color: '#EEF4EF' } }, line)),
      ...breadth.map((line, index) => h('span', { key: 'breadth-' + index, style: { marginTop: index ? '0' : '14px', fontSize: '18px', fontWeight: 600, color: '#AEBCB4' } }, line)),
      live.length ? h('div', { style: { display: 'flex', marginTop: '16px' } },
        ...live.map(row => h('div', { key: row.label, style: { display: 'flex', flexDirection: 'column', marginRight: '28px' } },
          h('span', { style: { fontSize: '13px', letterSpacing: '0.08em', color: '#7F8F87' } }, row.label.toUpperCase()),
          h('span', { style: { fontSize: '28px', fontWeight: 700, color: '#EEF4EF' } }, row.value),
          row.asOf ? h('span', { style: { fontSize: '14px', color: '#AEBCB4', marginTop: '4px' } }, row.asOf) : null,
        )),
      ) : null,
      ...partials.map(row => h('span', { key: 'partial-' + row.label, style: { marginTop: '10px', fontSize: '16px', color: '#AEBCB4', maxWidth: '640px' } }, [row.value, row.asOf].filter(Boolean).join(' · '))),
    ),
    tiles.length || reasons.length ? h('div', { style: { display: 'flex', flexDirection: 'column', alignSelf: 'flex-start', marginLeft: '8px', padding: '12px 14px', backgroundColor: '#111816', borderRadius: '16px', maxWidth: '520px' } },
      ...tiles.map(([label, count, tileTone]) => h('div', { key: label, style: { display: 'flex', justifyContent: 'space-between', marginTop: '4px', color: toneColor(tileTone) } },
        h('span', { style: { fontSize: '16px', marginRight: '18px' } }, label),
        h('span', { style: { fontSize: '22px', fontWeight: 700 } }, String(count)),
      )),
      ...reasons.map(reason => {
        const pill = reasonPillLabel(reason);
        return h('div', { key: reason.title, style: { display: 'flex', alignItems: 'center', marginTop: '8px' } },
          pill ? h('span', { style: { display: 'flex', flexShrink: 0, whiteSpace: 'nowrap', padding: '3px 8px', borderRadius: '999px', backgroundColor: pillWash(reason.tone), color: toneColor(reason.tone), fontSize: '13px', fontWeight: 700 } }, pill) : null,
          h('span', { style: { marginLeft: pill ? '8px' : '0', fontSize: '15px', color: '#EEF4EF' } }, clip(reason.title, 56)),
        );
      }),
    ) : h('div', { style: { display: 'flex', alignSelf: 'flex-start', marginLeft: '8px', color: '#AEBCB4', fontSize: '22px' } }, 'source unavailable'),
  ),
  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', borderTop: '1px solid rgba(236,244,238,.14)', paddingTop: '16px' } },
    h('span', { style: { fontSize: '14px', color: '#7F8F87' } }, ['Not investment advice', ...(Array.isArray(model?.credits) ? model.credits.map(row => row?.label).filter(Boolean) : []), 'Chain facts: Solana RPC'].join(' · ')),
    h('span', { style: { fontSize: '22px', fontWeight: 600, color: '#B6D79C' } }, model?.mint ? 'proofoftouch.com/receipt/' + model.mintShort : 'proofoftouch.com'),
  ));
}

export async function renderVerdictCard(model, logoUrl) {
  const { ImageResponse } = await import('next/og.js');
  const response = new ImageResponse(verdictCardElement(model, logoUrl), { width: 1200, height: 630 });
  return new Uint8Array(await response.arrayBuffer());
}

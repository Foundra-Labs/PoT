'use client';

import { useEffect } from 'react';
import { confirmedDetail, QUOTE_HOLD } from '@/lib/proof/pricing-page.mjs';
import { buildPricingTransaction } from '@/lib/proof/pricing-payment.mjs';
import { lamportsForUsd, quoteStillOpen } from '@/lib/proof/pricing.mjs';
import { isSignature } from '@/lib/proof/scan-payment.mjs';
import { scanWalletChoices } from '@/lib/proof/scan-wallet-payment.mjs';

type Receipt = {
  signature?: string;
  href?: string;
  passEnds?: string | null;
  amount?: number | string;
  balance?: number;
  paidCredits?: number;
};

type Order = {
  id: string;
  plan: string;
  usd: number;
  asset: string;
  expires: number;
  payUrl?: string;
  wallet?: string;
  receiving?: string;
  reference?: string;
  lamports?: number;
  usdcAmount?: string;
  usdcAccount?: string;
  status?: string;
  receipt?: Receipt;
};

type Boot = {
  solPrice: number | null;
  receiving: string;
  rails: string[];
  order: Order | null;
  previewState: string;
};

const SAFE_ERROR = new Set([
  'SOL price is unavailable.',
  'Connect a wallet to pay.',
  'That payment rail is unavailable.',
  'Unknown plan',
  'Could not open this order.',
  'Payments are unavailable.',
  'Too many payment requests. Wait a minute.',
  'Not available',
]);

function solText(lamports: number) {
  const value = BigInt(lamports);
  const base = BigInt('1000000000');
  const whole = value / base;
  const frac = (value % base).toString().padStart(9, '0').replace(/0+$/, '');
  return frac ? whole.toString() + '.' + frac : whole.toString();
}

function money(usd: number) {
  return '$' + usd;
}

function usdc(usd: number) {
  return usd.toFixed(2) + ' USDC';
}

export function PricingDesk() {
  useEffect(() => {
    const rootNode = document.getElementById('pricing-root');
    const bootNode = document.getElementById('pricing-boot');
    const scrimNode = document.getElementById('scrim');
    const sheetNode = document.getElementById('sheet');
    if (!rootNode || !bootNode || !scrimNode || !sheetNode) return;
    const root: HTMLElement = rootNode;
    const scrim: HTMLElement = scrimNode;
    const sheet: HTMLElement = sheetNode;
    const boot = JSON.parse(bootNode.textContent || '{}') as Boot;
    const text = (id: string, value: string) => {
      const node = document.getElementById(id);
      if (node) node.textContent = value;
    };
    const hide = (id: string, hidden: boolean) => {
      const node = document.getElementById(id);
      if (node) node.hidden = hidden;
    };
    let term = 30;
    let credits = 60;
    let usd = 12;
    let planId = 'credits-60';
    let kind: 'pro' | 'credits' = 'pro';
    let token: 'usdc' | 'sol' = 'usdc';
    let state = 'idle';
    let order: Order | null = boot.order && boot.order.id ? boot.order : null;
    let opener: HTMLElement | null = null;
    let announced = '';
    let busy = false;
    let checking = false;
    let requiresSignIn = false;
    let attempt = '';

    function readAttempt() {
      if (!order) return '';
      try {
        const saved = localStorage.getItem('pot-pricing-attempt:' + order.id);
        if (saved === 'pending' || isSignature(saved)) return saved || '';
      } catch { /* The in-memory marker still covers this page. */ }
      return attempt;
    }

    function rememberAttempt(value: string) {
      if (!order) return;
      attempt = value;
      try {
        const key = 'pot-pricing-attempt:' + order.id;
        if (value) localStorage.setItem(key, value);
        else localStorage.removeItem(key);
      } catch { /* The in-memory marker still covers this page. */ }
    }

    function estimateSol(amount: number) {
      const lamports = boot.solPrice ? lamportsForUsd(amount, boot.solPrice) : null;
      return lamports ? solText(lamports) + ' SOL' : 'SOL price unavailable';
    }

    function usdAttr(button: Element | null) {
      const value = Number(button?.getAttribute('data-usd'));
      return Number.isInteger(value) && value >= 0 ? value : null;
    }

    function view() {
      if (order?.plan) {
        if (order.plan === 'pro-365') return { usd: order.usd, plan: order.plan, name: 'Pro · 365 days', note: 'The pass ends 365 days after it starts, or 365 days after the current end if you already have one.' };
        if (order.plan === 'pro-30') return { usd: order.usd, plan: order.plan, name: 'Pro · 30 days', note: 'The pass ends 30 days after it starts, or 30 days after the current end if you already have one.' };
        const creditsInPlan = order.plan === 'credits-20' ? 20 : order.plan === 'credits-200' ? 200 : 60;
        return { usd: order.usd, plan: order.plan, name: creditsInPlan + ' credits', note: '1 credit is 1 health check after the first 3 a day. Credits do not expire.' };
      }
      if (kind === 'pro') {
        const selected = root.querySelector('#term button[aria-pressed="true"]');
        const days = Number(selected?.getAttribute('data-term')) || term;
        const price = usdAttr(selected);
        return {
          usd: price === null ? 0 : price,
          plan: selected?.getAttribute('data-plan') || (days === 365 ? 'pro-365' : 'pro-30'),
          name: 'Pro · ' + days + ' days',
          note: 'The pass ends ' + days + ' days after it starts, or ' + days + ' days after the current end if you already have one.',
        };
      }
      return { usd, plan: planId, name: credits + ' credits', note: '1 credit is 1 health check after the first 3 a day. Credits do not expire.' };
    }

    function amountLabel() {
      const current = view();
      if (token === 'sol') {
        if (order?.asset === 'SOL' && order.lamports) return solText(order.lamports) + ' SOL';
        return estimateSol(current.usd);
      }
      if (order?.usdcAmount) return (Number(order.usdcAmount) / 1_000_000).toFixed(2) + ' USDC';
      return usdc(current.usd);
    }

    function setState(next: string) {
      state = next;
      sheet.dataset.s = next;
      const map: Record<string, string> = { idle: 'choose', quote: 'pay', awaiting: 'pay', expired: 'pay', error: 'pay', confirmed: 'done' };
      const keys = ['choose', 'pay', 'done'];
      const at = keys.indexOf(map[next] || 'choose');
      sheet.querySelectorAll('#steps i').forEach(node => {
        const key = node.getAttribute('data-k') || '';
        const idx = keys.indexOf(key);
        node.className = next === 'confirmed' || idx < at ? 'done' : idx === at ? 'now' : '';
      });
      const current = view();
      const amount = amountLabel();
      text('sum-name', current.name);
      text('sum-note', current.note);
      text('sum-total', money(current.usd));
      text('tok-usdc', usdc(current.usd));
      text('tok-sol', order?.asset === 'SOL' && order.lamports ? solText(order.lamports) + ' SOL' : estimateSol(current.usd));
      text('q-amt', amount);
      text('q-hold-l', QUOTE_HOLD);
      const main = document.getElementById('main-btn');
      const labels: Record<string, string> = {
        idle: 'Get quote',
        quote: 'Pay ' + amount + ' with wallet',
        awaiting: 'Check payment',
        confirmed: 'Done',
        expired: 'Get a new quote',
        error: 'Check again',
      };
      if (main) {
        main.textContent = labels[next] || 'Get quote';
        main.className = 'btn btn--block' + (next === 'awaiting' ? '' : ' btn--brand');
      }
      const sol = token === 'sol';
      const quoted = next === 'quote' || next === 'awaiting' || next === 'expired' || next === 'error';
      hide('q-rate', !(sol && quoted));
      hide('q-hold-row', !(sol && quoted));
      hide('q-bar', !(sol && (next === 'quote' || next === 'awaiting')));
      hide('q-src', !(sol && quoted));
      const locked = !(next === 'idle' || next === 'expired');
      sheet.querySelectorAll('#tok button').forEach(button => {
        const own = button.getAttribute('data-rail');
        const pressed = own === token;
        button.setAttribute('aria-pressed', String(pressed));
        button.setAttribute('aria-checked', String(pressed));
        button.setAttribute('aria-disabled', String(locked));
      });
      const close = document.getElementById('close');
      if (close) close.toggleAttribute('disabled', busy);
    }

    function tick() {
      const hold = document.getElementById('q-hold');
      const bar = document.querySelector('#q-bar i') as HTMLElement | null;
      const live = document.getElementById('q-live');
      if (!order || (state !== 'quote' && state !== 'awaiting')) return;
      if (token !== 'sol') {
        if (state === 'quote' && !quoteStillOpen(order)) setState('expired');
        return;
      }
      const left = Math.max(0, Math.ceil((order.expires - Date.now()) / 1000));
      if (hold) hold.textContent = left ? String(Math.floor(left / 60)).padStart(2, '0') + ':' + String(left % 60).padStart(2, '0') : 'Expired';
      if (bar) bar.style.width = (left / 600 * 100) + '%';
      if (live && left === 60 && announced !== '60') {
        live.textContent = 'Quote held for 60 seconds.';
        announced = '60';
      }
      if (!left && state === 'quote') {
        if (bar) bar.style.width = '0%';
        if (live && announced !== '0') {
          live.textContent = 'This quote expired.';
          announced = '0';
        }
        setState('expired');
      }
    }

    async function post(body: Record<string, unknown>) {
      const response = await fetch('/api/pricing', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await response.json().catch(() => ({})) as {
        id?: string;
        error?: string;
        signIn?: boolean;
        x?: boolean;
        blockhash?: string;
        status?: string;
        balance?: number;
        paidCredits?: number;
        receipt?: Receipt;
      };
      return { ok: response.ok, status: response.status, data };
    }

    function safe(value: unknown) {
      return typeof value === 'string' && SAFE_ERROR.has(value) ? value : 'Could not open this order.';
    }

    function close() {
      if (busy) return;
      scrim.classList.remove('open');
      opener?.focus();
    }

    function open(nextKind: 'pro' | 'credits', button: HTMLElement | null) {
      kind = nextKind;
      order = null;
      attempt = '';
      requiresSignIn = false;
      opener = button;
      text('idle-copy', 'Get a quote, approve it in your Solana wallet, and we grant it once the transaction is final. We never see a wallet secret.');
      scrim.classList.add('open');
      setState('idle');
      document.getElementById('close')?.focus();
    }

    async function getQuote() {
      if (busy) return;
      if (token === 'sol' && !boot.solPrice) {
        text('idle-copy', 'SOL price is unavailable.');
        setState('idle');
        return;
      }
      busy = true;
      const current = view();
      const rail = token === 'sol' ? 'SOL' : 'USDC';
      const result = await post({ action: 'order', plan: current.plan, rail });
      busy = false;
      if (result.status === 401 && result.data.signIn) {
        text('idle-title', 'Sign in to pay');
        text('idle-copy', 'The pass or credits are added to that account.');
        document.getElementById('idle-sign')?.removeAttribute('hidden');
        setState('idle');
        return;
      }
      if (!result.ok || typeof result.data.id !== 'string') {
        text('idle-copy', safe(result.data.error));
        setState('idle');
        return;
      }
      window.location.href = '/pricing?order=' + result.data.id;
    }

    async function requote() {
      if (!order) {
        setState('idle');
        return;
      }
      if (order.asset !== 'SOL') {
        order = null;
        await getQuote();
        return;
      }
      const result = await post({ action: 'requote', id: order.id });
      if (result.ok && result.data.id) window.location.href = '/pricing?order=' + result.data.id;
      else setState('error');
    }

    function awaitPayment(submitted: boolean) {
      text('await-title', submitted ? 'Payment seen. Waiting for Solana to finalize.' : 'Waiting for your payment.');
      text('await-copy', submitted
        ? 'You can reopen this checkout link to check again.'
        : 'Check your wallet activity before making another payment.');
      hide('await-sign', true);
      setState('awaiting');
    }

    function openPayUrl() {
      if (!order?.payUrl) {
        setState('error');
        return;
      }
      if (!quoteStillOpen(order)) {
        setState('expired');
        return;
      }
      rememberAttempt('pending');
      awaitPayment(false);
      window.location.href = order.payUrl;
    }

    async function pay() {
      if (!order || busy) return;
      if (readAttempt()) { await confirm(); return; }
      busy = true;
      let walletOpened = false;
      try {
        if (!order.wallet || !order.receiving || !order.reference) {
          openPayUrl();
          return;
        }
        const prepared = await post({ action: 'blockhash', id: order.id });
        if (prepared.data.status === 'finalized' && prepared.data.receipt) {
          await complete(prepared.data.receipt);
          return;
        }
        const blockhash = prepared.data.blockhash;
        if (!prepared.ok || typeof blockhash !== 'string') {
          setState(prepared.status === 409 ? 'expired' : 'error');
          return;
        }
        const provider = scanWalletChoices(window, order.wallet)[0]?.provider;
        if (!provider?.signAndSendTransaction) {
          openPayUrl();
          return;
        }
        const transaction = buildPricingTransaction(order, blockhash);
        if (readAttempt()) { await confirm(); return; }
        rememberAttempt('pending');
        awaitPayment(false);
        walletOpened = true;
        const sent = await provider.signAndSendTransaction(transaction);
        const signature = typeof sent === 'string' ? sent : sent?.signature || '';
        if (isSignature(signature)) {
          rememberAttempt(signature);
          awaitPayment(true);
          await confirm();
        }
      } catch (error) {
        if (walletOpened && (error as { code?: number })?.code === 4001) {
          rememberAttempt('');
          setState(quoteStillOpen(order) ? 'quote' : 'expired');
        } else if (!walletOpened) setState('error');
      } finally {
        busy = false;
        document.getElementById('close')?.removeAttribute('disabled');
      }
    }

    function showReceipt(receipt: Receipt) {
      const current = view();
      text('r-plan', current.name);
      const lamports = typeof receipt.amount === 'number' ? receipt.amount : order?.lamports;
      text('r-paid', token === 'sol' && lamports ? solText(lamports) + ' SOL' : usdc(order?.usd || current.usd));
      text('r-extra-l', kind === 'pro' || current.plan.startsWith('pro') ? 'Pass ends' : 'Credits');
      text('r-extra', receipt.passEnds
        ? new Date(receipt.passEnds).toLocaleDateString(undefined, { dateStyle: 'medium' })
        : current.name);
      const link = document.getElementById('r-receipt');
      if (!link) return;
      const label = typeof receipt.signature === 'string' && receipt.signature.length > 8
        ? receipt.signature.slice(0, 4) + '…' + receipt.signature.slice(-4)
        : '';
      if (receipt.href) {
        const anchor = document.createElement('a');
        anchor.id = 'r-receipt';
        anchor.href = receipt.href;
        anchor.textContent = label;
        anchor.className = 'mono';
        link.replaceWith(anchor);
      } else link.textContent = label;
    }

    function returnedBalance(value: unknown) {
      return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null;
    }

    async function liveBalance(payload: { balance?: number; paidCredits?: number; receipt?: { balance?: number; paidCredits?: number } }) {
      const direct = returnedBalance(payload.balance) ?? returnedBalance(payload.paidCredits)
        ?? returnedBalance(payload.receipt?.balance) ?? returnedBalance(payload.receipt?.paidCredits);
      if (direct !== null) return direct;
      try {
        const response = await fetch('/api/account?summary=1&credits=1', { cache: 'no-store', credentials: 'same-origin' });
        const body = await response.json().catch(() => null) as { paidCredits?: number } | null;
        const paid = returnedBalance(body?.paidCredits);
        if (response.ok && paid !== null) return paid;
      } catch { /* the balance was not returned */ }
      return null;
    }

    async function complete(receipt: Receipt, payload: { balance?: number; paidCredits?: number; receipt?: Receipt } = { receipt }) {
      if (!order) return;
      const current = order;
      rememberAttempt('');
      showReceipt(receipt);
      text('confirmed-copy', confirmedDetail(order.plan, null));
      setState('confirmed');
      if (order.plan.startsWith('credits')) {
        const balance = await liveBalance(payload);
        if (order === current) text('confirmed-copy', confirmedDetail(order.plan, balance));
      }
    }

    async function confirm() {
      if (!order || checking || state === 'confirmed') return;
      checking = true;
      const current = order;
      const signature = readAttempt();
      awaitPayment(isSignature(signature));
      try {
        const result = await post({ action: 'confirm', id: current.id, ...(isSignature(signature) ? { signature } : {}) });
        if (order !== current || sheet.dataset.s === 'confirmed') return;
        requiresSignIn = result.status === 401 || result.status === 404;
        if (requiresSignIn) {
          text('await-title', 'Sign in to check your payment.');
          text('await-copy', 'Use the account that opened this order.');
          hide('await-sign', false);
        } else if (result.data.status === 'finalized' && result.data.receipt) {
          await complete(result.data.receipt, result.data);
        } else if (result.data.status === 'failed') setState('error');
      } catch {
        // Keep the attempt and allow the same confirmation to be retried.
      } finally {
        checking = false;
      }
    }

    function press(selector: string, apply: (button: Element) => void) {
      const buttons = [...root.querySelectorAll(selector)];
      buttons.forEach((button, index) => {
        button.addEventListener('keydown', event => {
          const key = (event as KeyboardEvent).key;
          if (key !== 'ArrowRight' && key !== 'ArrowLeft' && key !== 'ArrowDown' && key !== 'ArrowUp') return;
          event.preventDefault();
          const dir = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1;
          const next = buttons[(index + dir + buttons.length) % buttons.length] as HTMLElement;
          next.click();
          next.focus();
        });
        button.addEventListener('click', () => apply(button));
      });
    }

    root.querySelectorAll('[data-open]').forEach(button => {
      button.addEventListener('click', () => open(button.getAttribute('data-open') === 'credits' ? 'credits' : 'pro', button as HTMLElement));
    });
    press('#term button', button => {
      term = Number(button.getAttribute('data-term')) || 30;
      root.querySelectorAll('#term button').forEach(item => {
        const on = item === button;
        item.setAttribute('aria-pressed', String(on));
        item.setAttribute('aria-checked', String(on));
      });
      const price = usdAttr(button);
      text('pro-price', price === null ? '' : '$' + price);
      text('pro-unit', 'for ' + term + ' days');
      text('pro-cta', price === null ? '' : 'Pay $' + price);
      if (!order && state === 'idle') setState('idle');
    });
    press('#packs .pack', button => {
      credits = Number(button.getAttribute('data-credits')) || 60;
      usd = Number(button.getAttribute('data-usd')) || 12;
      planId = button.getAttribute('data-plan') || 'credits-60';
      root.querySelectorAll('#packs .pack').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
      text('cr-price', '$' + usd);
      text('cr-unit', 'for ' + credits + ' credits');
      text('cr-cta', 'Pay $' + usd);
      if (!order && state === 'idle') setState('idle');
    });
    press('#tok button', button => {
      if (button.getAttribute('aria-disabled') === 'true') return;
      if (button.getAttribute('data-rail') === 'sol' && !boot.solPrice) return;
      token = button.getAttribute('data-rail') === 'sol' ? 'sol' : 'usdc';
      setState(state);
    });
    document.getElementById('change')?.addEventListener('click', () => {
      order = null;
      setState('idle');
    });
    document.getElementById('close')?.addEventListener('click', close);
    scrim.addEventListener('click', event => { if (event.target === scrim) close(); });
    document.addEventListener('keydown', event => {
      if (!scrim.classList.contains('open')) return;
      if (event.key === 'Escape') { close(); return; }
      if (event.key !== 'Tab') return;
      const nodes = [...sheet.querySelectorAll('a,button,summary')].filter(node => {
        const item = node as HTMLElement;
        if (item.hidden || item.hasAttribute('disabled')) return false;
        let current: HTMLElement | null = item;
        while (current && current !== document.body) {
          if (current.hidden || getComputedStyle(current).display === 'none') return false;
          current = current.parentElement;
        }
        return true;
      }) as HTMLElement[];
      if (!nodes.length) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });
    document.getElementById('main-btn')?.addEventListener('click', () => {
      if (state === 'idle') void getQuote();
      else if (state === 'quote') void pay();
      else if (state === 'expired') void requote();
      else if (state === 'awaiting' || state === 'error') void confirm();
      else if (state === 'confirmed') window.location.href = '/pricing';
    });
    document.getElementById('copylink')?.addEventListener('click', () => {
      const value = order?.payUrl || '';
      if (value) void navigator.clipboard?.writeText(value);
    });
    const qr = document.getElementById('qrwrap');
    const syncQr = () => { if (qr instanceof HTMLDetailsElement) qr.open = window.innerWidth >= 760; };
    syncQr();
    window.addEventListener('resize', syncQr);
    const timer = window.setInterval(tick, 1000);
    const pollPayment = () => { if (state === 'awaiting' && !requiresSignIn && order) void confirm(); };
    const poll = window.setInterval(pollPayment, 4000);
    const onVisible = () => { if (document.visibilityState === 'visible') pollPayment(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', pollPayment);

    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const preview = hash.get('checkout') === '1' ? hash.get('state') || '' : '';
    if (order) {
      kind = order.plan.startsWith('credits') ? 'credits' : 'pro';
      if (order.plan === 'pro-365') term = 365;
      if (order.plan === 'credits-20') { credits = 20; usd = 5; planId = order.plan; }
      if (order.plan === 'credits-60') { credits = 60; usd = 12; planId = order.plan; }
      if (order.plan === 'credits-200') { credits = 200; usd = 30; planId = order.plan; }
      token = order.asset === 'SOL' ? 'sol' : 'usdc';
      scrim.classList.add('open');
      if (order.receipt) void complete(order.receipt);
      else if (readAttempt()) void confirm();
      else {
        setState(quoteStillOpen(order) ? 'quote' : 'expired');
        if (token === 'sol') tick();
      }
    } else if (preview) {
      if (hash.get('plan') === 'credits') kind = 'credits';
      if (hash.get('token') === 'sol' && boot.solPrice) token = 'sol';
      scrim.classList.add('open');
      setState(preview);
      if (preview === 'confirmed') {
        text('r-plan', view().name);
        text('r-paid', token === 'sol' ? estimateSol(view().usd) : usdc(view().usd));
        text('r-extra-l', kind === 'pro' ? 'Pass ends' : 'Credits');
        text('r-extra', kind === 'pro' ? 'Preview' : view().name);
        text('r-receipt', '');
        text('confirmed-copy', confirmedDetail(view().plan, null));
      }
    }

    return () => {
      window.clearInterval(timer);
      window.clearInterval(poll);
      window.removeEventListener('resize', syncQr);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', pollPayment);
    };
  }, []);
  return null;
}

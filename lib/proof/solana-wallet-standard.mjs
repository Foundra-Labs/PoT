// Wallet Standard discovery. Wallets register through the same events as
// @wallet-standard/app, whether the wallet or this page loads first.
import { getWallets } from '@wallet-standard/app';
import { SolanaSignAndSendTransaction, SolanaSignMessage, SolanaSignTransaction } from '@solana/wallet-standard-features';
import { Transaction, VersionedTransaction } from '@solana/web3.js';
import { encode58 } from './core.mjs';
import { signatureBytes } from './wallet-sign.mjs';

const chain = 'solana:mainnet';
const byWindow = new WeakMap();
const adapters = new WeakMap();
// Names published by @solana-mobile/wallet-standard-mobile. Matched locally so
// the mobile package stays out of the page until an Android browser needs it.
const remoteNames = new Set(['Mobile Wallet Adapter', 'Remote Mobile Wallet Adapter']);

const listed = wallet => wallet.accounts?.filter(account => account.chains?.includes(chain)) ?? [];

function adapter(wallet) {
  const cached = adapters.get(wallet);
  if (cached) return cached;
  let chosen;
  const subscriptions = new Map();
  const current = () => {
    const rows = listed(wallet);
    const selected = rows.find(account => account.address === chosen);
    if (selected) return selected;
    if (rows.length === 1) { chosen = rows[0].address; return rows[0]; }
    return null;
  };
  const sendFeature = () => wallet.features?.[SolanaSignAndSendTransaction];
  const supports = (address, version, name) => {
    const feature = wallet.features?.[name];
    const account = current();
    return Boolean(account && account.address === address && account.features?.includes(name) &&
      feature?.supportedTransactionVersions?.includes(version) &&
      typeof feature[name === SolanaSignTransaction ? 'signTransaction' : 'signAndSendTransaction'] === 'function');
  };
  const a = {
    get publicKey() { return current()?.address ?? null; },
    get isConnected() { return Boolean(current()); },
    async disconnect() {
      const feature = wallet.features?.['standard:disconnect'];
      if (typeof feature?.disconnect === 'function') await feature.disconnect();
      chosen = undefined;
    },
    async connect() {
      const result = await wallet.features['standard:connect'].connect();
      const account = result?.accounts?.find(row => row.chains?.includes(chain) && row.features?.includes(SolanaSignMessage));
      if (!account?.address) throw Error('Select a Solana mainnet account that can sign messages.');
      chosen = account.address;
      return { publicKey: chosen };
    },
    async signMessage(message) {
      const account = current();
      if (!account?.features?.includes(SolanaSignMessage)) throw Error('This wallet cannot sign in on Solana mainnet.');
      const result = await wallet.features[SolanaSignMessage].signMessage({ account, message });
      const signature = signatureBytes(result);
      if (!signature) throw Error('The wallet did not return a sign-in signature.');
      return { signature: Uint8Array.from(signature) };
    },
    on(event, listener) {
      if (event !== 'accountChanged' && event !== 'disconnect') return;
      let last = a.publicKey;
      const unsubscribe = wallet.features['standard:events'].on('change', () => {
        const next = a.publicKey;
        if (next === last) return;
        const previous = last;
        last = next;
        if (event === 'accountChanged') listener(next);
        else if (!next && previous) listener();
      });
      subscriptions.set(listener, unsubscribe);
    },
    removeListener(_event, listener) { subscriptions.get(listener)?.(); subscriptions.delete(listener); },
    canSign(address, version = 'legacy') { return supports(address, version, SolanaSignTransaction); },
    canSend(address) { return a.canSign(address) || supports(address, 'legacy', SolanaSignAndSendTransaction); },
    canSendV0(address) { return supports(address, 0, SolanaSignAndSendTransaction); },
    sendV0(transaction) {
      const address = transaction.message?.staticAccountKeys?.[0]?.toBase58();
      const account = listed(wallet).find(row => row.address === address);
      if (transaction.version !== 0 || !account || !a.canSendV0(address)) throw Error('This wallet cannot send this Solana v0 transaction.');
      // Call the wallet before returning. An await here would leave the tap.
      const pending = sendFeature().signAndSendTransaction({ account, chain, transaction: Uint8Array.from(transaction.serialize()),
        options: { skipPreflight: false, preflightCommitment: 'confirmed' } });
      return Promise.resolve(pending).then(([result]) => ({ signature: result?.signature instanceof Uint8Array ? encode58(result.signature) : null }));
    },
    signAndSendTransaction(transaction) {
      const address = transaction.feePayer?.toBase58();
      const account = current();
      if (!supports(address, 'legacy', SolanaSignAndSendTransaction)) throw Error('The selected wallet cannot send this transaction.');
      const bytes = transaction.serialize({ requireAllSignatures: false, verifySignatures: false });
      const pending = sendFeature().signAndSendTransaction({ account, chain, transaction: Uint8Array.from(bytes),
        options: { skipPreflight: false, preflightCommitment: 'confirmed' } });
      return Promise.resolve(pending).then(([result]) => ({ signature: result?.signature instanceof Uint8Array ? encode58(result.signature) : null }));
    },
    async signTransaction(transaction) {
      const feature = wallet.features?.[SolanaSignTransaction];
      const account = current();
      const version = transaction.version ?? 'legacy';
      const address = (transaction.feePayer ?? transaction.message?.staticAccountKeys?.[0])?.toBase58();
      if (!a.canSign(address, version)) throw Error('This wallet cannot sign this transaction.');
      const bytes = version === 'legacy'
        ? transaction.serialize({ requireAllSignatures: false, verifySignatures: false })
        : transaction.serialize();
      const pending = feature.signTransaction({ account, chain, transaction: Uint8Array.from(bytes),
        options: { preflightCommitment: 'confirmed' } });
      const [result] = await pending;
      if (!(result?.signedTransaction instanceof Uint8Array)) throw Error('The wallet did not return a signed transaction.');
      return version === 'legacy' ? Transaction.from(result.signedTransaction) : VersionedTransaction.deserialize(result.signedTransaction);
    },
  };
  adapters.set(wallet, a);
  return a;
}

function usable(wallet) {
  if (!wallet?.name || !wallet.chains?.includes(chain)) return false;
  const features = wallet.features;
  return typeof features?.['standard:connect']?.connect === 'function' &&
    typeof features?.['standard:events']?.on === 'function' &&
    typeof features?.[SolanaSignMessage]?.signMessage === 'function';
}

function remember(registry, wallet) {
  if (!usable(wallet) || registry.has(wallet)) return;
  const base = 'standard:' + wallet.name;
  const used = new Set([...registry.values()].map(row => row.id));
  let id = base, n = 2;
  while (used.has(id)) id = base + ':' + n++;
  registry.set(wallet, { id, name: wallet.name, icon: typeof wallet.icon === 'string' ? wallet.icon : '', remote: remoteNames.has(wallet.name), provider: adapter(wallet) });
}

function attach(scope) {
  const registry = new Map();
  byWindow.set(scope, registry);
  const register = (...wallets) => {
    for (const wallet of wallets) remember(registry, wallet);
    return () => { for (const wallet of wallets) registry.delete(wallet); };
  };
  const api = Object.freeze({ register });
  scope.addEventListener('wallet-standard:register-wallet', event => {
    if (typeof event.detail === 'function') event.detail(api);
  });
  // A real browser document also uses the official registry. Test windows are
  // EventTargets and keep an isolated registry so cases cannot leak wallets.
  const documentNode = scope === globalThis.window ? globalThis.document : null;
  if (documentNode?.nodeType === 9) {
    try {
      const official = getWallets();
      register(...official.get());
      official.on('register', (...wallets) => register(...wallets));
      official.on('unregister', (...wallets) => { for (const wallet of wallets) registry.delete(wallet); });
    } catch { /* The event registry below still accepts wallets. */ }
  }
  scope.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: api }));
  return registry;
}

export function standardSolanaProviders(scope) {
  if (!scope?.addEventListener || !scope?.dispatchEvent) return [];
  const registry = byWindow.get(scope) ?? attach(scope);
  return [...registry.values()];
}

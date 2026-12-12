import handler from "vinext/server/fetch-handler";
import { runWithConnectorBinding } from "../lib/connector-context";
import { runWithMarketRequestContext } from '../lib/market-request-context';
import type { ConnectorBinding } from "../lib/connector-contract.mjs";
import { securityHeaders } from '../lib/proof/request-security.mjs';
import { stagingGate } from '../lib/proof/staging-gate.mjs';
import { alphaWorkspaceRequest, publicAlphaRequest } from '../lib/proof/public-alpha.mjs';
import { walletAdmin } from '../lib/proof/accounts';
import { healthHead } from '../lib/proof/health-check.mjs';
import { sessionDocumentCache } from '../lib/proof/session-document.mjs';
import { trailingSlashRedirect } from '../lib/proof/trailing-slash.mjs';

const worker = {
  async fetch(request: Request, env: Cloudflare.Env, ctx: ExecutionContext<{ CONNECTORS?: ConnectorBinding }>) {
    // Off unless the private staging deploy sets POT_STAGING_GATE=1. Sites production is unchanged.
    const gated = await stagingGate(request, env);
    if (gated) return gated;
    const slashed = trailingSlashRedirect(request);
    if (slashed) return slashed;
    const alpha = publicAlphaRequest(request, env);
    const workspace = await alphaWorkspaceRequest(request, env, alpha, walletAdmin);
    if (!workspace) {
      if (alpha instanceof Response) return alpha;
      request = alpha;
    }
    if (request.method === 'HEAD' && new URL(request.url).pathname === '/api/health') {
      const result = healthHead();
      return new Response(result.body, {
        status: result.status,
        headers: {
          'Cache-Control': env.POT_HEALTH_TOKEN ? 'private, no-store' : 'public, max-age=60',
          'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    let binding = ctx.props?.CONNECTORS;
    // Local preview emulates the same request-scoped capability. This branch and
    // the auxiliary service binding are absent from production builds.
    if (import.meta.env?.DEV && !binding && env.CONNECTORS) {
      const preview = env.CONNECTORS;
      const expiresAt = Date.now() + 60_000;
      binding = {
        async getContext() {
          if (Date.now() >= expiresAt) return { status: "request_context_expired" };
          return preview.getContext?.() ?? { status: "binding_unavailable" };
        },
        async invoke(connectorId, actionName, args) {
          if (Date.now() >= expiresAt) {
            return { status: "request_context_expired", message: "This request has expired. Please try again." };
          }
          return preview.invoke(connectorId, actionName, args);
        },
      };
    }
    const response=sessionDocumentCache(request, securityHeaders(await runWithMarketRequestContext(ctx, () =>
      runWithConnectorBinding(binding, () => handler.fetch(request, env, ctx)), env, request)));
    if (workspace) response.headers.set('Cache-Control', 'private, no-store');
    if(request.method==='GET' && new URL(request.url).pathname==='/daily-deep-scan' && [200,401,403].includes(response.status)
      && env.DB && request.headers.get('dnt')!=='1' && request.headers.get('sec-gpc')!=='1'
      && ![request.headers.get('purpose'),request.headers.get('sec-purpose')].some(v=>v?.includes('prefetch'))){
      // The standalone daily report runs without JavaScript. Keep only a daily request count.
      const now=Date.now(),key='native-analytics:daily:',iso=new Date(now).toISOString();
      ctx.waitUntil(env.DB.batch([
        env.DB.prepare('INSERT INTO system_state(key,value_json,updated_at) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET value_json=CAST(value_json AS INTEGER)+1,updated_at=excluded.updated_at').bind(key+iso.slice(0,10),iso),
        env.DB.prepare('DELETE FROM system_state WHERE key>=? AND key<?').bind(key,key+new Date(now-30*86400000).toISOString().slice(0,10)),
      ]).catch(()=>{}));
    }
    return response;
  },

  // Cron is not an HTTP request. The public-alpha allowlist and the staging gate
  // apply only inside fetch, so POT_DEMO=1 does not block this handler.
  async scheduled(_controller: ScheduledController, env: Cloudflare.Env, ctx: ExecutionContext) {
    ctx.waitUntil((async () => {
      const { runScheduledIndex } = await import('../lib/proof/scheduled-index.mjs');
      const result = await runScheduledIndex({
        env,
        resolveRpc: async () => (await import('../lib/proof/rpc-config')).configuredRpc(env),
      });
      if (result.status === 'failed') throw new Error('Launch index tick failed. See its D1 automation run.');
    })());
    const { runXReplyBot } = await import('../lib/proof/x-reply-bot.mjs');
    const { EvidenceStore } = await import('../lib/proof/store.mjs');
    ctx.waitUntil(runXReplyBot({
      env,
      store: env.DB ? new EvidenceStore(env.DB) : null,
    }).then(() => undefined, () => undefined));
  },
};

export default worker;

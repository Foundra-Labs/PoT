declare namespace Cloudflare {
  interface Env {
    DB?: D1Database;
    BUCKET?: R2Bucket;
    POT_COINGECKO_DEMO_KEY?: string;
    POT_COINGECKO_PRO_KEY?: string;
    POT_X_BEARER_TOKEN?: string;
    /** X OAuth client id. Empty hides Sign in with X. Never commit a value. */
    POT_X_CLIENT_ID?: string;
    /** X OAuth client secret. Empty hides Sign in with X. Never commit a value. */
    POT_X_CLIENT_SECRET?: string;
    /** Exactly "true" turns the X reply cron on. Any other value, including empty, leaves it off. */
    POT_X_BOT_ENABLED?: string;
    /** Whole-site cap for X replies per UTC day. The cron stays quiet when this is missing or not a positive integer. */
    POT_X_BOT_DAILY_CAP?: string;
    /** Brand-account refresh token seed. The worker stores the rotated value encrypted. Never commit a value. */
    POT_X_BOT_REFRESH_TOKEN?: string;
    /** Public X user id of @proofoftouch. Plain deploy var, not a secret. */
    POT_X_BOT_USER_ID?: string;
    POT_XAI_API_KEY?: string;
    POT_GROK_MODEL?: string;
    POT_RPC_URL?: string;
    POT_SETTINGS_KEY?: string;
    POT_GMGN_REFERRAL_CODE?: string;
    POT_GMGN_COMMERCIAL_PARTNER?: string;
    POT_JUPITER_API_KEY?: string;
    POT_INTRO_SCAN?: string;
    POT_DEV_WALLET?: string;
    /** Public Solana address for the sole alpha admin. Empty disables alpha admin access. */
    POT_ALPHA_ADMIN_WALLET?: string;
    POT_SEARCH_CONSOLE_SERVICE_ACCOUNT?: string;
    POT_PUMP_API_KEY?: string;
    POT_NETWORK_DISCOVERY?: string;
    POT_SCAN_PRICE_LAMPORTS?: string;
    /** Public address that receives scan-credit payments. Wins over the previous name. */
    POT_RECEIVING_WALLET?: string;
    /** Previous name for POT_RECEIVING_WALLET. Read only when the new binding is empty. */
    POT_TREASURY?: string;
    POT_MONTHLY_BUDGET_LAMPORTS?: string;
    POT_MODE?: string;
    POT_SOURCE_URL?: string;
    POT_SOURCE_COMMIT?: string;
    POT_STAGING_GATE?: string;
    /** Optional override of the staging https origin. Defaults to proof-of-touch-staging.foundra.workers.dev. */
    POT_STAGING_ORIGIN?: string;
    /** Exactly "1" gives each visitor a few free health checks per day, under a site-wide ceiling. */
    POT_PROMO_FREE_SCANS?: string;
    /** Free health checks per visitor per UTC day. Defaults to 3. */
    POT_PROMO_FREE_SCANS_PER_DAY?: string;
    /** Optional bearer for GET /api/health. Empty leaves the route open to the Access bypass. */
    POT_HEALTH_TOKEN?: string;
    /** Salt for per-IP rate-limit hashes. 16–128 printable ASCII characters. */
    POT_RATE_SALT?: string;
    /** Bearer for the public support queue. Empty fails closed. Do not commit a value. */
    POT_SUPPORT_READ_TOKEN?: string;
    /** Exactly "1" is the public demo. The public-alpha allowlist is on and the operator wallet is off. Pro and credits are still sold at /pricing. */
    POT_DEMO?: string;
    /** Exactly "true" shows Pay with X Money. Hidden unless a live key is also set. */
    POT_XMONEY_ENABLED?: string;
    /** Live X Money key. Empty hides the rail. Never commit a value. */
    POT_XMONEY_API_KEY?: string;
    POT_STAGING_BASIC_AUTH?: string;
    POT_STAGING_ACCESS_KEY?: string;
  }
}

/**
 * VeraOS environment validation.
 *
 * Verifies that the variables the platform depends on are present and prints
 * actionable warnings for optional variables that are not configured.
 *
 * Usage:
 *   npm run env:check          # warnings only, always exits 0 (CI-safe)
 *   npm run env:check -- --strict  # exit 1 when a required variable is missing
 *
 * Required: STELLAR_NETWORK, TELEGRAM_MODE, VITE_SUPABASE_URL
 * Optional: everything else the server/frontend may read (see OPTIONAL below).
 */

const REQUIRED = [
  'STELLAR_NETWORK',
  'TELEGRAM_MODE',
  'VITE_SUPABASE_URL',
] as const;

const OPTIONAL: Record<string, string> = {
  // Stellar network
  STELLAR_RPC_URL: 'Soroban RPC endpoint (defaults to the testnet URL)',
  STELLAR_HORIZON_URL: 'Horizon endpoint (defaults to the testnet URL)',
  STELLAR_NETWORK_PASSPHRASE: 'Network passphrase (defaults to the Test SDF Network passphrase)',
  STELLAR_RPC_NODES: 'Additional Soroban RPC nodes used by consensus verification',
  STELLAR_TIMEOUT_MS: 'Per-request timeout for Stellar RPC calls',
  // Supabase / web dashboard
  VITE_SUPABASE_ANON_KEY: 'Supabase anon key for the web dashboard',
  // Telegram integration
  TELEGRAM_BOT_TOKEN: 'Bot token from @BotFather (required to run the bot)',
  TELEGRAM_WEBHOOK_SECRET: 'Secret used to validate Telegram webhook deliveries',
  TELEGRAM_WEBHOOK_URL: 'Public webhook URL when running in webhook mode',
  VITE_TELEGRAM_BOT_URL: 'Bot link opened by the frontend CTAs',
  RUN_TELEGRAM_IN_SERVER: 'Set to 1 to run the bot inside the API server process',
  // AI assistant layer
  GEMINI_API_KEY: 'Google Gemini API key (enables AI features)',
  GEMINI_MODEL: 'Gemini model name (defaults to gemini-2.5-flash)',
  GOOGLE_API_KEY: 'Google API key (enables AI features)',
  OPENAI_API_KEY: 'OpenAI API key (enables AI features)',
  OPENAI_MODEL: 'OpenAI model name (defaults to gpt-4o-mini)',
  // Server / deployment
  PORT: 'API server port (defaults to 3001)',
  NODE_ENV: 'Runtime environment (development/production)',
  VERAOS_API_URL: 'Base URL of the API server',
  VERAOS_PUBLIC_URL: 'Public URL of this deployment',
  VERA_API_URL: 'Legacy alias for the API server URL',
  VERA_API_KEY: 'API key required by consumers',
  OWNER_EMAILS: 'Comma-separated owner email addresses',
  PUBLIC_APP_URL: 'Public URL of the web dashboard',
};

function main(): void {
  const strict = process.argv.includes('--strict');

  const missingRequired = REQUIRED.filter((name) => !process.env[name]);
  const missingOptional = Object.entries(OPTIONAL)
    .filter(([name]) => !process.env[name])
    .map(([name]) => name);

  if (missingRequired.length > 0) {
    console.error(
      `[env:check] Missing required environment variable(s): ${missingRequired.join(', ')}`
    );
    for (const name of missingRequired) {
      console.error(`  - ${name}: set it in your .env or deployment environment settings`);
    }
    if (strict) {
      process.exitCode = 1;
      return;
    }
  } else {
    console.log('[env:check] All required environment variables are set.');
  }

  if (missingOptional.length > 0) {
    console.warn(
      `[env:check] ${missingOptional.length} optional variable(s) not set — related features may be unavailable or fall back to defaults:`
    );
    for (const name of missingOptional) {
      console.warn(`  - ${name}: ${OPTIONAL[name]}`);
    }
  } else {
    console.log('[env:check] All optional environment variables are set.');
  }
}

main();

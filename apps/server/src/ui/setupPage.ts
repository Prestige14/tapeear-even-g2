import { ConfigFlags, PlaybookConfig } from '@tapeear/shared';

export function renderSetupPage(
  pairCode: string,
  paired: boolean,
  flags: ConfigFlags,
  playbook: PlaybookConfig
): string {
  const badge = (ok: boolean, label: string) =>
    `<span style="display:inline-block;padding:3px 9px;border-radius:999px;font-size:12px;font-weight:600;background:${
      ok ? '#064e3b' : '#27272a'
    };color:${ok ? '#34d399' : '#a1a1aa'};border:1px solid ${ok ? '#10b981' : '#3f3f46'};">${
      ok ? '● ACTIVE' : '○ OPTIONAL / FALLBACK'
    } ${label}</span>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>TapeEar Setup & Diagnostics</title>
  <style>
    body { margin:0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background:#09090b; color:#f4f4f5; padding:24px; }
    .wrap { max-width:760px; margin:0 auto; }
    .card { background:#18181b; border:1px solid #27272a; border-radius:12px; padding:20px; margin-bottom:16px; }
    h1 { margin:0 0 6px; font-size:24px; color:#4ade80; }
    h2 { margin:0 0 12px; font-size:16px; color:#e4e4e7; }
    label { display:block; font-size:12px; color:#a1a1aa; margin:10px 0 4px; }
    input { width:100%; box-sizing:border-box; padding:10px 12px; border-radius:8px; border:1px solid #3f3f46; background:#09090b; color:#f4f4f5; font-family:monospace; }
    button { background:#16a34a; color:#041208; font-weight:700; border:none; border-radius:8px; padding:10px 16px; cursor:pointer; margin-top:14px; }
    button.sec { background:#27272a; color:#e4e4e7; margin-left:8px; }
    .grid { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
    .code { font-family:monospace; font-size:28px; letter-spacing:4px; color:#4ade80; font-weight:700; }
    .muted { color:#a1a1aa; font-size:13px; }
    #status { margin-top:10px; font-size:13px; color:#4ade80; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <h1>TapeEar — Companion Setup &amp; API Diagnostics</h1>
      <p class="muted">100% Free Tier architecture (Zero Credit Card, Zero KYC). Running without optional keys uses live binance.vision &amp; Yahoo market feeds + built-in Paper Engine.</p>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;">
        ${badge(flags.hasGroqKey, 'Groq Whisper + Llama')}
        ${badge(flags.hasOpenRouterKey, 'OpenRouter Free')}
        ${badge(flags.hasBinanceTestnetKey, 'Binance Spot Testnet')}
        ${badge(flags.hasFinnhubKey, 'Finnhub Stocks')}
        ${badge(flags.hasTelegramToken, 'Telegram Bot')}
      </div>
    </div>

    <div class="card">
      <h2>1. Device Pairing (WebView-Safe, No Google OAuth)</h2>
      <div class="code">${pairCode}</div>
      <p class="muted">Status: <b>${paired ? 'PAIRED' : 'WAITING'}</b> — Send <code>/pair ${pairCode}</code> to your Telegram Bot or click Enter Demo Mode.</p>
      <button type="button" onclick="demoPair()">Enter Demo HUD Now</button>
    </div>

    <form class="card" onsubmit="saveKeys(event)">
      <h2>2. Optional Free API Keys (Stored Locally in SQLite, Never Exposed)</h2>
      <div class="grid">
        <div>
          <label>GROQ_API_KEY (Free Whisper STT + Llama)</label>
          <input id="groqApiKey" type="password" placeholder="gsk_... (leave blank to keep existing)" />
        </div>
        <div>
          <label>OPENROUTER_API_KEY (Free Fallback LLM)</label>
          <input id="openRouterApiKey" type="password" placeholder="sk-or-v1-... (optional)" />
        </div>
        <div>
          <label>BINANCE_TESTNET_API_KEY (testnet.binance.vision)</label>
          <input id="binanceTestnetKey" type="password" placeholder="Testnet HMAC Key" />
        </div>
        <div>
          <label>BINANCE_TESTNET_API_SECRET</label>
          <input id="binanceTestnetSecret" type="password" placeholder="Testnet Secret" />
        </div>
        <div>
          <label>FINNHUB_API_KEY (Stocks &amp; EPS)</label>
          <input id="finnhubApiKey" type="password" placeholder="Optional Finnhub token" />
        </div>
        <div>
          <label>TELEGRAM_BOT_TOKEN (@BotFather)</label>
          <input id="telegramBotToken" type="password" placeholder="123456:ABC-DEF..." />
        </div>
      </div>

      <h2 style="margin-top:20px;">3. Deterministic Risk Playbook</h2>
      <div class="grid">
        <div>
          <label>Max Order Cap (USD, hard limit $2500)</label>
          <input id="maxOrderUsd" type="number" min="10" max="2500" value="${playbook.maxOrderUsd}" />
        </div>
        <div>
          <label>Default Catalyst Order Size (USD)</label>
          <input id="defaultOrderUsd" type="number" min="10" max="2500" value="${playbook.defaultOrderUsd}" />
        </div>
      </div>

      <button type="submit">Save Configuration</button>
      <button type="button" class="sec" onclick="window.location.href='http://localhost:5173'">Open G2 Studio</button>
      <div id="status"></div>
    </form>
  </div>

  <script>
    async function demoPair() {
      const r = await fetch('/api/session/demo-pair', { method: 'POST' });
      document.getElementById('status').textContent = r.ok ? 'Demo HUD Paired!' : 'Failed';
    }
    async function saveKeys(e) {
      e.preventDefault();
      const body = {
        maxOrderUsd: Number(document.getElementById('maxOrderUsd').value),
        defaultOrderUsd: Number(document.getElementById('defaultOrderUsd').value),
      };
      for (const id of ['groqApiKey','openRouterApiKey','binanceTestnetKey','binanceTestnetSecret','finnhubApiKey','telegramBotToken']) {
        const val = document.getElementById(id).value.trim();
        if (val) body[id] = val;
      }
      const r = await fetch('/api/setup/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      document.getElementById('status').textContent = r.ok ? 'Saved & applied live!' : 'Error saving';
    }
  </script>
</body>
</html>`;
}

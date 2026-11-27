# TapeEar — Live Market Audio-to-Action Copilot for Even Realities G2

> **Heads Up: Even Realities Hackathon by TVM Ventures & Daos Hub**
> **Main Track:** `03 · Exchanges & Stocks` | **Special Prize Target:** `Best Telegram Integration`

**TapeEar** turns the **Even Realities G2** 4-microphone array and `576 × 288` monochrome green display into a **hands-free financial broadcast radar & 1-tap testnet execution copilot**.

When you are away from your desk listening to an **FOMC press conference, earnings call (`NVDA`, `AAPL`, `TSLA`, `COIN`, `MSTR`), financial broadcast, or Telegram breaking wire**, TapeEar captures short speech bursts, detects market-moving catalysts in real time, cross-checks live crypto (`data-api.binance.vision`) and US equities (`Finnhub` / `Yahoo Finance`) to classify **`EARLY` vs `MOVING` vs `PRICED_IN`**, and lets you execute or abort in **one tap** with a **3-second hardware safety countdown** and instant **Telegram receipts**.

---

## Why Only Smart Glasses (And Not Another Ticker HUD)?

1. **Audio-First Ambient Radar (`AudioInputSource.Glasses`):** Uses G2's 16 kHz S16LE PCM mic stream with RMS Voice Activity Detection (VAD). Audio is encoded to WAV in memory and never stored to disk.
2. **Stocks + Crypto Cross-Asset Context:** Combines US equity prices & EPS context (`NVDA`, `AAPL`, `TSLA`, `COIN`, `MSTR`) with live crypto WebSockets (`BTCUSDT`, `ETHUSDT`, `SOLUSDT`, `BNBUSDT`).
3. **True "Read & Write" with Silent R1 Ring Mode:**
   - **Read:** 1 concise catalyst card (`<= 4` lines, `<= 46` chars/line, zero clutter).
   - **Write:** **1-Tap Execute** from the catalyst card, **R1 Ring Silent Menu** (usable in meetings without speaking), or **Hold-to-Talk** voice commands (`"Buy 400 dollars BTC"`, `"Sell half BTC"`, `"Flatten all"`).
4. **Deterministic Safety Guard + Telegram Kill-Switch:**
   - LLMs only extract quotes/intent — **deterministic TypeScript rules** enforce testnet-only endpoints (`https://testnet.binance.vision`), max USD risk caps, cooldowns, and emergency kill-switch state.
   - Every confirmed order enters a **3.0-second hardware countdown (`TAP ANYWHERE TO ABORT`)** before execution.
5. **100% Free Tier Architecture (Zero Credit Card, Zero KYC):**
   - Runs **out-of-the-box** with zero keys configured (live `binance.vision` + Yahoo Finance feeds + built-in Paper Engine + deterministic financial catalyst engine).
   - Optional free-tier upgrades (no credit card): **Groq** (`whisper-large-v3-turbo` + `llama-3.3-70b-versatile`), **OpenRouter** (`openrouter/free`), **Binance Spot Testnet** (GitHub login, zero KYC), **Finnhub** (60 req/min free), and **Telegram Bot API**.

---

## Architecture

```text
Even G2 / Even Hub WebView (apps/g2-app)
  ├─ 16kHz PCM Mic Stream (RMS VAD + Push-to-Talk)
  ├─ 3-Container 576x288 Monochrome HUD (hud_header, hud_body, hud_footer)
  └─ Companion Mirror + Replay Studio (http://localhost:5173)
         │
         │ HTTP / SSE (whitelisted in app.json + CORS)
         ▼
TapeEar Backend Engine (apps/server — Hono + Node v24 node:sqlite)
  ├─ In-memory PCM -> WAV -> Groq Whisper STT
  ├─ Catalyst & Voice Intent Engine (Groq Llama / OpenRouter Free / Lexicon Fallback)
  ├─ Live Market Feed (data-stream.binance.vision WS + Yahoo/Finnhub Stocks + 60s Delta)
  ├─ Deterministic Risk Guard (Testnet Lock, Max Cap, Cooldown, Kill-Switch)
  ├─ Execution Engine (https://testnet.binance.vision + Live-Market Paper Fallback)
  └─ Telegram Bot (/pair, /playbook, /replay, Forwarded Breaking News, Receipts, Kill-Switch)
```

---

## Quick Start (60 Seconds, Zero Cost)

### Prerequisites
- **Node.js >= 22.13** (tested on **Node v24.11.1**)

### 1. Install & Build
```bash
npm install
npm run build
```

### 2. Run Backend + G2 Companion Studio
```bash
npm run dev
```
- **G2 Companion Studio & Lens Mirror:** `http://localhost:5173`
- **Setup, Pairing & Key Diagnostics:** `http://localhost:8787/setup`

### 3. Run in Official Even Hub Simulator
```bash
npm run sim
```
To pass a specific host microphone or virtual audio cable (e.g., for testing live YouTube/FOMC audio):
```bash
npx @evenrealities/evenhub-simulator --list-audio-input-devices
npm run sim -- --aid "<device-id>"
```

### 4. Optional Free API Keys
Copy `.env.example` to `.env` (or configure live at `http://localhost:8787/setup`):
- `GROQ_API_KEY` — free at [console.groq.com/keys](https://console.groq.com/keys) (no credit card)
- `OPENROUTER_API_KEY` — free at [openrouter.ai/keys](https://openrouter.ai/keys)
- `BINANCE_TESTNET_API_KEY` & `BINANCE_TESTNET_API_SECRET` — free at [testnet.binance.vision](https://testnet.binance.vision/) (GitHub login, zero KYC)
- `FINNHUB_API_KEY` — free at [finnhub.io/register](https://finnhub.io/register)
- `TELEGRAM_BOT_TOKEN` — free via `@BotFather` on Telegram

### 5. Build `.ehpk` Package & Run E2E Tests
```bash
npm run pack:ehpk   # Generates ./tapeear.ehpk
npm test            # Runs SDK layout validation + full server/risk/execution E2E suite
```

---

## Privacy, Money Safety & Hackathon Disclosure
- **Money Safety:** Hard-locked to **Binance Spot Testnet (`https://testnet.binance.vision`)** and **Live-Market Paper Mode**. Never handles real funds or mainnet keys.
- **Audio & Privacy:** No raw microphone audio is persisted to disk; chunks are processed strictly in memory and discarded immediately after transcription. Only test/public broadcast audio or user-initiated PTT commands are used.
- **Original Work Disclosure:** 100% of TapeEar's source code, UI, backend engine, and `.ehpk` bundle were created during the Heads Up hackathon window (Nov 27–29, 2026) using standard open-source libraries (`hono`, `ws`, `zod`, `vite`) and the official `@evenrealities/even_hub_sdk`.

---

## Feature Requests for Partner APIs (Optional Submission Feedback)
1. **Even Hub SDK:** Native on-glasses vibration/haptic pulse helper or visual flash primitive for `COUNTDOWN_GUARD` alerts since G2 has no speaker.
2. **Even Hub SDK:** Optional built-in lightweight VAD / silence-gated audio chunking mode in `audioControl()` to reduce BLE bandwidth during long ambient listening sessions.
3. **Even Hub WebView:** Persistent OAuth PKCE handoff flow via the companion Even App so services beyond Telegram can pair seamlessly.
4. **Telegram Bot API:** Official inline mini-button trigger directly from forwarded channel posts into connected wearable webhooks.
5. **Binance Spot Testnet:** Built-in simulated perpetual/margin position endpoints on `testnet.binance.vision` matching GitHub-auth ease of Spot Testnet.

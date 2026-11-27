# Panduan Final Submission — TapeEar (Track 03 + Best Telegram Integration)

Seluruh kode, build, `.ehpk` package, dan pengujian E2E sudah siap. Anda hanya perlu melakukan **4 langkah singkat** di bawah ini sebelum deadline **30 Nov 2026, 02:59 WIB**.

---

## Langkah 1 (Opsional, 2 Menit): Pasang API Key Gratis (Tanpa Kartu Kredit / KYC)
Aplikasi sudah jalan **100% tanpa key apa pun** menggunakan live feed `binance.vision` + Yahoo Finance + Paper Engine. Namun untuk video demo yang paling mengesankan juri (terutama untuk **Best Telegram Integration \$1,000**), sangat disarankan mengisi minimal **Telegram Bot Token** dan **Groq Key**:

1. **Telegram Bot (Gratis, 1 menit):**
   - Chat `@BotFather` di Telegram → kirim `/newbot` → salin tokennya.
2. **Groq API Key (Gratis tanpa CC, 1 menit):**
   - Daftar di `https://console.groq.com/keys` → buat API key (memberi `whisper-large-v3-turbo` + `llama-3.3-70b-versatile`).
3. **Binance Spot Testnet (Gratis tanpa KYC, 1 menit):**
   - Buka `https://testnet.binance.vision/` → klik **Log In with GitHub** → klik **Generate HMAC_SHA256 Key**.
4. Salin `.env.example` menjadi `.env` lalu isi key di atas (atau jalankan `npm run dev` dan isi langsung di `http://localhost:8787/setup`).

---

## Langkah 2: Jalankan Aplikasi & Simulator
Buka terminal di folder proyek ini:
```bash
npm run sim
```
Perintah ini otomatis menyalakan:
- Backend server: `http://localhost:8787`
- Companion Studio & Lens Mirror: `http://localhost:5173`
- **Even Hub Simulator** resmi (`@evenrealities/evenhub-simulator`)

> Jika Anda membuka Telegram Bot, kirim `/start` lalu `/pair <6-digit-code>` yang muncul di layar kacamata (atau tekan `Space` / tombol **Tap (Click)** di simulator untuk langsung masuk Demo HUD).

---

## Langkah 3: Naskah Rekam Video Demo (Target ~2 Menit 20 Detik, Maks 3 Menit)
Rekam layar (pakai OBS / Win+G / ShareX) dengan susunan: **Kiri = Simulator Even G2**, **Tengah = Companion Studio (`localhost:5173`)**, **Kanan = Telegram Desktop/Web**.

1. **0:00 – 0:20 (Hook & Masalah):**
   - *"Hi judges, this is TapeEar — a live market audio-to-action copilot for Even Realities G2, built for Exchanges & Stocks and Telegram."*
   - Jelaskan masalahnya: trader yang mendengar FOMC / Earnings Call / Telegram breaking news saat jauh dari layar sering telat mengecek apakah pasar masih **EARLY** atau sudah **PRICED IN**.
2. **0:20 – 0:55 (Live Broadcast Catalyst + Read & Write):**
   - Pastikan centang *"Speak broadcast audio out loud"* aktif. Klik **`Fed Rate Cut (-50bps)`** (atau **`NVIDIA Q3 Earnings Beat`**).
   - Tunjukkan layar G2 langsung menampilkan kutipan singkat, status **`[EARLY]`**, benchmark saham (`NVDA`), dan rekomendasi aksi.
   - Tekan **Tap (`Space`)** untuk memicu order → tunjukkan **3-Second Hardware Abort Countdown**, tunggu selesai → order **FILLED** nyata dan **struk otomatis masuk ke Telegram!**
3. **0:55 – 1:35 (Safety Guard & Abort + Silent R1 Ring Mode):**
   - Klik scenario **`NVIDIA Earnings Beat`**, tekan **Tap** untuk mulai countdown, lalu langsung tekan **Tap / 2×Tap (`Esc`)** untuk membuktikan **Hardware Abort** membatalkan order sebelum terkirim!
   - Tekan **Ring Scroll (`↑/↓`)** untuk memperlihatkan **Silent Ring Menu** (bisa dipakai di rapat tanpa bersuara) dan uji coba ketik/ucapkan perintah suara **`"Sell half BTC"`**.
4. **1:35 – 2:10 (Two-Way Telegram Integration):**
   - Di Telegram, **forward/kirim pesan berita** (mis. *"NVIDIA raises next quarter guidance above Wall Street estimates"*) → tunjukkan pesan itu otomatis menjadi kartu katalis di layar Even G2!
   - Klik tombol **`🛑 Kill Switch ON`** di Telegram → coba buat order di G2 → tunjukkan order langsung diblokir oleh **Deterministic Risk Guard**.
5. **2:10 – 2:25 (Closing):**
   - Tunjukkan `tapeear.ehpk` sudah terkemas dan arsitektur 100% gratis (Testnet-only, zero audio stored).

---

## Langkah 4: Push ke GitHub & Submit ke DoraHacks
1. Buat repo publik baru di GitHub (mis. `tapeear-even-g2`), lalu push dari terminal:
   ```bash
   git remote add origin https://github.com/<USERNAME_ANDA>/tapeear-even-g2.git
   git push -u origin main
   ```
2. Upload video demo ke YouTube (Unlisted/Public) atau Loom.
3. Submit di DoraHacks (`https://dorahacks.io/hackathon/even-realities`):
   - **Track Utama:** `Exchanges & Stocks`
   - **Track Tambahan (opsional, maks 2 track):** `Messaging & News` *(untuk memperkuat klaim Special Prize: Best Telegram Integration)*
   - **Judul:** `TapeEar — Live Market Audio-to-Action Copilot for Even G2`
   - **Tagline:** `Turn live FOMC, earnings calls & Telegram wires into 1-tap testnet trades.`
   - **Deskripsi Siap Pakai:**
     > TapeEar turns Even Realities G2's 4-mic array and 576×288 display into a hands-free financial broadcast radar and 1-tap execution copilot. Instead of building yet another passive crypto ticker HUD, TapeEar listens to live macro speeches, earnings calls (NVDA, AAPL, TSLA, COIN, MSTR), or forwarded Telegram breaking news, cross-checks real-time market feeds (binance.vision WebSockets + Yahoo/Finnhub equities) to classify EARLY vs PRICED_IN moves, and lets traders act in one tap—protected by a deterministic Risk Guard, a 3-second hardware tap-to-abort countdown, Silent R1 Ring presets, and two-way Telegram receipts & emergency kill-switch controls. Built 100% on free-tier APIs and strictly locked to Binance Spot Testnet / live-market paper execution.

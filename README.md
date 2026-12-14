# Oyun hub serveri (pulsuz yerləşdirmə)

Bu server dostlar, dostluq istəkləri, party (max 8) və oyun içi onlayn otaqları idarə edir.

## Kompüterdə yoxla
```
npm install
npm start        # http://localhost:8080
```
Hub-da 🌍 → ⚙ bölməsinə `ws://localhost:8080` yaz.

## Pulsuz yerləşdirmə (Render.com)
1. Bu qovluğu GitHub-a yüklə (yeni repo).
2. render.com → New → Web Service → repo seç.
3. Build Command: `npm install`  ·  Start Command: `npm start`  ·  Plan: Free.
4. Deploy bitəndə ünvan olacaq: `https://adin.onrender.com`.
5. Hub-da ünvanı `wss://adin.onrender.com` kimi yaz (https → wss).

Qeyd: Render-in pulsuz planı 15 dəq istifadəsizlikdən sonra yatır, ilk qoşulma ~30 san çəkə bilər.
Disk müvəqqətidir: server yenidən başlayanda `data.json` (hesablar/dostlar) silinə bilər.
Daimi saxlamaq üçün ödənişsiz verilənlər bazası (məs. Supabase/Upstash) əlavə etmək lazımdır.

## Protokol (qısa)
hello, game, fsearch, freq, fans, frm, pinv, pacc, pgame, prdy, pstart, pleave, pkick, rj/rl/rp/re (oyun otağı).

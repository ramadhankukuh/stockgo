# Data pipeline

Jadwal Vercel menggunakan UTC dan `1-5` berarti Senin-Jumat. Plan Vercel
**Hobby** hanya menjalankan cron maksimal 1x/hari dengan presisi per-jam
(run bisa mendarat kapan saja di jam tersebut, menit di cron expression tidak
berpengaruh) dan **tanpa retry otomatis**.

## Cron

| Endpoint | Cron (UTC) | WIB | Tujuan |
|---|---:|---:|---|
| `/api/market/update` | `0 10 * * 1-5` | 17:00 | fetch 1x IDX Trading Summary → Turso → `stockSummary`, `netForeign`, `swingScreener`, `indexSummary`, heartbeat `marketLastRun` |
| `/api/konglo/update` | `20 10 * * 1-5` | 17:20 | cache konglomerasi (Yahoo) |

`/api/market/update` adalah satu-satunya pemanggil IDX Trading Summary untuk
pipeline harian. Urutan langkah di dalamnya:

1. Fetch IDX Trading Summary untuk tanggal hari ini (WIB). Bila IDX belum
   menerbitkan data hari ini (`rows` kosong / tanggal beda), run berhenti
   dengan **503 `idx_not_published`** dan cache lama **tidak ditimpa**.
   Tidak ada fallback ke hari bursa lain.
2. Upsert candle ke Turso + trim rolling window 250 hari (kritis).
3. `stockSummary` dari rows di memori (kritis, tidak bergantung langkah 2).
4. `netForeign` dari Turso (kritis; dilewati bila langkah 2 gagal).
5. `swingScreener` dari Turso + nameMap dari rows hari itu (kritis; dilewati
   bila langkah 2 gagal).
6. `indexSummary` dari endpoint IDX index summary (non-fatal).
7. Tulis heartbeat `marketLastRun`.

Status HTTP: `200` semua langkah kritis sukses; `500` ada langkah kritis
gagal; `503` IDX belum menerbitkan data hari ini.

Semua penulisan cache di pipeline cron (`market/update`, `konglo/update`) memakai
`redis.setStrict`: **tanpa fallback memori** dan **tanpa cooldown**. Kegagalan
tulis Redis melempar error sehingga langkahnya tercatat gagal di
`marketLastRun` (`ok: false`, `reason: "step_failed"`, `steps.<nama>.status:
"failed"`). Bila Redis benar-benar mati, heartbeat juga tidak bisa ditulis —
error-nya tetap muncul di log (`[market] gagal menulis heartbeat`). Route baca
tetap fail-open (lihat `redis.md` R4).

`/api/konglo/update` tetap terpisah karena sumbernya Yahoo dan lambat.

## Trigger manual & kesehatan

```text
GET /api/market/update
Authorization: Bearer <CRON_SECRET>
```

`?force=1` hanya melewati guard hari bursa (weekend/libur); **tidak** melewati
pengecekan tanggal data IDX. Tanpa `CRON_SECRET` di production, endpoint cron
menolak semua request (fail-closed). Di development, `CRON_SECRET` kosong
membuat endpoint terbuka.

Baca key `marketLastRun` untuk kesehatan run: `ok`, `reason`
(`idx_not_published` / `step_failed`), `lastSuccessDate`, dan status per
langkah (`idx`, `ingest`, `stockSummary`, `netForeign`, `swing`,
`indexSummary`). Key ini tidak punya TTL dan hanya untuk operasional.

Route baca `stock-summary`, `index-summary`, dan `net-foreign` hanya membaca
cache (tidak memicu fetch IDX/Turso). `?force=1` tetap diterima tetapi
diabaikan. Cache kosong → `503` dengan pesan "Data belum tersedia. Menunggu
update harian."

## Aturan `?force=1` pada route baca

`/api/ihsg` dan `/api/news` menghormati `?force=1` (lewati cache → fetch
upstream) **hanya bila** `isCronAuthorized(req)` benar (header
`Authorization: Bearer <CRON_SECRET>` atau `x-cron-secret`). Dari publik,
parameter `force` diabaikan: cache hit → balas cache; cache miss → rate limit →
fetch upstream. Tujuan: mencegah `?force=1` dipakai untuk melewati cache dan
menghabiskan kuota upstream. FE tidak memakai `force` pada kedua route ini
(`/api/net-foreign` juga tidak lagi mengirim `?force=1` dari tombol refresh).

## Cache-Control (CDN)

Route baca data harian yang diisi cron dan tanpa data per-user mengirim header
`Cache-Control: public, s-maxage=300, stale-while-revalidate=600` pada response
`200` (helper `lib/http/cache-headers.ts`):

| Route | Cache kosong | Header 200 |
|---|---|---|
| `/api/stock-summary` | 503 | `public, s-maxage=300, stale-while-revalidate=600` |
| `/api/index-summary` | 503 | idem |
| `/api/net-foreign` | 503 | idem |
| `/api/konglo` | 200 placeholder (kontrak lama) | idem |

- `s-maxage` **tanpa** `max-age`: hanya CDN yang menyimpan; browser selalu
  memvalidasi ulang sehingga tidak ada data basi di sisi browser.
- Angka 300/600: cron jalan 17:00 WIB (`konglo` 17:20 WIB); data baru tampil di
  CDN paling lambat ±5 menit setelah cron sukses, dan `stale-while-revalidate`
  menutup celah antar-refresh.
- Response non-200 (503/500) dan placeholder "cache kosong" konglo dikirim
  `Cache-Control: no-store` supaya kondisi kosong tidak tersimpan di CDN.
- Sengaja TIDAK diberi header public: `/api/screener/swing` (wajib login) dan
  semua endpoint `/api/portfolio/*` (per-user, wajib login).

## Key & TTL Redis

| Key | TTL |
|---|---:|
| `ihsgData` | 30 detik |
| `newsItems` | 300 detik |
| `macroIndicators`, `macroInflation`, `macroHistory:<key>` | 900 detik |
| `chartIntraday:<CODE>`, `chartHourly:<CODE>` | 60 detik |
| `chartUnavailable:<CODE>` | 60 detik (penanda simbol yang gagal di Yahoo, cegah request berulang) |
| `stockSearch:<QUERY_UPPER>` | 300 detik (query 2–20 karakter, `[A-Za-z0-9 .&-]`) |
| `stockInfoUma:<n>`, `stockInfoSuspend:<n>:all` | 60 detik (`n` 1–100; suspend satu entri "all" per `n`, Suspend/Unsuspend difilter lokal setelah baca) |
| `swingScreener` | 10 hari |
| `indexSummary`, `stockSummary`, `netForeign`, `kongloData`, `marketLastRun` | tanpa TTL |
| `rl:<prefix>:<ip>:<window>` | rate-limit window (lihat tabel prefix di bawah) |

Prefix rate limit (`lib/rate-limit.ts`, fixed window 60 detik, fail-open bila
Redis gagal). Hitungan hanya terjadi saat cache miss; request yang dilayani cache
tidak memakai budget:

| Prefix | Limit | Route |
|---|---:|---|
| `rl:search` | 30/menit | `/api/stock-search` |
| `rl:chart` | 60/menit | `/api/chart`, `/api/chart/intraday`, `/api/chart/hourly` (satu budget bersama) |
| `rl:explore` | 30/menit | `/api/explore` |
| `rl:portfolio` | tulis portfolio | `/api/portfolio/*` |
| `rl:ihsg`, `rl:news`, `rl:macro`, … | per route | route baca lain yang memanggil upstream |

Urutan di route: validasi input → cek cache → rate limit (hanya saat cache miss)
→ fetch upstream. `/api/chart` dan `/api/explore` belum punya cache payload,
jadi rate limit dipasang tepat sebelum fetch.

Tabel Turso DB **auth** (`AUTH_TURSO_*`, terpisah dari DB candle): `user`,
`session`, `account`, `verification`, `rate_limit` (schema Better Auth),
`portfolio_broker` (maks 20 per user, unique `(user_id, name_key)`),
`portfolio_holding` (posisi per `(user_id, symbol, broker_id)`, kolom
`cost_fee`) dan `portfolio_transaction` (riwayat BUY/SELL + realized P/L).

Migrasi portfolio multi-broker (`drizzle/0000_safe_mandroid.sql`, diedit manual
jadi inkremental + backfill): 1) buat `portfolio_broker`, 2) buat 1 broker
**"Lainnya"** (fee 0, id `broker_lainnya_<user_id>`) untuk setiap user yang
punya baris `portfolio_holding`, 3) rebuild `portfolio_holding` (isi
`broker_id`, `cost_fee = 0`, ganti unique ke `(user_id, symbol, broker_id)`),
4) buat `portfolio_transaction`. Jalankan manual ke Turso auth DB
(review dulu — jangan `db:push` ke production); "Lainnya" memakai 1 dari 20
slot broker dan bisa direname/hapus lewat setting broker.

Tabel Turso DB **candle** `candles` menyimpan candle OHLCV per ticker dan tanggal trading
(`ticker`, `date`, `open`, `high`, `low`, `close`, `volume`, `value`,
`foreign_net`) dengan primary key `(ticker, date)`. Rolling window
diatur `historyDays: 250` di `screener-config.ts`.

Backfill:

```text
/api/screener/swing/backfill?start=YYYY-MM-DD&end=YYYY-MM-DD
Authorization: Bearer <CRON_SECRET>
```

Backfill memakai `fetchIdxTradingSummary` + `ingestIdxRows` per hari bursa;
hari tanpa data (libur) dilewati. Kirim authorization pada setiap trigger
manual. Tuning indikator dilakukan di `screener-config.ts`, bukan di service.
Threshold `minScore` pernah
disesuaikan dari 6 ke 4 lalu 3 karena jumlah kandidat dan kualitas setup
berubah mengikuti kondisi pasar. Perbarui
`src/lib/data/trade-holidays.json` setiap tahun (data saat ini berakhir
2026-12-31).

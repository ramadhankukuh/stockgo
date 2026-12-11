/**
 * Cache-Control untuk route baca data harian yang diisi cron (`/api/market/update`,
 * `/api/konglo/update`) dan tidak memuat data per-user.
 *
 * `s-maxage` TANPA `max-age`: hanya CDN yang menyimpan, browser tetap meminta
 * ke server setiap kali sehingga tidak ada data basi di sisi browser.
 * `stale-while-revalidate` menutup celah antara cron berjalan (17:00/17:20 WIB)
 * dan kedaluwarsa entri CDN: data lama masih dilayani sambil CDN memutar ulang.
 * Data baru muncul paling lambat ±5 menit setelah cron sukses.
 */
export const CDN_CACHE_CONTROL =
  "public, s-maxage=300, stale-while-revalidate=600";

/**
 * Response non-200 maupun placeholder "cache kosong" tidak boleh tersimpan di
 * CDN, supaya kondisi kosong tidak menutupi data cron yang datang belakangan.
 */
export const NO_STORE_CACHE_CONTROL = "no-store";

/** Set header Cache-Control CDN pada response sukses, lalu kembalikan responsnya. */
export function withCdnCache<T extends Response>(response: T): T {
  response.headers.set("Cache-Control", CDN_CACHE_CONTROL);
  return response;
}

/** Set header Cache-Control no-store pada response yang tidak boleh disimpan CDN. */
export function withNoStore<T extends Response>(response: T): T {
  response.headers.set("Cache-Control", NO_STORE_CACHE_CONTROL);
  return response;
}

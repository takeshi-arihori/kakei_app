/**
 * ログイン画面を新しいdocumentとして開く。Client遷移（`router.push`）に置き換えない。
 * CSRF Tokenや招待コード等のmemory上の値と画面のCacheを捨て、同じdocumentで1回だけのGoogle初期化をやり直せるようにする。
 */
export const openLoginDocument = (): void => {
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- 上の理由による意図的な全画面遷移
  window.location.assign('/login');
};

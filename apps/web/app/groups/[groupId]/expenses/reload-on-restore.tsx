'use client';
import { useEffect } from 'react';

/**
 * 「戻る」で復元された古い一覧や詳細を見て、登録や変更が反映されていないと誤解しないよう、bfcacheから戻ったときに読み直す。
 * @returns 表示はない。
 */
export function ReloadOnRestore() {
  useEffect(() => {
    const show = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener('pageshow', show);
    return () => window.removeEventListener('pageshow', show);
  }, []);
  return null;
}

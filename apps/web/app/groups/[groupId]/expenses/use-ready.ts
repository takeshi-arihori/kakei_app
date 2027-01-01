'use client';
import { useSyncExternalStore } from 'react';

const neverChanges = () => () => undefined;

/**
 * Hydrationの前の操作はReactへ届かない。入力は画面に見えたまま送信内容から抜け、ボタンは押しても何も起きない。
 * 届くようになるまで操作を無効にするために使う。
 * @returns ServerのHTMLとHydration中はfalse、Reactが操作を受け取れるようになった後はtrue。
 */
export const useReady = (): boolean =>
  useSyncExternalStore(
    neverChanges,
    () => true,
    () => false,
  );

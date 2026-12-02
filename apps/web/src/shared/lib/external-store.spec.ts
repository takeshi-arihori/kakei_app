import { describe, expect, it, vi } from 'vitest';
import { ExternalStore } from './external-store';

type ViewState = Readonly<{ phase: 'idle' | 'busy' | 'done' }>;
const initial: ViewState = { phase: 'idle' };

describe('Controllerが使う購読用のStore', () => {
  it('作成直後は初期状態をSnapshotとServer Snapshotの両方で返す', () => {
    const store = new ExternalStore(initial);

    expect(store.getSnapshot()).toBe(initial);
    expect(store.getServerSnapshot()).toBe(initial);
  });

  it('状態を置き換えると、通知を受けた購読者全員が新しいSnapshotを読める', () => {
    const store = new ExternalStore(initial);
    const busy: ViewState = { phase: 'busy' };
    const seen: ViewState[] = [];
    store.subscribe(() => seen.push(store.getSnapshot()));
    store.subscribe(() => seen.push(store.getSnapshot()));

    store.set(busy);

    expect(seen).toEqual([busy, busy]);
    expect(seen.every((snapshot) => snapshot === busy)).toBe(true);
  });

  it('購読を解除した購読者へは通知せず、残りの購読者へは通知する', () => {
    const store = new ExternalStore(initial);
    const removed = vi.fn();
    const kept = vi.fn();
    const unsubscribe = store.subscribe(removed);
    store.subscribe(kept);

    unsubscribe();
    store.set({ phase: 'busy' });

    expect(removed).not.toHaveBeenCalled();
    expect(kept).toHaveBeenCalledTimes(1);
  });

  it('状態を置き換えた後もServer Snapshotは初期状態のまま変わらない', () => {
    const store = new ExternalStore(initial);

    store.set({ phase: 'done' });

    expect(store.getServerSnapshot()).toBe(initial);
  });

  it('Snapshotは次に置き換えるまで同じ参照を返す', () => {
    const store = new ExternalStore(initial);
    const busy: ViewState = { phase: 'busy' };

    store.set(busy);

    expect(store.getSnapshot()).toBe(store.getSnapshot());
    expect(store.getSnapshot()).toBe(busy);
  });

  it('分割代入で取り出した関数でも同じStoreを購読して読める（useSyncExternalStoreへ渡す形）', () => {
    const store = new ExternalStore(initial);
    const { subscribe, getSnapshot, getServerSnapshot } = store;
    const listener = vi.fn();
    const unsubscribe = subscribe(listener);
    const done: ViewState = { phase: 'done' };

    store.set(done);
    unsubscribe();
    store.set({ phase: 'busy' });

    expect(listener).toHaveBeenCalledTimes(1);
    expect(getSnapshot()).toEqual({ phase: 'busy' });
    expect(getServerSnapshot()).toBe(initial);
  });
});

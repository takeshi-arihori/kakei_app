import { describe, expect, it, vi } from 'vitest';

import { GroupId } from '../domain/group.js';
import { createGroupOverviewIntegrityAlert } from './group-overview-integrity-alert.js';

const GROUP_ID = GroupId.from('00000000-0000-4000-8000-000000000001');

describe('createGroupOverviewIntegrityAlert', () => {
  it('Group概要の種類とGroupIdの文字列だけを通知する', async () => {
    const sink = vi.fn();

    await createGroupOverviewIntegrityAlert(sink).reportDeniedIndexHit({
      groupId: GROUP_ID,
    });

    expect(sink).toHaveBeenCalledTimes(1);
    const signal: unknown = sink.mock.calls[0]?.[0];
    expect(signal).toEqual({
      kind: 'GroupOverviewDeniedIndexHit',
      groupId: GROUP_ID.value,
    });
    expect(Object.isFrozen(signal)).toBe(true);
  });

  it('非同期の通知先の完了を待つ', async () => {
    const order: string[] = [];
    const sink = vi.fn(async () => {
      await Promise.resolve();
      order.push('sink');
    });

    await createGroupOverviewIntegrityAlert(sink).reportDeniedIndexHit({
      groupId: GROUP_ID,
    });
    order.push('after');

    expect(order).toEqual(['sink', 'after']);
  });

  it('通知先の失敗を握り潰さない', async () => {
    const sink = vi.fn(() => Promise.reject(new Error('sink down')));

    await expect(
      createGroupOverviewIntegrityAlert(sink).reportDeniedIndexHit({
        groupId: GROUP_ID,
      }),
    ).rejects.toThrow('sink down');
  });
});

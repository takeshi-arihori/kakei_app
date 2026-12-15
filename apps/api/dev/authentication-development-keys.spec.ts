import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createAuthenticationDevelopmentKeys } from './authentication-development-keys.js';

const scope = {
  recordKind: 'login-attempt' as const,
  keyScopeId: '00000000-0000-4000-8000-000000000218',
};
describe('使い捨て開発鍵のprocess境界', () => {
  it('同一Scopeの並行割当でもNonceを戻さず、別Scopeは別DEKを発行する', async () => {
    const provider = createAuthenticationDevelopmentKeys();
    const values = await Promise.all(
      Array.from({ length: 20 }, () =>
        provider.dataKeys.allocateForSeal(scope),
      ),
    );
    expect(values.every((v) => v.status === 'allocated')).toBe(true);
    const allocations = values.filter((v) => v.status === 'allocated');
    expect(
      new Set(allocations.map((v) => Buffer.from(v.nonce).toString('hex')))
        .size,
    ).toBe(20);
    expect(allocations.map((v) => v.sealCount)).toEqual(
      Array.from({ length: 20 }, (_, n) => BigInt(n + 1)),
    );
    const other = await provider.dataKeys.allocateForSeal({
      ...scope,
      recordKind: 'session',
    });
    expect(other.status).toBe('allocated');
    if (other.status !== 'allocated') throw new Error('独立鍵の割当が必要');
    expect(Buffer.from(other.key).equals(Buffer.from(allocations[0].key))).toBe(
      false,
    );
  });
  it('Provider再生成は旧世代を読まず、用途別HMACを混用しない', async () => {
    const a = createAuthenticationDevelopmentKeys(),
      b = createAuthenticationDevelopmentKeys();
    expect(a.epoch).not.toBe(b.epoch);
    const allocation = await a.dataKeys.allocateForSeal(scope);
    if (allocation.status !== 'allocated') throw new Error('割当が必要');
    expect(
      await b.dataKeys.readKey({ scope, keyVersion: allocation.keyVersion }),
    ).toEqual({ status: 'unavailable' });
    const ports = [
      a.macKeys.identity,
      a.macKeys.attemptCookie,
      a.macKeys.sessionCookie,
      a.macKeys.auditActor,
      a.macKeys.auditAttempt,
      a.macKeys.auditSession,
      a.macKeys.deletedActor,
      a.macKeys.actorState,
    ];
    const material = [];
    for (const port of ports) {
      const cookie =
        port === a.macKeys.attemptCookie || port === a.macKeys.sessionCookie;
      const value = await port.readKey({
        keyVersion: a.keyVersion,
        epoch: cookie ? a.epoch : null,
      });
      if (value.status !== 'available') throw new Error('用途鍵が必要');
      material.push(Buffer.from(value.key.material).toString('hex'));
    }
    material.push(
      Buffer.from(a.rateKey).toString('hex'),
      Buffer.from(allocation.key).toString('hex'),
    );
    expect(new Set(material).size).toBe(10);
    expect(
      await a.macKeys.attemptCookie.readKey({
        keyVersion: a.keyVersion,
        epoch: b.epoch,
      }),
    ).toEqual({ status: 'unavailable' });
  });
  it('終了後は新規割当・読取・HMACを再開せず、返却配列の変更は元鍵を変えない', async () => {
    const a = createAuthenticationDevelopmentKeys();
    const allocated = await a.dataKeys.allocateForSeal(scope);
    if (allocated.status !== 'allocated') throw new Error('割当が必要');
    const original = Buffer.from(allocated.key);
    allocated.key.fill(0);
    const read = await a.dataKeys.readKey({
      scope,
      keyVersion: allocated.keyVersion,
    });
    expect(read.status).toBe('available');
    if (read.status === 'available')
      expect(Buffer.from(read.key).equals(original)).toBe(true);
    a.dispose();
    expect(
      await a.dataKeys.readKey({ scope, keyVersion: allocated.keyVersion }),
    ).toEqual({ status: 'unavailable' });
    expect(
      await a.macKeys.identity.readKey({
        keyVersion: a.keyVersion,
        epoch: null,
      }),
    ).toEqual({ status: 'unavailable' });
    expect((await a.dataKeys.allocateForSeal(scope)).status).not.toBe(
      'allocated',
    );
  });
});

describe('使い捨て開発鍵の招待コード用途（#338）', () => {
  // 大文字化で値が変わるよう英字を含める。
  const codeId = '00000000-0000-4000-8000-00000000a338';
  const otherCodeId = '00000000-0000-4000-8000-000000000339';
  const actorId = '10000000-0000-4000-8000-000000000010';
  const allocation = (
    provider: ReturnType<typeof createAuthenticationDevelopmentKeys>,
    overrides: Partial<{
      codeId: string;
      recipientActorId: string;
      keyVersion: string;
      expiresAt: number;
    }> = {},
  ) => ({
    codeId,
    recipientActorId: actorId,
    keyVersion: provider.keyVersion,
    expiresAt: 1_800_000_000_000,
    ...overrides,
  });
  const query = (keyVersion: string, scopeId: string) => ({
    keyVersion,
    epoch: null,
    scopeId,
  });
  const material = (value: { status: string }) => {
    if (value.status !== 'available') throw new Error('用途鍵が必要');
    return Buffer.from(
      (value as unknown as { key: { material: Uint8Array } }).key.material,
    ).toString('hex');
  };

  it('検索・Auditは固定Scopeと現行世代だけ、状態MACは確保済みのcodeIdだけに返し、既存用途とMaterialを共有しない', async () => {
    const a = createAuthenticationDevelopmentKeys();
    const lookup = await a.recipientCodeKeys.lookup.readKey(
      query(a.keyVersion, 'authentication'),
    );
    const audit = await a.recipientCodeKeys.audit.readKey(
      query(a.keyVersion, 'authentication'),
    );
    expect(lookup).toMatchObject({
      status: 'available',
      ...query(a.keyVersion, 'authentication'),
    });
    expect(
      await a.recipientCodeKeys.state.readKey(query(a.keyVersion, codeId)),
    ).toEqual({ status: 'unavailable' });
    expect(await a.recipientCodeStateKeys.allocate(allocation(a))).toEqual({
      status: 'allocated',
      created: true,
      ...allocation(a),
    });
    const state = await a.recipientCodeKeys.state.readKey(
      query(a.keyVersion, codeId),
    );
    expect(state).toMatchObject({
      status: 'available',
      ...query(a.keyVersion, codeId),
    });
    await a.recipientCodeStateKeys.allocate(
      allocation(a, { codeId: otherCodeId }),
    );
    const otherState = await a.recipientCodeKeys.state.readKey(
      query(a.keyVersion, otherCodeId),
    );
    const existing = await a.macKeys.identity.readKey({
      keyVersion: a.keyVersion,
      epoch: null,
    });
    if (existing.status !== 'available') throw new Error('用途鍵が必要');
    const all = [
      material(lookup),
      material(audit),
      material(state),
      material(otherState),
      Buffer.from(existing.key.material).toString('hex'),
      Buffer.from(a.rateKey).toString('hex'),
      Buffer.from(a.invitationRateKey).toString('hex'),
    ];
    expect(new Set(all).size).toBe(all.length);

    for (const port of [a.recipientCodeKeys.lookup, a.recipientCodeKeys.audit])
      for (const wrong of [
        query(a.keyVersion, codeId),
        query(
          createAuthenticationDevelopmentKeys().keyVersion,
          'authentication',
        ),
        { ...query(a.keyVersion, 'authentication'), epoch: a.epoch },
      ])
        expect(await port.readKey(wrong as ReturnType<typeof query>)).toEqual({
          status: 'unavailable',
        });
    expect(
      await a.recipientCodeKeys.state.readKey(
        query(createAuthenticationDevelopmentKeys().keyVersion, codeId),
      ),
    ).toEqual({ status: 'unavailable' });
  });

  it('同じDescriptorの再確保は鍵を作り直さずcreated=falseを返し、期限・本人・世代の不一致と非Canonicalな値は拒否する', async () => {
    const a = createAuthenticationDevelopmentKeys();
    await a.recipientCodeStateKeys.allocate(allocation(a));
    const before = material(
      await a.recipientCodeKeys.state.readKey(query(a.keyVersion, codeId)),
    );
    expect(await a.recipientCodeStateKeys.allocate(allocation(a))).toEqual({
      status: 'allocated',
      created: false,
      ...allocation(a),
    });
    for (const wrong of [
      allocation(a, { expiresAt: 1_800_000_000_001 }),
      allocation(a, {
        recipientActorId: '10000000-0000-4000-8000-000000000050',
      }),
      allocation(a, { keyVersion: randomUUID() }),
      allocation(a, { codeId: codeId.toUpperCase() }),
      allocation(a, { codeId: 'not-a-uuid' }),
      allocation(a, { codeId: otherCodeId, expiresAt: -1 }),
      allocation(a, { codeId: otherCodeId, expiresAt: 1.5 }),
    ])
      expect(await a.recipientCodeStateKeys.allocate(wrong)).toEqual({
        status: 'unavailable',
      });
    expect(
      material(
        await a.recipientCodeKeys.state.readKey(query(a.keyVersion, codeId)),
      ),
    ).toBe(before);
    expect(
      await a.recipientCodeKeys.state.readKey(query(a.keyVersion, otherCodeId)),
    ).toEqual({ status: 'unavailable' });
  });

  it('終了後は確保・読取を再開せず、招待Rate鍵の返却Copyを変えても元鍵は変わらない', async () => {
    const a = createAuthenticationDevelopmentKeys();
    await a.recipientCodeStateKeys.allocate(allocation(a));
    const key = a.invitationRateKey;
    const original = Buffer.from(key).toString('hex');
    key.fill(0);
    expect(Buffer.from(a.invitationRateKey).toString('hex')).toBe(original);
    const pending = a.recipientCodeKeys.lookup.readKey(
      query(a.keyVersion, 'authentication'),
    );
    a.dispose();
    expect(await pending).toEqual({ status: 'unavailable' });
    expect(
      await a.recipientCodeKeys.state.readKey(query(a.keyVersion, codeId)),
    ).toEqual({ status: 'unavailable' });
    expect(
      await a.recipientCodeKeys.audit.readKey(
        query(a.keyVersion, 'authentication'),
      ),
    ).toEqual({ status: 'unavailable' });
    expect(
      await a.recipientCodeStateKeys.allocate(
        allocation(a, { codeId: otherCodeId }),
      ),
    ).toEqual({ status: 'unavailable' });
    expect(Buffer.from(a.invitationRateKey).every((byte) => byte === 0)).toBe(
      true,
    );
  });
});

import { describe, expect, it } from 'vitest';
import type {
  IssuedRecipientCode,
  RecipientCodeStatus,
} from './graphql/recipient-code-response';
import {
  initialRecipientCodeState,
  transition,
  type RecipientCodeDisplay,
  type RecipientCodeEvent,
  type RecipientCodeViewState,
} from './recipient-code-state';

const issued: IssuedRecipientCode = {
  code: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  codeId: '0f8e2d4c-6b1a-4c3e-8d2f-1a2b3c4d5e6f',
  expiresAt: '2026-12-18T01:10:00.000Z',
};
const other = {
  codeId: '1a2b3c4d-5e6f-4a1b-9c2d-3e4f5a6b7c8d',
  expiresAt: '2026-12-18T01:20:00.000Z',
};
const shown: RecipientCodeDisplay = { kind: 'shown', ...issued };
const hidden: RecipientCodeDisplay = {
  kind: 'issued',
  codeId: issued.codeId,
  expiresAt: issued.expiresAt,
};
const status = (
  state: RecipientCodeStatus['state'],
  value: { codeId: string; expiresAt: string } = issued,
): RecipientCodeStatus => ({
  codeId: value.codeId,
  state,
  expiresAt: value.expiresAt,
});
const idle = (
  display: RecipientCodeDisplay,
  notice: RecipientCodeViewState['notice'] = 'none',
): RecipientCodeViewState => ({ display, phase: 'idle', notice });
const at = (
  phase: RecipientCodeViewState['phase'],
  display: RecipientCodeDisplay,
): RecipientCodeViewState => ({
  display,
  phase,
  notice: phase === 'idle' ? 'none' : phase,
});
const run = (state: RecipientCodeViewState, ...events: RecipientCodeEvent[]) =>
  events.reduce(transition, state);

describe('招待コード画面の初期状態', () => {
  it.each([
    [null, { kind: 'none' }],
    [status('ISSUED'), hidden],
    [status('CONSUMED'), { kind: 'consumed' }],
    [status('REPLACED'), { kind: 'inactive' }],
    [status('REVOKED'), { kind: 'inactive' }],
    [status('EXPIRED'), { kind: 'inactive' }],
  ] as const)('Serverの状態%jを、原値なしの表示にする', (value, display) => {
    expect(initialRecipientCodeState(value)).toEqual(idle(display));
  });
});

describe('発行', () => {
  it('発行に成功すると、この画面のmemoryにだけ原値を持って表示する', () => {
    expect(
      run(
        idle({ kind: 'none' }),
        { type: 'issue-requested' },
        { type: 'issue-succeeded', issued },
      ),
    ).toEqual(idle(shown, 'issued'));
  });

  it.each(['issuing', 'confirming', 'revoking', 'redirecting'] as const)(
    '%sの間は発行を受け付けない',
    (phase) => {
      const state = at(phase, hidden);
      expect(transition(state, { type: 'issue-requested' })).toBe(state);
    },
  );

  it('結果不明では表示を保ったまま確認へ進み、自動では再送しない段階にする', () => {
    expect(
      run(idle(shown), { type: 'issue-requested' }, { type: 'issue-unknown' }),
    ).toEqual(at('confirming', shown));
  });

  it.each([
    [
      'この画面の原値と同じcodeIdのISSUEDなら、表示中のコードを保つ',
      shown,
      status('ISSUED'),
      shown,
      'issue-kept',
    ],
    [
      '原値のない同じcodeIdのISSUEDなら、発行されなかったと伝える',
      hidden,
      status('ISSUED'),
      hidden,
      'issue-not-issued',
    ],
    [
      '違うcodeIdのISSUEDなら、原値を消して明示の再発行を案内する',
      shown,
      status('ISSUED', other),
      { kind: 'issued', ...other },
      'issue-hidden',
    ],
    [
      'コードなしなら、発行されなかったと伝える',
      { kind: 'none' },
      null,
      { kind: 'none' },
      'issue-not-issued',
    ],
    [
      'ISSUEDでなければ原値を消し、発行されなかったと伝える',
      shown,
      status('REPLACED'),
      { kind: 'inactive' },
      'issue-not-issued',
    ],
  ] as const)(
    '結果不明の後の状態確認で、%s',
    (_, before, checked, display, notice) => {
      expect(
        run(at('confirming', before), {
          type: 'issue-confirmed',
          status: checked,
        }),
      ).toEqual(idle(display, notice));
    },
  );

  it('結果不明の後に状態も確認できなければ、原値を消して再発行を案内する', () => {
    expect(run(at('confirming', shown), { type: 'issue-unconfirmed' })).toEqual(
      idle({ kind: 'unknown' }, 'issue-unconfirmed'),
    );
  });

  it.each(['session-unavailable', 'rejected', 'rate-limited'] as const)(
    '%sで実行されなかった発行は、表示中のコードを保つ',
    (reason) => {
      expect(run(at('issuing', shown), { type: 'failed', reason })).toEqual(
        idle(shown, reason),
      );
    },
  );
});

describe('取消', () => {
  it.each([
    ['表示中', shown],
    ['原値なしの発行済み', hidden],
  ] as const)('%sのコードの取消を押すと、送る前に原値を消す', (_, display) => {
    expect(run(idle(display), { type: 'revoke-requested' })).toEqual(
      at('revoking', hidden),
    );
  });

  it.each([
    ['コードなし', { kind: 'none' }],
    ['入力済み', { kind: 'consumed' }],
    ['使えない', { kind: 'inactive' }],
  ] as const)('%sでは取消を受け付けない', (_, display) => {
    const state = idle(display);
    expect(transition(state, { type: 'revoke-requested' })).toBe(state);
  });

  it.each([
    ['REVOKED', 'revoked'],
    ['ALREADY_INACTIVE', 'already-inactive'],
  ] as const)('取消結果%sで、使えないコードとして伝える', (value, notice) => {
    expect(
      run(at('revoking', hidden), { type: 'revoke-succeeded', status: value }),
    ).toEqual(idle({ kind: 'inactive' }, notice));
  });

  it('結果不明では、同じcodeIdで再試行できる表示を保つ', () => {
    expect(run(at('revoking', hidden), { type: 'revoke-unknown' })).toEqual(
      idle(hidden, 'revoke-unknown'),
    );
  });

  it('取消の通信中に期限に達していれば、結果不明でも再試行を案内せず期限切れとして伝える', () => {
    expect(
      run(
        at('revoking', hidden),
        { type: 'expired', codeId: issued.codeId },
        { type: 'revoke-unknown' },
      ),
    ).toEqual(idle({ kind: 'inactive' }, 'expired'));
  });

  it('上限超過でも、同じcodeIdで再試行できる表示を保つ', () => {
    expect(
      run(at('revoking', hidden), { type: 'failed', reason: 'rate-limited' }),
    ).toEqual(idle(hidden, 'rate-limited'));
  });
});

describe('古い表示の消去', () => {
  it('期限に達したら、原値を消して期限切れを伝える', () => {
    expect(
      run(idle(shown, 'copied'), { type: 'expired', codeId: issued.codeId }),
    ).toEqual(idle({ kind: 'inactive' }, 'expired'));
  });

  it('別のcodeIdの期限は、表示中のコードに影響しない', () => {
    const state = idle(shown);
    expect(transition(state, { type: 'expired', codeId: other.codeId })).toBe(
      state,
    );
  });

  it('状態確認で表示中と同じcodeIdのISSUEDなら、表示を変えない', () => {
    const state = idle(shown, 'copied');
    expect(
      transition(state, { type: 'refreshed', status: status('ISSUED') }),
    ).toBe(state);
  });

  it.each([
    [
      '違うcodeIdのISSUED',
      status('ISSUED', other),
      { kind: 'issued', ...other },
    ],
    ['入力済み', status('CONSUMED'), { kind: 'consumed' }],
    ['取消済み', status('REVOKED'), { kind: 'inactive' }],
    ['コードなし', null, { kind: 'none' }],
  ] as const)(
    '状態確認で%sと分かったら、原値を消して知らせる',
    (_, checked, display) => {
      expect(run(idle(shown), { type: 'refreshed', status: checked })).toEqual(
        idle(display, 'stale'),
      );
    },
  );

  it('原値を表示していないときの状態確認は、変わった表示を最新にして古い案内を消す', () => {
    expect(
      run(idle(hidden, 'revoke-unknown'), {
        type: 'refreshed',
        status: status('CONSUMED'),
      }),
    ).toEqual(idle({ kind: 'consumed' }));
  });

  it('原値を表示していないときに状態が変わらなければ、案内を保つ', () => {
    const state = idle(hidden, 'revoke-unknown');
    expect(
      transition(state, { type: 'refreshed', status: status('ISSUED') }),
    ).toBe(state);
  });

  it('画面を離れるときは原値だけを消し、発行済みとして残す', () => {
    expect(run(idle(shown, 'copied'), { type: 'concealed' })).toEqual(
      idle(hidden),
    );
  });
});

describe('コピーと未認証', () => {
  it.each([['copied'], ['copy-failed']] as const)(
    '表示中のコードの%sを伝える',
    (type) => {
      expect(transition(idle(shown), { type })).toEqual(idle(shown, type));
    },
  );

  it('表示していないコードのコピー結果は無視する', () => {
    const state = idle(hidden);
    expect(transition(state, { type: 'copied' })).toBe(state);
  });

  it('未認証ならログイン画面への移動中にして、原値を消す', () => {
    expect(
      run(at('issuing', shown), { type: 'authentication-required' }),
    ).toEqual(at('redirecting', hidden));
  });
});

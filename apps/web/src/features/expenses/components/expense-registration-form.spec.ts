import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  initialRegistrationState,
  transition,
  type ExpenseRegistrationEvent,
  type StopReason,
} from '../expense-registration-state';
import { ExpenseRegistrationForm } from './expense-registration-form';

const groupId = '11111111-1111-4111-8111-111111111111';
const today = '2026-12-28';
const listPath = `/groups/${groupId}/expenses`;
const me = { participantId: 'p1', joinOrder: 1, isMe: true, isOwner: true };
const other = {
  participantId: 'p2',
  joinOrder: 2,
  isMe: false,
  isOwner: false,
};
const third = { ...other, participantId: 'p3', joinOrder: 3 };
const amount = { type: 'changed', patch: { amount: '1200' } } as const;
const submit = { type: 'submitted', today } as const;
const unknown = { type: 'result-unknown' } as const;
const stopped = (reason: StopReason) => ({ type: 'stopped', reason }) as const;
const render = (
  events: ExpenseRegistrationEvent[] = [],
  participants = [me, other],
  ready = true,
) =>
  renderToStaticMarkup(
    createElement(ExpenseRegistrationForm, {
      groupId,
      ready,
      state: events.reduce(
        transition,
        initialRegistrationState(participants, today),
      ),
      onChange: () => undefined,
      onSubmit: () => undefined,
      onReload: () => undefined,
      onRestart: () => undefined,
    }),
  );
const alerts = (html: string) =>
  [...html.matchAll(/<p role="alert"[^>]*>(.*?)<\/p>/g)].map(
    ([, text]) => text,
  );
const button = (html: string) =>
  /<button type="submit"[^>]*>.*?<\/button>/.exec(html)?.[0];
const newTabs = (html: string) =>
  [...html.matchAll(/<a [^>]*target="_blank"[^>]*>/g)].map(
    ([tag]) => /href="([^"]*)"/.exec(tag)?.[1],
  );

describe('支出の登録Form', () => {
  it('初期値、発生日の上限、参加者の見分け方、割合の合計を示し、入力値をURLへ出す名前を持たない', () => {
    const html = render();
    expect(html).toMatch(/<input[^>]*type="date"[^>]*max="2026-12-28"/);
    expect(html).toContain('value="2026-12-28"');
    expect(html).toMatch(
      /<option value="p1" selected="">参加者1（あなた・オーナー）<\/option>/,
    );
    expect(
      html.match(/<option value="50" selected="">50%<\/option>/g),
    ).toHaveLength(2);
    expect(html).toContain('合計 100%');
    expect(html).not.toMatch(/ name="/);
    expect(html).toContain('noValidate');
    expect(alerts(html)).toEqual([]);
    expect(html).not.toContain('aria-invalid="true"');
    expect(button(html)).toContain('登録する');
  });

  it('3人以上の割合は未選択から始め、合計を0%と示す', () => {
    const html = render([], [me, other, third]);
    expect(html.match(/<option value="" selected="">/g)).toHaveLength(3);
    expect(html).toContain('合計 0%');
  });

  it('誤りを要約と項目の両方で示し、誤りのある欄だけを不正にする', () => {
    const html = render([
      {
        type: 'changed',
        patch: {
          amount: '1,200',
          occurredOn: '2026-12-29',
          description: 'x'.repeat(51),
          percentages: { p1: '50', p2: '' },
        },
      },
      submit,
    ]);
    expect(alerts(html)).toEqual([
      '入力内容に誤りがあります。各項目の説明を確かめてください。',
    ]);
    for (const text of [
      '1〜2,147,483,647の整数で入力してください。',
      '今日までの日付を入力してください。',
      '50文字以内で入力してください。',
      '全員の割合を選んでください。',
    ])
      expect(html).toContain(text);
    // 金額、発生日、内容と、選んでいない1人の割合。
    expect(html.match(/aria-invalid="true"/g)).toHaveLength(4);
  });

  it('割合の合計の誤りは全員の欄に示す', () => {
    const html = render([
      amount,
      { type: 'changed', patch: { percentages: { p1: '50', p2: '40' } } },
      submit,
    ]);
    expect(html).toContain('合計を100%にしてください。');
    expect(html).toContain('合計 90%');
    expect(html.match(/aria-invalid="true"/g)).toHaveLength(2);
  });

  it('準備が終わるまで入力とボタンを止める', () => {
    const html = render([], [me], false);
    expect(html).toContain('<fieldset class="expense-fields" disabled="">');
    expect(button(html)).toContain('disabled=""');
    expect(html).toContain('<p role="status">入力の準備をしています。</p>');
    expect(render()).toContain('<p role="status"></p>');
  });

  it('送信中は入力とボタンを止めて知らせる', () => {
    const html = render([amount, submit]);
    expect(html).toContain('<fieldset class="expense-fields" disabled="">');
    expect(button(html)).toContain('disabled=""');
    expect(html).toContain('<p role="status">登録しています。</p>');
  });

  it('結果不明では入力を固定し、登録済みの可能性、再試行、別のTabの一覧だけを出す', () => {
    const html = render([amount, submit, unknown]);
    expect(alerts(html)[0]).toContain('すでに登録されている可能性があります。');
    expect(html).toContain('<fieldset class="expense-fields" disabled="">');
    expect(button(html)).toContain('もう一度試す');
    expect(button(html)).not.toContain('disabled');
    expect(newTabs(html)).toEqual([listPath]);
    // Focusを移すボタンの近くに置き、狭い画面でも説明が見えるようにする。
    expect(html.indexOf('role="alert"')).toBeGreaterThan(
      html.indexOf('</fieldset>'),
    );
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).not.toContain('やめる');
  });

  it.each([
    ['signed-out', 'ログインの有効期限が切れています。', true],
    ['actor-changed', 'ログイン中の利用者が変わりました。', true],
    ['not-visible', 'このグループを確認できません。', false],
    ['rejected', '送信を受け付けられませんでした。', false],
    ['rate-limited', '操作の回数が上限に達しました。', false],
    ['session-unavailable', '現在、操作を受け付けられません。', false],
  ] as const)(
    '結果不明の後の%sでは、分からないままと伝えて再試行を残す',
    (reason, text, needsLogin) => {
      const html = render([amount, submit, unknown, submit, stopped(reason)]);
      expect(alerts(html)[0]).toContain('登録できたか確認できていません。');
      expect(alerts(html)[0]).toContain(text);
      expect(button(html)).toContain('もう一度試す');
      expect(newTabs(html)).toEqual(
        needsLogin ? ['/login', listPath] : [listPath],
      );
    },
  );

  it.each(['rejected', 'rate-limited', 'session-unavailable'] as const)(
    '結果が分かっている%sでは、まだ登録していないと伝えて編集へ戻す',
    (reason) => {
      const html = render([amount, submit, stopped(reason)]);
      expect(alerts(html)[0]).toContain('まだ登録していません。');
      expect(html).toContain('<fieldset class="expense-fields">');
      expect(button(html)).toContain('登録する');
      expect(html).toContain('value="1200"');
    },
  );

  it.each([
    ['not-found', '登録できませんでした。'],
    ['operation-mismatch', '支出の一覧で、登録されていないことを確かめてから'],
    ['invalid-input', '入力内容を受け付けられませんでした。'],
    ['conflict', '参加者が変わったため、登録しませんでした。'],
  ] as const)('%sの案内を出し、入力を残す', (problem, text) => {
    const html = render([amount, submit, { type: 'refused', problem }]);
    expect(alerts(html)[0]).toContain(text);
    expect(html).toContain('value="1200"');
    expect(newTabs(html)).toEqual(
      problem === 'operation-mismatch' ? [listPath] : [],
    );
  });

  it('参加者の取り直しの間は送れず、失敗したら確認のやり直しを出す', () => {
    const conflict = [
      amount,
      submit,
      { type: 'refused', problem: 'conflict' },
      { type: 'refreshing' },
    ] as const;
    const running = render([...conflict]);
    expect(running).toContain('最新の参加者を確認しています。');
    expect(button(running)).toContain('disabled=""');
    // 待つ間の入力は取り直しで消えるうえ、Focusが欄から外れる。
    expect(running).toContain('<fieldset class="expense-fields" disabled="">');
    const failed = render([...conflict, { type: 'refresh-failed' }]);
    expect(alerts(failed)[1]).toContain('最新の参加者を確認できませんでした。');
    expect(failed).toContain('もう一度確認する');
    expect(failed).toContain('<fieldset class="expense-fields">');
    expect(button(failed)).toContain('disabled=""');
    const done = render([
      ...conflict,
      { type: 'refreshed', participants: [me, other, third] },
    ]);
    expect(done).toContain('参加者3');
    expect(button(done)).not.toContain('disabled');
  });

  it('完了ではFormを消し、一覧へのLinkと続けて登録する操作を出す', () => {
    const html = render([amount, submit, { type: 'registered' }]);
    expect(html).toContain('支出を登録しました');
    expect(html).toContain(`href="${listPath}"`);
    expect(html).toContain('続けて登録する');
    expect(html).not.toContain('<form');
  });
});

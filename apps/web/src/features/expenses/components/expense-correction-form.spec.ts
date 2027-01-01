import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  initialCorrectionState,
  transition,
  type ExpenseCorrectionEvent,
} from '../expense-correction-state';
import type { GroupExpensePageData } from '../graphql/group-expenses-response';
import { ExpenseCorrectionForm } from './expense-correction-form';

const today = '2027-01-01';
const detailPath = '/groups/g/expenses/e?after=a';
const listPath = '/groups/g/expenses?after=a';
const me = { participantId: 'p1', joinOrder: 1 };
const other = { participantId: 'p2', joinOrder: 2 };
const left = { participantId: 'p3', joinOrder: 3 };
const dataOf = (
  change: Partial<GroupExpensePageData['detail']['expense']> = {},
): GroupExpensePageData => ({
  detail: {
    expense: {
      expenseId: 'e',
      registeredAt: '2026-12-02T01:02:03.004Z',
      status: 'REGISTERED',
      isCorrected: false,
      occurredOn: '2026-12-01',
      amount: 1000,
      description: '合成の買い物',
      payer: me,
      allocations: [
        { participant: me, percentage: 50, burden: 500 },
        { participant: other, percentage: 20, burden: 200 },
        { participant: left, percentage: 30, burden: 300 },
      ],
      ...change,
    },
    version: 1,
    viewerCanCorrect: true,
    viewerCanCancel: true,
    revisions: [],
  },
  group: {
    lifecycle: 'ACTIVE',
    activeParticipants: [
      { ...me, isMe: true, isOwner: false },
      { ...other, isMe: false, isOwner: true },
      // 後から参加した人。この支出の対象ではない。
      { participantId: 'p4', joinOrder: 4, isMe: false, isOwner: false },
    ],
  },
});
const amount = { type: 'changed', patch: { amount: '1200' } } as const;
const submit = { type: 'submitted', today } as const;
const unknown = { type: 'result-unknown' } as const;
const render = (events: ExpenseCorrectionEvent[] = [], ready = true) =>
  renderToStaticMarkup(
    createElement(ExpenseCorrectionForm, {
      detailPath,
      listPath,
      ready,
      state: events.reduce(transition, initialCorrectionState(dataOf(), today)),
      onChange: () => undefined,
      onSubmit: () => undefined,
      onAbandon: () => undefined,
      onReload: () => undefined,
    }),
  );
const alerts = (html: string) =>
  [...html.matchAll(/<p role="alert"[^>]*>(.*?)<\/p>/g)].map(
    ([, text]) => text,
  );
const buttons = (html: string) =>
  [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(([, text]) => text);
const submitButton = (html: string) =>
  /<button type="submit"[^>]*>.*?<\/button>/.exec(html)?.[0];
const risk = (html: string) =>
  /<div id="expense-risk"[^>]*>(.*?)<\/div>/.exec(html)?.[1];
const previous = (html: string) =>
  /<section class="[^"]*expense-previous[^"]*"[^>]*>.*?<\/section>/.exec(
    html,
  )?.[0];

describe('支出の訂正Form', () => {
  it('いまの値から始め、登録時の参加者だけを選ばせ、退出した人を見分けられる', () => {
    const html = render();
    expect(html).toContain('value="1000"');
    expect(html).toMatch(/<input[^>]*type="date"[^>]*max="2027-01-01"/);
    expect(html).toContain('value="合成の買い物"');
    expect(html).toContain(
      '<option value="p1" selected="">参加者1（あなた）</option>',
    );
    expect(html).toContain('<option value="p3">参加者3（退出済み）</option>');
    expect(html).not.toContain('参加者4');
    expect(html).toContain('合計 100%');
    expect(html).toContain('登録したときの参加者');
    expect(html).toContain('以前の支出は、前の番号のまま「退出済み」');
    expect(html).toContain('理由（任意）');
    expect(html).not.toMatch(/ name="/);
    expect(alerts(html)).toEqual([]);
    expect(buttons(html)).toEqual(['訂正する']);
    expect(risk(html)).toBe('');
    expect(previous(html)).toBeUndefined();
  });

  it('負担額が変わりうる変更をしたら、ボタンの直前で、退出した人といまの負担額を知らせる', () => {
    const html = render([amount]);
    expect(risk(html)).toContain('退出した人の負担額が変わることがあります。');
    expect(risk(html)).toContain('参加者3（退出済み）');
    expect(risk(html)).toContain('300円');
    expect(risk(html)).not.toContain('参加者2');
    expect(html).toContain('<div id="expense-risk" aria-live="polite"');
    expect(submitButton(html)).toContain('aria-describedby="expense-risk"');
    expect(
      risk(render([{ type: 'changed', patch: { description: '' } }])),
    ).toBe('');
  });

  it('誤りを要約と項目の両方で示し、理由の誤りも同じ形で示す', () => {
    const html = render([
      { type: 'changed', patch: { amount: '1,2', reason: 'x'.repeat(51) } },
      submit,
    ]);
    expect(alerts(html)[0]).toContain('入力内容に誤りがあります。');
    expect(html).toContain('1〜2,147,483,647の整数で入力してください。');
    expect(html).toContain('50文字以内で入力してください。');
    expect(html.match(/aria-invalid="true"/g)).toHaveLength(2);
  });

  it('変更がなければ、訂正していないことと次にすることを伝える', () => {
    const html = render([submit]);
    expect(alerts(html)).toEqual([
      'どの項目も変わっていないので、訂正していません。直す項目を変えてから、もう一度「訂正する」を押してください。',
    ]);
  });

  it('準備が終わるまでと送信中は、入力とボタンを止めて知らせる', () => {
    for (const [html, text] of [
      [render([], false), '入力の準備をしています。'],
      [render([amount, submit]), '訂正しています。'],
    ]) {
      expect(html).toContain('<fieldset class="expense-fields" disabled="">');
      expect(html).toMatch(/<input[^>]*id="expense-reason"[^>]*disabled=""/);
      expect(submitButton(html)).toContain('disabled=""');
      expect(html).toContain(`<p role="status">${text}</p>`);
    }
  });

  it('結果不明では入力を固定し、訂正済みの可能性と、再試行・やめて最新を確認する操作を出す', () => {
    const html = render([amount, submit, unknown]);
    expect(alerts(html)[0]).toContain('すでに訂正されている可能性があります。');
    expect(html).toContain('<fieldset class="expense-fields" disabled="">');
    expect(buttons(html)).toEqual(['もう一度試す', 'やめて最新を確認する']);
    expect(html).not.toMatch(/<button[^>]*disabled/);
    // Focusを移すボタンの近くに置き、狭い画面でも説明が見えるようにする。
    expect(html.indexOf('role="alert"')).toBeGreaterThan(
      html.indexOf('</fieldset>'),
    );
  });

  it.each([
    ['rate-limited', '操作の回数が上限に達しました。'],
    ['session-unavailable', '現在、操作を受け付けられません。'],
    ['rejected', '送信を受け付けられませんでした。'],
  ] as const)(
    '%sで止まったら、結果が分かっているときだけ「まだ訂正していません」と伝える',
    (reason, text) => {
      const stopped = { type: 'stopped', reason } as const;
      const known = render([amount, submit, stopped]);
      expect(alerts(known)[0]).toContain('まだ訂正していません。');
      expect(alerts(known)[0]).toContain(text);
      expect(buttons(known)).toEqual(['訂正する']);
      const uncertain = render([amount, submit, unknown, submit, stopped]);
      expect(alerts(uncertain)[0]).toContain(
        '訂正できたか確認できていません。',
      );
      expect(buttons(uncertain)).toContain('やめて最新を確認する');
    },
  );

  it('APIが入力を拒んだら、入力を残して案内する', () => {
    const html = render([amount, submit, { type: 'invalid-input' }]);
    expect(alerts(html)[0]).toContain('入力内容を受け付けられませんでした。');
    expect(html).toContain('value="1200"');
  });

  const outdated = (
    reason: 'conflict' | 'not-found' | 'maybe-corrected',
    patch: Extract<ExpenseCorrectionEvent, { type: 'changed' }>['patch'],
  ): ExpenseCorrectionEvent[] => [
    { type: 'changed', patch },
    submit,
    ...(reason === 'maybe-corrected' ? [unknown] : []),
    { type: 'outdated', reason },
  ];

  it.each([
    ['conflict', '先に変更されていたため、訂正しませんでした。'],
    ['not-found', '訂正できませんでした。'],
    ['maybe-corrected', 'すでに訂正されている可能性があります。'],
  ] as const)(
    '%sでは、読み直している間は送れず、終わったら入れ替えたことを伝える',
    (reason, text) => {
      const running = render(outdated(reason, { amount: '1200' }));
      expect(alerts(running)[0]).toContain(text);
      expect(alerts(running)[0]).not.toContain('入れ替えました');
      expect(running).toContain('最新の内容を確認しています。');
      expect(submitButton(running)).toContain('disabled=""');
      expect(running).toContain('value="1200"');
      const done = render([
        ...outdated(reason, { amount: '1200' }),
        { type: 'refreshed', data: dataOf({ amount: 3000 }) },
      ]);
      expect(alerts(done)[0]).toContain(text);
      expect(alerts(done)[0]).toContain(
        '入力欄を、最新の内容に入れ替えました。',
      );
      expect(done).toContain('value="3000"');
      expect(submitButton(done)).not.toContain('disabled');
    },
  );

  it('最新を読み直せなければ、入力を残して確認のやり直しだけを出す', () => {
    const html = render([
      ...outdated('conflict', { amount: '1200' }),
      { type: 'refresh-failed' },
    ]);
    expect(alerts(html)[1]).toContain('最新の内容を確認できませんでした。');
    expect(buttons(html)).toEqual(['もう一度確認する', '訂正する']);
    expect(submitButton(html)).toContain('disabled=""');
    expect(html).toContain('<fieldset class="expense-fields" disabled="">');
    expect(html).toContain('value="1200"');
  });

  it('入力していた内容のうち、最新と違う項目だけを控えとして示し、直している間も残す', () => {
    const events = [
      ...outdated('conflict', {
        amount: '1200',
        description: '',
        payerParticipantId: 'p3',
        percentages: { p1: '40', p2: '20', p3: '40' },
      }),
      {
        type: 'refreshed',
        data: dataOf({ amount: 1200, occurredOn: '2026-12-05' }),
      },
      { type: 'changed', patch: { amount: '1300' } },
    ] as ExpenseCorrectionEvent[];
    const html = previous(render(events)) ?? '';
    expect(html).toContain('入力していた内容');
    expect(html).not.toContain('<dt>金額</dt>');
    expect(html).toContain('<dt>発生日</dt>');
    expect(html).toContain('2026/12/01');
    expect(html).toContain('内容なし');
    expect(html).toContain('<dd>参加者3（退出済み）</dd>');
    expect(html).toContain('参加者1（あなた） 40%');
    expect(html).toContain('参加者3（退出済み） 40%');
    expect(html).not.toContain('<input');
  });

  it('入力していた内容が最新と同じなら、そう伝える', () => {
    const html = render([
      ...outdated('maybe-corrected', { amount: '1200' }),
      { type: 'refreshed', data: dataOf({ amount: 1200 }) },
    ]);
    expect(previous(html)).toContain(
      '入力していた内容は、最新の内容と同じです。',
    );
    expect(html).toContain(`href="${detailPath}"`);
  });

  it('完了ではFormを消し、詳細と一覧へのLinkを出す', () => {
    const html = render([amount, submit, { type: 'corrected' }]);
    expect(html).toContain('支出を訂正しました');
    expect(html).toContain(`href="${detailPath}">支出の詳細を見る</a>`);
    expect(html).toContain(`href="${listPath}">支出の一覧へ戻る</a>`);
    expect(html).not.toContain('<form');
  });
});

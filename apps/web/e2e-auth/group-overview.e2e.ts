import type { Browser, Page, Route } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, login, prepare, test } from './support/browser-fixture';

const uuidV4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const axePath = createRequire(resolve(process.cwd(), 'package.json')).resolve(
  'axe-core/axe.min.js',
);
const reference = (invitationId: string) =>
  `${invitationId.slice(0, 4)}-${invitationId.slice(4, 8)}`.toUpperCase();

/** 画面がまだない操作（コード入力・受諾は#340・#341）を、画面と同じ同一Origin`/graphql`へ直接送って準備する。 */
const send = async <T>(
  page: Page,
  query: string,
  variables: unknown = {},
): Promise<T> => {
  const body = await page.evaluate(
    async ([text, values]) => {
      const session = (await (
        await fetch('/auth/session', {
          headers: { 'X-Kakei-Request': '1' },
          cache: 'no-store',
        })
      ).json()) as { csrfToken: string };
      const response = await fetch('/graphql', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Kakei-Request': '1',
          'X-CSRF-Token': session.csrfToken,
        },
        body: JSON.stringify({ query: text, variables: values }),
      });
      return (await response.json()) as { data: unknown; errors?: unknown };
    },
    [query, variables] as const,
  );
  expect(body.errors).toBeUndefined();
  return body.data as T;
};

type Cancel = Readonly<{
  input: Record<string, unknown>;
  csrf: string | undefined;
}>;
/** 画面が送った取消と取り直しを記録する。準備用の`send`はOperation名を付けないので混ざらない。 */
const record = (page: Page) => {
  const cancels: Cancel[] = [];
  const loads: unknown[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname !== '/graphql') return;
    const body = request.postDataJSON() as {
      operationName?: string;
      variables: { input: Record<string, unknown> };
    };
    if (body.operationName === 'CancelInvitation')
      cancels.push({
        input: body.variables.input,
        csrf: request.headers()['x-csrf-token'],
      });
    if (body.operationName === 'GroupOverview') loads.push(body.variables);
  });
  return { cancels, loads };
};
const publicError = (code: string) => ({
  status: 200,
  json: {
    errors: [
      {
        message: '現在処理できません。',
        extensions: { code, requestId: '00000000-0000-4000-8000-000000000001' },
      },
    ],
    data: null,
  },
});
/** 画面が次に送る、指定したOperationの1回だけの応答を差し替える。 */
const interceptOnce = async (
  page: Page,
  operationName: 'CancelInvitation' | 'GroupOverview',
  handle: (route: Route) => Promise<void>,
) => {
  let handled = false;
  await page.route('**/graphql', async (route) => {
    const body = route.request().postDataJSON() as { operationName?: string };
    if (handled || body.operationName !== operationName) {
      await route.fallback();
      return;
    }
    handled = true;
    await handle(route);
  });
};

const items = (page: Page) =>
  page.getByRole('region', { name: '返事待ちの招待' }).getByRole('listitem');
const item = (page: Page, invitationId: string) =>
  items(page).filter({ hasText: reference(invitationId) });
const opener = (page: Page, invitationId: string) =>
  item(page, invitationId).getByRole('button', {
    name: '招待を取り消す',
    exact: true,
  });
const dialog = (page: Page) =>
  page.getByRole('dialog', { name: '招待を取り消しますか？' });
const dialogButton = (
  page: Page,
  name: '招待を取り消す' | 'もう一度試す' | 'やめる',
) => dialog(page).getByRole('button', { name, exact: true });
const notice = (page: Page) => page.locator('.group-overview > [aria-live]');
const heading = (page: Page) => page.getByRole('heading', { level: 1 });

const signInRecipient = async (browser: Browser, control: string) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await prepare(page, control, 'valid', 'recipient');
  await login(page);
  return page;
};
const versionOf = async (page: Page, groupId: string) =>
  (
    await send<{ group: { version: number } }>(
      page,
      'query ($groupId: ID!) { group(groupId: $groupId) { version } }',
      { groupId },
    )
  ).group.version;
const invite = async (owner: Page, recipient: Page, groupId: string) => {
  const { issueRecipientCode } = await send<{
    issueRecipientCode: { code: string };
  }>(recipient, 'mutation { issueRecipientCode { code } }');
  const { createInvitationFromRecipientCode } = await send<{
    createInvitationFromRecipientCode: { invitationId: string };
  }>(
    owner,
    'mutation ($input: CreateInvitationFromRecipientCodeInput!) { createInvitationFromRecipientCode(input: $input) { invitationId } }',
    {
      input: {
        code: issueRecipientCode.code,
        groupId,
        expectedVersion: await versionOf(owner, groupId),
        operationId: randomUUID(),
      },
    },
  );
  return createInvitationFromRecipientCode.invitationId;
};
/** Ownerがログインし、Groupを1つ作った状態にする。 */
const ownGroup = async (page: Page, control: string) => {
  await prepare(page, control);
  await login(page);
  return (
    await send<{ createGroup: { groupId: string } }>(
      page,
      'mutation ($input: CreateGroupInput!) { createGroup(input: $input) { groupId } }',
      { input: { operationId: randomUUID() } },
    )
  ).createGroup.groupId;
};
const openOverview = async (page: Page, groupId: string) => {
  await page.goto(`/groups/${groupId}`);
  await expect(heading(page)).toHaveText('グループの概要');
};
const axeViolations = async (page: Page) => {
  await page.addScriptTag({ path: axePath });
  return page.evaluate(async () => {
    const axe = (
      window as unknown as {
        axe: {
          run: (
            context: Document,
            options: unknown,
          ) => Promise<{ violations: { id: string }[] }>;
        };
      }
    ).axe;
    const result = await axe.run(document, {
      runOnly: {
        type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
      },
    });
    return result.violations.map((violation) => violation.id);
  });
};
const fitsWidth = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth <=
        document.documentElement.clientWidth &&
      [...document.querySelectorAll('dialog')].every(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
  );

test('未ログインの/groups/[groupId]は戻り先URLなしでログイン画面へ移る', async ({
  page,
}) => {
  await page.goto(`/groups/${randomUUID()}`);
  await expect(page).toHaveURL('/login');
  expect(new URL(page.url()).search).toBe('');
});

test('Ownerは一覧の行から概要を開き、招待を確かめて取り消せる', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  await page.goto('/groups');
  await page
    .getByRole('region', { name: '参加しているグループ' })
    .getByRole('link')
    .click();
  await expect(page).toHaveURL(`/groups/${groupId}`);
  await expect(heading(page)).toHaveText('グループの概要');
  await expect(page.getByText('返事待ちの招待はありません。')).toBeVisible();

  const recipient = await signInRecipient(browser, control);
  const kept = await invite(page, recipient, groupId);
  const wrong = await invite(page, recipient, groupId);
  const { cancels, loads } = record(page);
  await page.reload();
  // APIの順（招待の新しい順）のまま示す。
  await expect(items(page).getByRole('heading')).toHaveText([
    `照合番号 ${reference(wrong)}`,
    `照合番号 ${reference(kept)}`,
  ]);
  expect(loads).toHaveLength(0);

  const version = await versionOf(page, groupId);
  await opener(page, wrong).click();
  await expect(dialog(page)).toContainText(reference(wrong));
  await expect(dialog(page)).toContainText('元には戻せません');
  expect(cancels).toHaveLength(0);
  await dialogButton(page, '招待を取り消す').click();
  await expect(notice(page)).toHaveText('招待を取り消しました。');
  await expect(dialog(page)).toHaveCount(0);
  await expect(items(page)).toHaveCount(1);
  await expect(item(page, kept)).toBeVisible();

  expect(cancels).toHaveLength(1);
  expect(cancels[0].input).toEqual({
    groupId,
    invitationId: wrong,
    expectedVersion: version,
    operationId: expect.stringMatching(uuidV4),
  });
  expect(cancels[0].csrf).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(loads).toEqual([{ groupId }]);
  const { myPendingInvitations } = await send<{
    myPendingInvitations: { items: { invitationId: string }[] };
  }>(recipient, '{ myPendingInvitations { items { invitationId } } }');
  expect(myPendingInvitations.items).toEqual([{ invitationId: kept }]);

  // 操作IDとCSRF Tokenを、URL・保存先・履歴へ残さない。
  const stored = await page.evaluate(() =>
    JSON.stringify({
      url: location.href,
      local: { ...localStorage },
      session: { ...sessionStorage },
      cookie: document.cookie,
      history: history.state as unknown,
    }),
  );
  expect(stored).not.toContain(String(cancels[0].input.operationId));
  expect(stored).not.toContain(String(cancels[0].csrf));

  // 取り消した招待は、別の画面から「戻る」で戻っても再び出ない。
  await page.getByRole('link', { name: '自分のグループへ戻る' }).click();
  await expect(heading(page)).toHaveText('自分のグループ');
  await page.goBack();
  await expect(heading(page)).toHaveText('グループの概要');
  await expect(items(page)).toHaveCount(1);
  await expect(item(page, wrong)).toHaveCount(0);
});

test('取消の応答が結果不明なら同じ入力と操作IDで再試行し、次の取消は新しい版と操作IDで送る', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  const next = await invite(page, recipient, groupId);
  const target = await invite(page, recipient, groupId);
  await openOverview(page, groupId);
  const { cancels, loads } = record(page);
  // APIではcommit済みだが、Browserへは結果不明として届くことを再現する。
  await interceptOnce(page, 'CancelInvitation', async (route) => {
    const response = await route.fetch();
    expect(await response.json()).not.toHaveProperty('errors');
    await route.fulfill(publicError('SERVICE_UNAVAILABLE'));
  });

  await opener(page, target).click();
  await dialogButton(page, '招待を取り消す').click();
  await expect(dialog(page).getByRole('alert')).toContainText(
    '取り消せたか確認できませんでした。',
  );
  await expect.poll(() => loads.length).toBe(1);
  expect(cancels).toHaveLength(1);
  await expect(dialogButton(page, 'もう一度試す')).toBeFocused();
  await page.screenshot({ path: test.info().outputPath('cancel-retry.png') });
  await dialogButton(page, 'もう一度試す').click();
  await expect(notice(page)).toHaveText('招待を取り消しました。');
  expect(cancels).toHaveLength(2);
  expect(cancels[1].input).toEqual(cancels[0].input);
  await expect(items(page)).toHaveCount(1);

  await opener(page, next).click();
  await dialogButton(page, '招待を取り消す').click();
  await expect(page.getByText('返事待ちの招待はありません。')).toBeVisible();
  expect(cancels).toHaveLength(3);
  expect(cancels[2].input.operationId).not.toBe(cancels[0].input.operationId);
  // 最初の取消は1回だけ成立しているので、版は1つだけ進んでいる。
  expect(cancels[2].input.expectedVersion).toBe(
    Number(cancels[0].input.expectedVersion) + 1,
  );
});

test('結果不明の後にやめると、取り消された可能性を伝えて一覧を取り直し、操作IDを使い回さない', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  const target = await invite(page, recipient, groupId);
  await openOverview(page, groupId);
  const { cancels, loads } = record(page);
  await interceptOnce(page, 'CancelInvitation', (route) => route.abort());

  await opener(page, target).click();
  await dialogButton(page, '招待を取り消す').click();
  await expect(dialog(page).getByRole('alert')).toBeVisible();
  await dialogButton(page, 'やめる').click();
  await expect(notice(page)).toContainText(
    'すでに取り消されている可能性があります。',
  );
  await expect.poll(() => loads.length).toBe(2);
  // 届いていなかったので招待は残っている。もう一度取り消せる。
  await expect(opener(page, target)).toBeEnabled();
  await opener(page, target).click();
  await dialogButton(page, '招待を取り消す').click();
  await expect(notice(page)).toHaveText('招待を取り消しました。');
  expect(cancels).toHaveLength(2);
  expect(cancels[1].input.operationId).not.toBe(cancels[0].input.operationId);
  // 取消ごとに1回だけ取り直し、その後もPollingしない。
  await page.waitForTimeout(1500);
  expect(loads).toHaveLength(3);
});

test('競合と取り消せない招待では、理由に応じて案内して最新の一覧に置き換える', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  const first = await invite(page, recipient, groupId);
  await openOverview(page, groupId);
  const { cancels } = record(page);
  // 表示した後に別の画面で招待が増え、Groupの版が進む。
  const added = await invite(page, recipient, groupId);

  await opener(page, first).click();
  await dialogButton(page, '招待を取り消す').click();
  await expect(notice(page)).toContainText(
    'グループの状態が変わったため、取り消しませんでした。',
  );
  await expect(items(page)).toHaveCount(2);

  await opener(page, first).click();
  await dialogButton(page, '招待を取り消す').click();
  await expect(notice(page)).toHaveText('招待を取り消しました。');
  expect(cancels[1].input.operationId).not.toBe(cancels[0].input.operationId);

  // 期限切れ等（版は変わらない）のNOT_FOUND。
  await interceptOnce(page, 'CancelInvitation', (route) =>
    route.fulfill(publicError('NOT_FOUND')),
  );
  await opener(page, added).click();
  await dialogButton(page, '招待を取り消す').click();
  await expect(notice(page)).toContainText('この招待は取り消せませんでした。');
});

test('Ownerでない参加者に一覧と取消を出さず、参加していない人には不在と同じ案内を出す', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  const invitationId = await invite(page, recipient, groupId);
  await invite(page, recipient, groupId);

  // 自分宛ての招待があるだけの非在籍者・不在・形式不正を区別しない。
  const shown: string[] = [];
  for (const id of [groupId, randomUUID(), 'not-a-group']) {
    await recipient.goto(`/groups/${id}`);
    await expect(heading(recipient)).toHaveText('このグループを表示できません');
    shown.push(await recipient.locator('main').innerText());
  }
  expect(new Set(shown).size).toBe(1);

  await send(
    recipient,
    'mutation ($input: AcceptInvitationInput!) { acceptInvitation(input: $input) { groupId } }',
    {
      input: {
        groupId,
        invitationId,
        expectedVersion: await versionOf(page, groupId),
        operationId: randomUUID(),
      },
    },
  );
  await openOverview(recipient, groupId);
  await expect(recipient.locator('main')).toContainText('参加者');
  await expect(recipient.locator('main')).toContainText('2人');
  await expect(recipient.getByText('返事待ちの招待')).toHaveCount(0);
  await expect(recipient.locator('main').getByRole('button')).toHaveCount(0);
});

test('取消の後の取り直しでGroupを見られなくなっていれば、概要を消して案内へFocusを移す', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  const target = await invite(page, recipient, groupId);
  await openOverview(page, groupId);
  await interceptOnce(page, 'GroupOverview', (route) =>
    route.fulfill(publicError('NOT_FOUND')),
  );
  await opener(page, target).click();
  await dialogButton(page, '招待を取り消す').click();
  await expect(heading(page)).toHaveText('このグループを表示できません');
  await expect(page.locator('.group-overview')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(reference(target));
  await expect(page.locator('#main')).toBeFocused();
});

test('取消の送信中にEscapeを続けて押しても確認を閉じず、1回だけ送って結果を示す', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  const target = await invite(page, recipient, groupId);
  await openOverview(page, groupId);
  const { cancels } = record(page);
  // `<dialog>`が閉じた回数を数え、Browserが強制的に閉じて開き直した場合も通ったことを確かめる。
  await page.evaluate(() => {
    const counter = window as unknown as { dialogCloses: number };
    counter.dialogCloses = 0;
    document.addEventListener('close', () => counter.dialogCloses++, true);
  });
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  await interceptOnce(page, 'CancelInvitation', async (route) => {
    await held;
    await route.continue();
  });
  await opener(page, target).click();
  await dialogButton(page, '招待を取り消す').click();
  await expect(dialog(page).getByRole('status')).toHaveText(
    '招待を取り消しています。',
  );
  await expect.poll(() => cancels.length).toBe(1);
  for (let n = 0; n < 4; n++) await page.keyboard.press('Escape');
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { dialogCloses: number }).dialogCloses,
      ),
    )
    .toBeGreaterThan(0);
  await expect(dialog(page)).toBeVisible();
  expect(
    await dialog(page).evaluate((element) => element.matches(':modal')),
  ).toBe(true);
  await expect(dialog(page).getByRole('status')).toHaveText(
    '招待を取り消しています。',
  );
  release();
  await expect(notice(page)).toHaveText('招待を取り消しました。');
  await expect(dialog(page)).toHaveCount(0);
  await expect(items(page)).toHaveCount(0);
  expect(cancels).toHaveLength(1);
});

test('取消時にSessionが失効していれば、取消を送らずログイン画面へ移る', async ({
  page,
  control,
  browser,
  context,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  const target = await invite(page, recipient, groupId);
  await openOverview(page, groupId);
  const { cancels } = record(page);
  const other = await context.newPage();
  await other.goto('/login');
  await other.getByRole('button', { name: 'ログアウト', exact: true }).click();
  await expect(other.getByRole('status')).toHaveText('ログアウトしました。');
  await other.close();

  await opener(page, target).click();
  await dialogButton(page, '招待を取り消す').click();
  await expect(page).toHaveURL('/login');
  expect(new URL(page.url()).search).toBe('');
  expect(cancels).toHaveLength(0);
});

test('Keyboardだけで取り消せ、Focusを閉じ込めて戻し、axe違反がなく、320px幅と200%拡大ではみ出さない', async ({
  page,
  control,
  browser,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  const target = await invite(page, recipient, groupId);
  await openOverview(page, groupId);
  const button = opener(page, target);
  for (
    let n = 0;
    n < 12 && !(await button.evaluate((e) => e === document.activeElement));
    n++
  )
    await page.keyboard.press('Tab');
  await expect(button).toBeFocused();
  await expect(button).toHaveCSS('outline-style', 'solid');
  expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  expect(await axeViolations(page)).toEqual([]);
  expect(await fitsWidth(page)).toBe(true);
  await page.screenshot({
    path: test.info().outputPath('group-overview-320.png'),
    fullPage: true,
  });

  // 最初は取り消さない側にFocusを置く。Escapeで閉じれば、押したボタンへ戻る。
  await page.keyboard.press('Enter');
  await expect(dialogButton(page, 'やめる')).toBeFocused();
  expect(await axeViolations(page)).toEqual([]);
  expect(await fitsWidth(page)).toBe(true);
  for (const name of ['招待を取り消す', 'やめる'] as const)
    expect(
      (await dialogButton(page, name).boundingBox())?.height,
    ).toBeGreaterThanOrEqual(44);
  await page.screenshot({
    path: test.info().outputPath('cancel-dialog-320.png'),
  });
  for (let n = 0; n < 6; n++) {
    await page.keyboard.press('Tab');
    // Browserの操作部（body）へは出るが、背面の画面の操作対象へは移らない。
    expect(
      await page.evaluate(
        () =>
          document.activeElement === document.body ||
          document.activeElement?.closest('dialog') !== null,
      ),
    ).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(button).toBeFocused();

  await page.evaluate(() => {
    document.body.style.zoom = '2';
  });
  await page.setViewportSize({ width: 640, height: 900 });
  await page.keyboard.press('Enter');
  await expect(dialog(page)).toBeVisible();
  expect(await fitsWidth(page)).toBe(true);
  await page.evaluate(() => {
    document.body.style.zoom = '1';
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({
    path: test.info().outputPath('cancel-dialog-desktop.png'),
  });

  await page.keyboard.press('Shift+Tab');
  await expect(dialogButton(page, '招待を取り消す')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(notice(page)).toHaveText('招待を取り消しました。');
  await expect(
    page.getByRole('heading', { name: '返事待ちの招待', exact: true }),
  ).toBeFocused();
  await page.screenshot({
    path: test.info().outputPath('group-overview-desktop.png'),
    fullPage: true,
  });
});

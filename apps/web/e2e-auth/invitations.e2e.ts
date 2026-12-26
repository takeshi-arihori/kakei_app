import type { BrowserContext, Page, Response } from '@playwright/test';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, login, prepare, test } from './support/browser-fixture';

const canonicalCode = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const uuidV4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const axePath = createRequire(resolve(process.cwd(), 'package.json')).resolve(
  'axe-core/axe.min.js',
);

const region = (page: Page) => page.getByRole('region', { name: '招待コード' });
const codeValue = (page: Page) => region(page).locator('code');
const live = (page: Page) => region(page).locator('[aria-live="polite"]');
const button = (
  page: Page,
  name: 'コードを発行' | 'コードを再発行' | 'コードを取り消す' | 'コピー',
) => region(page).getByRole('button', { name, exact: true });

type GraphQLRequest = Readonly<{
  operationName: unknown;
  variables: unknown;
  csrf: string | undefined;
  marker: string | undefined;
  origin: string | undefined;
}>;
/** Browserが送った`/graphql`をすべて記録する。原値が送られていないことと、送信回数・Headerを確かめるため。 */
const recordGraphQL = (page: Page): GraphQLRequest[] => {
  const seen: GraphQLRequest[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname !== '/graphql') return;
    const body: unknown = request.postDataJSON();
    const record =
      typeof body === 'object' && body !== null
        ? (body as Record<string, unknown>)
        : {};
    const headers = request.headers();
    seen.push({
      operationName: record.operationName,
      variables: record.variables,
      csrf: headers['x-csrf-token'],
      marker: headers['x-kakei-request'],
      origin: headers['origin'],
    });
  });
  return seen;
};
const names = (requests: readonly GraphQLRequest[]) =>
  requests.map((r) => r.operationName);
const isOperation = (response: Response, operationName: string) =>
  new URL(response.url()).pathname === '/graphql' &&
  (response.request().postDataJSON() as { operationName?: unknown } | null)
    ?.operationName === operationName;

const openInvitations = async (page: Page) => {
  await page.goto('/');
  await page
    .getByRole('link', {
      name: '招待コードの発行・届いた招待の確認',
      exact: true,
    })
    .click();
  await expect(page).toHaveURL('/invitations');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('招待');
};
/** 発行・再発行を押し、応答の原値を返す。 */
const issue = async (
  page: Page,
  name: 'コードを発行' | 'コードを再発行' = 'コードを発行',
) => {
  const response = page.waitForResponse((r) =>
    isOperation(r, 'IssueRecipientCode'),
  );
  await button(page, name).click();
  const issued = (await (await response).json()) as {
    data: {
      issueRecipientCode: { code: string; codeId: string; expiresAt: string };
    };
  };
  await expect(live(page)).toHaveText(
    'コードを発行しました。オーナーに伝えてください。',
  );
  return issued.data.issueRecipientCode;
};
/** 原値がBrowserの保存先・URL・履歴に残っていないことを確かめる（V19）。 */
const expectNotPersisted = async (
  page: Page,
  context: BrowserContext,
  code: string,
) => {
  expect(page.url()).not.toContain(code);
  const stored = await page.evaluate(async () => ({
    text: JSON.stringify({
      local: { ...localStorage },
      session: { ...sessionStorage },
      cookie: document.cookie,
      history: history.state,
    }),
    // 画面はIndexedDBとCache Storageを使わないので、作られていないこと自体を確かめる（ADR §9のService Worker cacheを含む）。
    databases: await indexedDB.databases(),
    caches: await caches.keys(),
    serviceWorkers: (await navigator.serviceWorker.getRegistrations()).length,
  }));
  expect(stored.text).not.toContain(code);
  expect(stored.databases).toEqual([]);
  expect(stored.caches).toEqual([]);
  expect(stored.serviceWorkers).toBe(0);
  expect(JSON.stringify(await context.cookies())).not.toContain(code);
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
      document.documentElement.clientWidth,
  );
const unavailable = {
  errors: [
    {
      message: '現在処理できません。',
      extensions: {
        code: 'SERVICE_UNAVAILABLE',
        requestId: '00000000-0000-4000-8000-000000000001',
      },
    },
  ],
  data: null,
};

test('未ログインの/invitationsは戻り先URLなしでログイン画面へ移る', async ({
  page,
}) => {
  await page.goto('/invitations');
  await expect(page).toHaveURL('/login');
  expect(new URL(page.url()).search).toBe('');
});

test('発行した原値を1回だけ表示し、コピー・取消でき、URL・保存先・consoleへ残さない', async ({
  page,
  control,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
    origin: 'http://localhost:3000',
  });
  const requests = recordGraphQL(page);
  const consoleText: string[] = [];
  page.on('console', (message) => consoleText.push(message.text()));
  const requestUrls: string[] = [];
  page.on('request', (request) => requestUrls.push(request.url()));
  await prepare(page, control);
  await login(page);
  await openInvitations(page);
  await expect(region(page)).toContainText('まだ発行したコードはありません。');
  await expect(button(page, 'コードを取り消す')).toHaveCount(0);

  const issueResponse = page.waitForResponse((r) =>
    isOperation(r, 'IssueRecipientCode'),
  );
  await button(page, 'コードを発行').click();
  const response = await issueResponse;
  const { code, codeId } = (
    (await response.json()) as {
      data: { issueRecipientCode: { code: string; codeId: string } };
    }
  ).data.issueRecipientCode;
  expect(code).toMatch(canonicalCode);
  expect(codeId).toMatch(uuidV4);
  expect(response.headers()['cache-control']).toBe('no-store');
  expect(response.headers()['set-cookie']).toBeUndefined();
  await expect(codeValue(page)).toHaveText(code);
  await expect(region(page).locator('time')).toHaveText(
    /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/,
  );
  await expect(live(page)).toHaveText(
    'コードを発行しました。オーナーに伝えてください。',
  );
  await expect(button(page, 'コピー')).toHaveAccessibleDescription(
    /クリップボードの履歴に残ることがあります/,
  );
  await expect(button(page, 'コードを再発行')).toHaveAccessibleDescription(
    '再発行すると、今のコードは使えなくなります。',
  );
  // 押すまではClipboardへ書かない。
  expect(await page.evaluate(() => navigator.clipboard.readText())).not.toBe(
    code,
  );

  await button(page, 'コピー').click();
  await expect(live(page)).toHaveText('コピーしました。');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(code);

  const issueRequest = requests.find(
    (r) => r.operationName === 'IssueRecipientCode',
  );
  expect(issueRequest).toMatchObject({
    marker: '1',
    origin: 'http://localhost:3000',
  });
  expect(issueRequest?.csrf).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(issueRequest?.variables).toBeUndefined();
  await expectNotPersisted(page, context, code);

  // 再読み込みでは原値を再表示しない（R1）。
  await page.reload();
  await expect(region(page)).toContainText('ここでは表示できません');
  await expect(codeValue(page)).toHaveCount(0);
  expect(await page.content()).not.toContain(code);

  await expect(button(page, 'コードを取り消す')).toHaveAccessibleDescription(
    '取り消すと、このコードは使えなくなります。新しいコードは、いつでも発行できます。',
  );
  await button(page, 'コードを取り消す').click();
  await expect(live(page)).toHaveText(
    'コードを取り消しました。このコードはもう使えません。',
  );
  const revokeRequest = requests.find(
    (r) => r.operationName === 'RevokeRecipientCode',
  );
  expect(revokeRequest?.variables).toEqual({ input: { codeId } });
  expect(revokeRequest?.csrf).toMatch(/^[A-Za-z0-9_-]{43}$/);
  await page.reload();
  await expect(region(page)).toContainText('使えるコードはありません。');

  // 原値は発行応答の本文にだけ現れ、Requestやconsoleへは出ない。
  expect(requestUrls.filter((url) => url.includes(code))).toEqual([]);
  expect(requests.filter((r) => JSON.stringify(r).includes(code))).toEqual([]);
  expect(consoleText.filter((text) => text.includes(code))).toEqual([]);
  // 状態のQueryは初期表示ではServer間で送り、BrowserはAPIのloopbackへ直接接続しない。
  expect(
    requestUrls
      .map((url) => new URL(url).origin)
      .filter(
        (origin) =>
          origin !== 'http://localhost:3000' &&
          origin !== 'https://accounts.google.com',
      ),
  ).toEqual([]);
});

test('発行の応答が結果不明なら再送せず、状態確認を1回だけ行い、明示の再発行を案内する', async ({
  page,
  control,
}) => {
  const requests = recordGraphQL(page);
  await prepare(page, control);
  await login(page);
  await openInvitations(page);
  let intercepted = 0;
  await page.route('**/graphql', async (route) => {
    if (
      (route.request().postDataJSON() as { operationName?: unknown })
        .operationName !== 'IssueRecipientCode' ||
      intercepted++ > 0
    ) {
      await route.continue();
      return;
    }
    // APIではcommit済みだが、Browserへは結果不明として届くことを再現する。
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    await route.fulfill({ status: 200, json: unavailable });
  });
  const before = requests.length;

  await button(page, 'コードを発行').click();
  await expect(region(page).getByRole('alert')).toHaveText(
    'コードが発行された可能性がありますが、この画面では表示できません。使う場合は「コードを再発行」を押してください。',
  );
  expect(names(requests.slice(before))).toEqual([
    'IssueRecipientCode',
    'MyRecipientCode',
  ]);
  await expect(codeValue(page)).toHaveCount(0);

  const reissued = await issue(page, 'コードを再発行');
  await expect(codeValue(page)).toHaveText(reissued.code);
  expect(
    names(requests.slice(before)).filter(
      (name) => name === 'IssueRecipientCode',
    ),
  ).toHaveLength(2);
});

test('取消の応答が結果不明なら「一時的」と言わずに期限を示し、同じcodeIdで再試行できる', async ({
  page,
  control,
}) => {
  const requests = recordGraphQL(page);
  await prepare(page, control);
  await login(page);
  await openInvitations(page);
  const { codeId } = await issue(page);
  let intercepted = 0;
  await page.route('**/graphql', async (route) => {
    if (
      (route.request().postDataJSON() as { operationName?: unknown })
        .operationName !== 'RevokeRecipientCode' ||
      intercepted++ > 0
    ) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    await route.fulfill({ status: 200, json: unavailable });
  });

  await button(page, 'コードを取り消す').click();
  const alert = region(page).getByRole('alert');
  await expect(alert).toContainText(
    '取り消せたか確認できませんでした。もう一度「コードを取り消す」を押してください。',
  );
  await expect(alert).toContainText(
    /このコードは\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}を過ぎると使えなくなります。/,
  );
  await expect(alert).not.toContainText('一時的');
  await expect(codeValue(page)).toHaveCount(0);

  await button(page, 'コードを取り消す').click();
  await expect(live(page)).toHaveText(
    'このコードは、すでに使えない状態でした。',
  );
  expect(
    requests
      .filter((r) => r.operationName === 'RevokeRecipientCode')
      .map((r) => r.variables),
  ).toEqual([{ input: { codeId } }, { input: { codeId } }]);
});

test('別のTabで再発行されたら、画面へ戻ったとき（visibilitychange・focus）に古い原値を消す', async ({
  page,
  control,
  context,
}) => {
  await prepare(page, control);
  await login(page);
  await openInvitations(page);
  const first = await issue(page);

  const other = await context.newPage();
  await other.goto('/invitations');
  await expect(region(other)).toContainText('ここでは表示できません');
  const second = await issue(other, 'コードを再発行');
  await expect(codeValue(other)).toHaveText(second.code);

  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange')),
  );
  await expect(live(page)).toHaveText(
    '表示していたコードは使えなくなったため、表示を消しました。',
  );
  await expect(codeValue(page)).toHaveCount(0);
  expect(await page.content()).not.toContain(first.code);

  await issue(page, 'コードを再発行');
  await other.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(live(other)).toHaveText(
    '表示していたコードは使えなくなったため、表示を消しました。',
  );
  expect(await other.content()).not.toContain(second.code);
  await other.close();
});

test('期限に達したら原値を消し、待っている間に状態をPollingしない', async ({
  page,
  control,
}) => {
  const requests = recordGraphQL(page);
  await prepare(page, control);
  await login(page);
  await page.clock.install();
  await openInvitations(page);
  const { code } = await issue(page);
  const before = requests.length;

  await page.clock.fastForward('09:50');
  await expect(codeValue(page)).toHaveText(code);
  await page.clock.fastForward('00:11');
  await expect(live(page)).toHaveText(
    'コードの有効期限が切れました。必要なら、新しいコードを発行してください。',
  );
  await expect(codeValue(page)).toHaveCount(0);
  await expect(button(page, 'コードを発行')).toBeVisible();
  expect(names(requests.slice(before))).toEqual([]);
});

test('画面を離れると（pagehide・別画面への移動）原値を消し、bfcacheや「戻る」で戻っても再表示しない', async ({
  page,
  control,
  context,
}) => {
  const requests = recordGraphQL(page);
  await prepare(page, control);
  await login(page);
  await openInvitations(page);
  const first = await issue(page);

  await page.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent('pagehide', { persisted: true }),
    ),
  );
  await expect(codeValue(page)).toHaveCount(0);
  await expect(region(page)).toContainText('ここでは表示できません');
  expect(await page.content()).not.toContain(first.code);

  // 離れている間に別のTabで取り消されたら、bfcacheから戻ったときに1回だけ状態を確かめて反映する。
  const other = await context.newPage();
  await other.goto('/invitations');
  await button(other, 'コードを取り消す').click();
  await expect(live(other)).toHaveText(
    'コードを取り消しました。このコードはもう使えません。',
  );
  await other.close();
  const beforeShow = requests.length;
  await page.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent('pageshow', { persisted: true }),
    ),
  );
  await expect(region(page)).toContainText('使えるコードはありません。');
  await expect(button(page, 'コードを発行')).toBeVisible();
  expect(names(requests.slice(beforeShow))).toEqual(['MyRecipientCode']);

  // bfcache以外のpageshow（通常の読込み）では状態を確かめない。直後の発行より前に状態確認が送られていないことで確かめる。
  const beforeLoad = requests.length;
  await page.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent('pageshow', { persisted: false }),
    ),
  );

  // 発行の応答より先にbfcacheへ入ったら、後から届いた原値も表示しない。
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/graphql', async (route) => {
    if (
      (route.request().postDataJSON() as { operationName?: unknown })
        .operationName === 'IssueRecipientCode'
    )
      await released;
    await route.continue();
  });
  const lateResponse = page.waitForResponse((r) =>
    isOperation(r, 'IssueRecipientCode'),
  );
  await button(page, 'コードを発行').click();
  await page.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent('pagehide', { persisted: true }),
    ),
  );
  release();
  const late = (
    (await (await lateResponse).json()) as {
      data: { issueRecipientCode: { code: string } };
    }
  ).data.issueRecipientCode;
  await expect(button(page, 'コードを再発行')).toBeEnabled();
  expect(names(requests.slice(beforeLoad))).toEqual(['IssueRecipientCode']);
  const recheck = page.waitForResponse((r) =>
    isOperation(r, 'MyRecipientCode'),
  );
  await page.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent('pageshow', { persisted: true }),
    ),
  );
  await recheck;
  await expect(region(page)).toContainText('ここでは表示できません');
  await expect(codeValue(page)).toHaveCount(0);
  expect(await page.content()).not.toContain(late.code);
  await page.unroute('**/graphql');

  const second = await issue(page, 'コードを再発行');
  await page.getByRole('link', { name: '共有割り勘 ホーム' }).click();
  await expect(page).toHaveURL('/');
  await page.goBack();
  await expect(page).toHaveURL('/invitations');
  await expect(region(page)).toBeVisible();
  await expect(codeValue(page)).toHaveCount(0);
  expect(await page.content()).not.toContain(second.code);
});

test('Sessionが失効していれば発行を送らずにログイン画面へ移る', async ({
  page,
  control,
  context,
}) => {
  const requests = recordGraphQL(page);
  await prepare(page, control);
  await login(page);
  await openInvitations(page);
  const other = await context.newPage();
  await other.goto('/login');
  await other.getByRole('button', { name: 'ログアウト', exact: true }).click();
  await expect(other.getByRole('status')).toHaveText('ログアウトしました。');
  await other.close();

  await button(page, 'コードを発行').click();
  await expect(page).toHaveURL('/login');
  expect(new URL(page.url()).search).toBe('');
  expect(names(requests)).not.toContain('IssueRecipientCode');
});

test('発行の上限を超えたら自動で再試行せず、60秒ほど待つよう案内する', async ({
  page,
  control,
}) => {
  test.setTimeout(90_000);
  const requests = recordGraphQL(page);
  await prepare(page, control);
  await login(page);
  await openInvitations(page);
  // APIの予約はepoch分で区切る固定の窓（Actor別3回／分）なので、4回の発行が同じ窓に入るように始める。
  const seconds = new Date().getUTCSeconds();
  if (seconds > 40)
    await new Promise((resolve) => setTimeout(resolve, (61 - seconds) * 1000));
  await issue(page);
  await issue(page, 'コードを再発行');
  const third = await issue(page, 'コードを再発行');

  const limited = page.waitForResponse((r) =>
    isOperation(r, 'IssueRecipientCode'),
  );
  await button(page, 'コードを再発行').click();
  expect(
    (
      (await (await limited).json()) as {
        errors: { extensions: { code: string } }[];
      }
    ).errors[0].extensions.code,
  ).toBe('RATE_LIMITED');
  await expect(region(page).getByRole('alert')).toHaveText(
    '操作の回数が上限に達しました。60秒ほど待ってから、もう一度お試しください。',
  );
  // 実行されなかった発行なので、表示中のコードはそのまま使える。
  await expect(codeValue(page)).toHaveText(third.code);
  await expect(button(page, 'コードを再発行')).toBeEnabled();
  expect(
    names(requests).filter((name) => name === 'IssueRecipientCode'),
  ).toHaveLength(4);
});

test('Keyboardだけで発行・コピー・取消ができ、axe違反がなく、320px幅と200%拡大ではみ出さない', async ({
  page,
  control,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
    origin: 'http://localhost:3000',
  });
  await page.setViewportSize({ width: 320, height: 900 });
  await prepare(page, control);
  await login(page);
  await openInvitations(page);
  expect(await axeViolations(page)).toEqual([]);
  const focus = async (name: Parameters<typeof button>[1]) => {
    const target = button(page, name);
    for (
      let n = 0;
      n < 20 && !(await target.evaluate((e) => e === document.activeElement));
      n++
    )
      await page.keyboard.press('Tab');
    await expect(target).toBeFocused();
    await expect(target).toHaveCSS('outline-style', 'solid');
    expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  };

  await focus('コードを発行');
  await page.keyboard.press('Enter');
  await expect(live(page)).toHaveText(
    'コードを発行しました。オーナーに伝えてください。',
  );
  const code = (await codeValue(page).textContent()) ?? '';
  expect(code).toMatch(canonicalCode);
  expect(await fitsWidth(page)).toBe(true);
  expect(await axeViolations(page)).toEqual([]);
  await page.screenshot({
    path: test.info().outputPath('invitations-320.png'),
    fullPage: true,
  });

  await focus('コピー');
  await page.keyboard.press('Enter');
  await expect(live(page)).toHaveText('コピーしました。');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(code);

  await page.evaluate(() => {
    document.body.style.zoom = '2';
  });
  await page.setViewportSize({ width: 640, height: 900 });
  expect(await fitsWidth(page)).toBe(true);
  await page.evaluate(() => {
    document.body.style.zoom = '1';
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({
    path: test.info().outputPath('invitations-desktop.png'),
    fullPage: true,
  });

  await focus('コードを取り消す');
  await page.keyboard.press('Enter');
  await expect(live(page)).toHaveText(
    'コードを取り消しました。このコードはもう使えません。',
  );
  expect(await axeViolations(page)).toEqual([]);
});

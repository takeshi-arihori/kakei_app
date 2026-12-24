import { expect, test } from '@playwright/test';

test('Productionの/invitationsはAPIへ接続せず、取得できない案内を出す', async ({
  page,
}) => {
  await page.goto('/invitations');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    '招待を表示できません',
  );
  await expect(page.getByRole('button')).toHaveCount(0);
  await expect(
    page.getByRole('link', { name: '再読み込み', exact: true }),
  ).toHaveAttribute('href', '/invitations');
});

test('Productionの/graphqlは招待コードの発行を転送せず、no-storeの503を返す', async ({
  request,
}) => {
  const response = await request.post('/graphql', {
    headers: { 'Content-Type': 'application/json', 'X-Kakei-Request': '1' },
    data: {
      query:
        'mutation IssueRecipientCode { issueRecipientCode { code codeId expiresAt } }',
      operationName: 'IssueRecipientCode',
    },
  });
  expect(response.status()).toBe(503);
  expect(response.headers()['cache-control']).toBe('no-store');
  expect(await response.json()).toEqual({
    errors: [
      {
        message: '現在処理できません。',
        extensions: {
          code: 'SERVICE_UNAVAILABLE',
          requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        },
      },
    ],
  });
});

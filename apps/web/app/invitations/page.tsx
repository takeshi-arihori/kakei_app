import { headers } from 'next/headers';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ContentState } from '../_components/content-state';
import { loadMyRecipientCode } from '../../src/features/invitations/graphql/recipient-code-server';
import { RecipientCodeSection } from './recipient-code-section';

/**
 * 招待の画面（#246 §9）。#339は「招待コード」の節だけを持ち、「届いている招待」の節は#341が足す。
 * 状態はServer ComponentがRequestごとに取得し、原値は含まない。
 * @returns 招待コードの節、または取得不能の案内。未ログインは戻り先なしで`/login`へredirectする。
 */
export default async function InvitationsPage() {
  const result = await loadMyRecipientCode((await headers()).get('cookie'));
  if (result.status === 'authentication-required') redirect('/login');
  if (result.status !== 'ok')
    return (
      <ContentState
        kind="unavailable"
        title="招待を表示できません"
        description={
          result.status === 'rate-limited'
            ? '操作の回数が上限に達しました。60秒ほど待ってから、再読み込みしてください。'
            : '現在、招待コードの状態を取得できません。時間をおいて、もう一度お試しください。'
        }
      >
        <Link className="home-link" href="/invitations">
          再読み込み
        </Link>
      </ContentState>
    );
  return (
    <>
      <h1 className="auth-title">招待</h1>
      <RecipientCodeSection initial={result.value} />
    </>
  );
}

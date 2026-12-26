import { headers } from 'next/headers';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ContentState } from '../_components/content-state';
import { loadMyPendingInvitations } from '../../src/features/invitations/graphql/pending-invitation-server';
import { loadMyRecipientCode } from '../../src/features/invitations/graphql/recipient-code-server';
import { PendingInvitationSection } from './pending-invitation-section';
import { RecipientCodeSection } from './recipient-code-section';

/**
 * 招待の画面（#246 §9）。「招待コード」と「届いている招待」の2節を持つ。
 * 認証付きのtop-level fieldは1 Requestに1つなので、別々のQueryとして並行に取得する。招待コードの原値は含まない。
 * 片方だけ取得できなければ、その節だけに案内を出し、もう片方は使えるようにする。
 * @returns 2つの節、または両方とも取得できない案内。未ログインは戻り先なしで`/login`へredirectする。
 */
export default async function InvitationsPage() {
  const cookie = (await headers()).get('cookie');
  const [code, invitations] = await Promise.all([
    loadMyRecipientCode(cookie),
    loadMyPendingInvitations(cookie),
  ]);
  if (
    code.status === 'authentication-required' ||
    invitations.status === 'authentication-required'
  )
    redirect('/login');
  if (code.status !== 'ok' && invitations.status !== 'ok')
    return (
      <ContentState
        kind="unavailable"
        title="招待を表示できません"
        description={
          code.status === 'rate-limited' ||
          invitations.status === 'rate-limited'
            ? '操作の回数が上限に達しました。60秒ほど待ってから、再読み込みしてください。'
            : '現在、招待の情報を取得できません。時間をおいて、もう一度お試しください。'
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
      {code.status === 'ok' ? (
        <RecipientCodeSection initial={code.value} />
      ) : (
        <section
          className="recipient-code"
          aria-labelledby="recipient-code-heading"
        >
          <h2 id="recipient-code-heading">招待コード</h2>
          <p>
            {code.status === 'rate-limited'
              ? '操作の回数が上限に達しました。60秒ほど待ってから、ページを再読み込みしてください。'
              : '現在、招待コードの状態を取得できません。時間をおいて、ページを再読み込みしてください。'}
          </p>
        </section>
      )}
      <PendingInvitationSection initial={invitations} />
    </>
  );
}

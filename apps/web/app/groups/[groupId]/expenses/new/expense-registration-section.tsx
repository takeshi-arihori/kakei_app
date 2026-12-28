'use client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { createAuthenticationClient } from '../../../../../src/features/authentication/authentication-client';
import { ExpenseRegistrationForm } from '../../../../../src/features/expenses/components/expense-registration-form';
import {
  expenseListPath,
  expenseRegistrationPath,
} from '../../../../../src/features/expenses/expense-list-path';
import {
  ExpenseRegistrationController,
  type ExpenseRegistrationTarget,
} from '../../../../../src/features/expenses/expense-registration-controller';
import { isUnsettled } from '../../../../../src/features/expenses/expense-registration-state';
import { createExpenseRegistrationClient } from '../../../../../src/features/expenses/graphql/register-expense-client';
import { openLoginDocument } from '../../../../../src/shared/lib/login-navigation';
import { ContentState } from '../../../../_components/content-state';
import { GroupNotVisible } from '../../group-not-visible';

/**
 * 活動中でないGroupの案内。
 * @param props 表示中のGroup。
 * @returns 登録できないことの説明と、支出の一覧への導線。
 */
export function GroupNotActive(
  props: Readonly<{ /** 一覧へのLinkにだけ使う。 */ groupId: string }>,
) {
  return (
    <ContentState
      kind="unavailable"
      title="支出を登録できません"
      description="このグループは活動中ではないため、新しい支出を登録できません。"
    >
      <a className="home-link" href={expenseListPath(props.groupId)}>
        支出の一覧を見る
      </a>
    </ContentState>
  );
}

/**
 * 登録できたか分からない間に画面を離れようとしたら、Browserの確認を出す。操作IDはこの画面のmemoryにしかなく、離れると同じ操作として確かめられなくなる。
 * `next/link`の移動は`beforeunload`を通らないので、画面全体の移動に替える。
 */
const useLeaveWarning = (controller: ExpenseRegistrationController): void => {
  useEffect(() => {
    const unsettled = () => isUnsettled(controller.getSnapshot());
    const warn = (event: BeforeUnloadEvent) => {
      if (unsettled()) event.preventDefault();
    };
    const follow = (event: MouseEvent) => {
      const anchor =
        event.target instanceof Element
          ? event.target.closest<HTMLAnchorElement>('a[href]')
          : null;
      if (
        !unsettled() ||
        anchor === null ||
        anchor.target === '_blank' ||
        anchor.getAttribute('href')?.startsWith('#') ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      window.location.assign(anchor.href);
    };
    window.addEventListener('beforeunload', warn);
    window.addEventListener('click', follow, { capture: true });
    return () => {
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('click', follow, { capture: true });
    };
  }, [controller]);
};

const neverChanges = () => () => undefined;
/**
 * Hydrationの前に入れた値はReactへ届かず、画面に見えたまま送信内容から抜ける。割合や支払った人なら、違う内容で登録される。
 * @returns ServerのHTMLとHydration中はfalse、Reactが操作を受け取れるようになった後はtrue。
 */
const useReady = (): boolean =>
  useSyncExternalStore(
    neverChanges,
    () => true,
    () => false,
  );

/**
 * 登録をBrowserの能力（`/auth/session`のCSRF、同一Origin`/graphql`、乱数、時計）へ接続する。
 * Server Actionsは使わない（#304 §4）。
 * @param props Server Componentが確かめた、登録先と参加者と今日。
 * @returns 登録のForm。この画面では登録できないと分かった後は、その案内。
 */
export function ExpenseRegistrationSection(props: ExpenseRegistrationTarget) {
  const { groupId } = props;
  const [controller] = useState(() => {
    const authentication = createAuthenticationClient();
    return new ExpenseRegistrationController(props, {
      inspectSession: () => authentication.inspect(),
      client: createExpenseRegistrationClient(),
      newOperationId: () => crypto.randomUUID(),
      now: () => new Date(),
      onAuthenticationRequired: openLoginDocument,
    });
  });
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getServerSnapshot,
  );
  const ready = useReady();
  useLeaveWarning(controller);
  const { phase } = state;
  const closed =
    phase === 'not-visible' ||
    phase === 'not-active' ||
    phase === 'actor-changed';
  useEffect(() => {
    // 操作していたFormが消えるので、案内のある本文へFocusを移す。
    if (closed) document.getElementById('main')?.focus();
  }, [closed]);
  if (phase === 'not-visible') return <GroupNotVisible />;
  if (phase === 'not-active') return <GroupNotActive groupId={groupId} />;
  if (phase === 'actor-changed')
    return (
      <ContentState
        kind="unavailable"
        title="ログイン中の利用者が変わりました"
        description="支出は登録していません。画面を読み直して、今の利用者で入力し直してください。"
      >
        <a className="home-link" href={expenseRegistrationPath(groupId)}>
          画面を読み直す
        </a>
      </ContentState>
    );
  return (
    <>
      <h1 className="auth-title">支出の登録</h1>
      <a className="home-link" href={expenseListPath(groupId)}>
        支出の一覧へ戻る
      </a>
      <ExpenseRegistrationForm
        groupId={groupId}
        ready={ready}
        state={state}
        onChange={(patch) => controller.change(patch)}
        onSubmit={() => void controller.submit()}
        onReload={() => void controller.reload()}
        onRestart={() => controller.restart()}
      />
    </>
  );
}

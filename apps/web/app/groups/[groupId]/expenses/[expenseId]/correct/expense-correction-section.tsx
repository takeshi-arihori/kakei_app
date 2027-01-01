'use client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { createAuthenticationClient } from '../../../../../../src/features/authentication/authentication-client';
import { ExpenseCorrectionForm } from '../../../../../../src/features/expenses/components/expense-correction-form';
import {
  ExpenseCorrectionController,
  type ExpenseCorrectionTarget,
} from '../../../../../../src/features/expenses/expense-correction-controller';
import {
  expenseDetailPath,
  expenseListPath,
} from '../../../../../../src/features/expenses/expense-list-path';
import { createExpenseCorrectionClient } from '../../../../../../src/features/expenses/graphql/correct-expense-client';
import { openLoginDocument } from '../../../../../../src/shared/lib/login-navigation';
import { useReady } from '../../use-ready';
import { ExpenseNotVisible } from '../expense-not-visible';
import { ExpenseNotCorrectable } from './expense-not-correctable';

/**
 * 訂正をBrowserの能力（`/auth/session`のCSRF、同一Origin`/graphql`、乱数、時計）へ接続する。
 * Server Actionsは使わない（#304 §4）。
 * @param props Server Componentが確かめた、訂正できる支出と今日、来た一覧の位置。
 * @returns 訂正のForm。もう訂正できない、または見られないと分かった後は、その案内。
 */
export function ExpenseCorrectionSection(
  props: ExpenseCorrectionTarget &
    Readonly<{ /** 来た一覧のページの位置。 */ after: string | undefined }>,
) {
  const { groupId, expenseId, after } = props;
  const detailPath = expenseDetailPath(groupId, expenseId, after);
  const [controller] = useState(() => {
    const authentication = createAuthenticationClient();
    return new ExpenseCorrectionController(props, {
      inspectSession: () => authentication.inspect(),
      client: createExpenseCorrectionClient(),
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
  const { phase } = state;
  const closed = phase === 'not-correctable' || phase === 'not-visible';
  useEffect(() => {
    // 操作していたFormが消えるので、案内のある本文へFocusを移す。
    if (closed) document.getElementById('main')?.focus();
  }, [closed]);
  if (phase === 'not-visible')
    return <ExpenseNotVisible groupId={groupId} after={after} />;
  if (phase === 'not-correctable')
    return (
      <ExpenseNotCorrectable detailPath={detailPath} problem={state.problem} />
    );
  return (
    <>
      <h1 className="auth-title">支出の訂正</h1>
      <a className="home-link" href={detailPath}>
        支出の詳細へ戻る
      </a>
      <ExpenseCorrectionForm
        detailPath={detailPath}
        listPath={expenseListPath(groupId, after)}
        ready={ready}
        state={state}
        onChange={(patch) => controller.change(patch)}
        onSubmit={() => void controller.submit()}
        onAbandon={() => controller.abandon()}
        onReload={() => void controller.reload()}
      />
    </>
  );
}

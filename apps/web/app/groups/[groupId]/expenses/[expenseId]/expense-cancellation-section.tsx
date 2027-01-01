'use client';
import { useRouter } from 'next/navigation';
import {
  useEffect,
  useState,
  useSyncExternalStore,
  useTransition,
} from 'react';
import { createAuthenticationClient } from '../../../../../src/features/authentication/authentication-client';
import {
  ExpenseCancellationView,
  type ExpenseCancellationProps,
} from '../../../../../src/features/expenses/components/expense-cancellation';
import { ExpenseCancellationController } from '../../../../../src/features/expenses/expense-cancellation-controller';
import { createExpenseCancellationClient } from '../../../../../src/features/expenses/graphql/cancel-expense-client';
import { openLoginDocument } from '../../../../../src/shared/lib/login-navigation';
import { useReady } from '../use-ready';

/**
 * 取消をBrowserの能力（`/auth/session`のCSRF、同一Origin`/graphql`、乱数）へ接続する。Server Actionsは使わない（#304 §4）。
 * 結果が出たら`router.refresh()`でServer Componentの取得をやり直す。案内を残したまま、詳細と履歴だけが最新になる。
 * 読めなくなっていれば、画面が失敗の種類に応じた案内へ替える。
 * @param props Server Componentが確かめた、表示中の支出の版と可否。
 * @returns 取消の操作。
 */
export function ExpenseCancellationSection(
  props: Readonly<{
    /** 支出のあるGroup。 */ groupId: string;
    /** 取り消す支出。 */ expenseId: string;
    /** 表示中の版。 */ version: number;
  }> &
    Pick<
      ExpenseCancellationProps,
      'expense' | 'canCancel' | 'includesLeftParticipant'
    >,
) {
  const { groupId, expenseId, version, ...view } = props;
  const router = useRouter();
  const ready = useReady();
  const [refreshing, startRefresh] = useTransition();
  const [controller] = useState(() => {
    const authentication = createAuthenticationClient();
    return new ExpenseCancellationController(
      { groupId, expenseId },
      {
        inspectSession: () => authentication.inspect(),
        client: createExpenseCancellationClient(),
        newOperationId: () => crypto.randomUUID(),
        onOutdated: () => startRefresh(() => router.refresh()),
        onAuthenticationRequired: openLoginDocument,
      },
    );
  });
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getServerSnapshot,
  );
  useEffect(() => {
    if (!refreshing) return;
    return () => {
      // 読み直しで画面ごと案内に替わると、Focusのあった結果の案内も消える。案内を読めるよう本文へ移す。
      if (document.activeElement === document.body)
        document.getElementById('main')?.focus();
    };
  }, [refreshing]);
  return (
    <ExpenseCancellationView
      {...view}
      ready={ready}
      refreshing={refreshing}
      state={state}
      onOpen={() => controller.open(version)}
      onChange={(reason) => controller.change(reason)}
      onSubmit={() => void controller.submit()}
      onDismiss={() => controller.dismiss()}
    />
  );
}

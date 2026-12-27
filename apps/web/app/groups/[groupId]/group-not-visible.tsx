import Link from 'next/link';
import { ContentState } from '../../_components/content-state';

/**
 * 見られないGroupの案内。不在・権限外・ID形式不正を区別しない（#304 §5、#331 §3）。
 * @returns 理由とIDを含まない説明と、自分のグループの一覧への導線。
 */
export function GroupNotVisible() {
  return (
    <ContentState
      kind="unavailable"
      title="このグループを表示できません"
      description="自分のグループの一覧から、選び直してください。"
    >
      <Link className="home-link" href="/groups">
        自分のグループへ戻る
      </Link>
    </ContentState>
  );
}

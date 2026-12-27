import type { NextConfig } from 'next';
/** 開発ルールの正本の保護と、localhostのGoogle popupだけに必要なHeader。Productionの能力を有効化しない。 */
const nextConfig: NextConfig = {
  // `next dev`は既定でAGENTS.mdへ管理Blockを書く。正本を外部Toolに書き換えさせない。
  agentRules: false,
  experimental: { agentUpgrade: false },
  /** @returns 開発/login専用Header。本番とTestには例外を設定しない。 */
  async headers() {
    return process.env.NODE_ENV === 'development'
      ? [
          {
            source: '/login',
            headers: [
              { key: 'Referrer-Policy', value: 'no-referrer-when-downgrade' },
              {
                key: 'Cross-Origin-Opener-Policy',
                value: 'same-origin-allow-popups',
              },
            ],
          },
        ]
      : [];
  },
};
export default nextConfig;

import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import eslintPluginPrettierRecommended from "eslint-plugin-prettier/recommended";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  eslintPluginPrettierRecommended,
  {
    rules: {
      "prettier/prettier": ["error", { endOfLine: "auto" }],
    },
  },
  // eslint-config-nextの既定Ignoreを上書きする。
  globalIgnores([
    // eslint-config-nextの既定Ignore:
    ".next/**",
    "out/**",
    "test-results/**",
    "playwright-report/**",
    "build/**",
    "next-env.d.ts",
    "src/shared/graphql/generated.ts",
  ]),
]);

export default eslintConfig;

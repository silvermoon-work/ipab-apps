import eslint from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/coverage/**",
      "**/dist/**",
      "bundles/*/impl/**",
      "bundles/*/test/fixtures/**",
      "**/.test-work/**",
      "**/.cache/**",
      "**/.content-*/**",
      "**/.ipab-*-build-*/**",
      "**/.ipab-app-*/**",
      ".turbo/**",
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked.map((config) => ({
    ...config,
    files: ["**/*.{ts,tsx}"],
  })),
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      globals: globals.node,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-confusing-void-expression": "error",
      "@typescript-eslint/no-unnecessary-condition": "error",
      "@typescript-eslint/only-throw-error": "error",
    },
  },
  {
    files: [
      "bundles/*/src/shared/**/*.{ts,tsx}",
      "bundles/*/src/web/**/*.{ts,tsx}",
      "bundles/*/src/view/**/*.{ts,tsx}",
      "bundles/*/test/**/*.tsx",
    ],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
  },
  {
    files: ["**/*.js", "**/*.mjs"],
    languageOptions: {
      globals: globals.node,
    },
  },
  {
    files: ["bundles/*/content/web/**/*.js"],
    languageOptions: {
      globals: globals.browser,
    },
  },
);

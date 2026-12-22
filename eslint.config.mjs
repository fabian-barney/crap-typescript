import js from "@eslint/js";
import eslintConfigPrettier from "eslint-config-prettier";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      ".claude/**",
      ".temp/**",
      "coverage/**",
      "node_modules/**",
      "packages/*/dist/**",
      "scripts/**/*.mjs",
      "tests/fixtures/**",
      "*.config.mjs",
      "*.tgz"
    ]
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  eslintConfigPrettier,
  {
    files: ["**/*.ts"],
    languageOptions: {
      parserOptions: {
        project: "./tsconfig.eslint.json",
        tsconfigRootDir: import.meta.dirname
      }
    },
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-empty-object-type": "off",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-shadow": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          varsIgnorePattern: "^_"
        }
      ],
      "no-shadow": "off",
      "no-unused-vars": "off",
      "preserve-caught-error": "off",
      "prefer-const": "error"
    }
  },
  {
    // Keep the compiler behind one module so a compiler migration (#232) touches only the parser.
    files: ["packages/core/src/**/*.ts"],
    ignores: ["packages/core/src/parser.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [{ name: "typescript", message: "Only parser.ts may depend on the TypeScript compiler." }],
          patterns: [{ group: ["typescript/*"], message: "Only parser.ts may depend on the TypeScript compiler." }]
        }
      ]
    }
  }
);

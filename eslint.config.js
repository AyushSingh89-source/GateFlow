import ts from "typescript-eslint";
export default [
  { ignores: ["**/dist/**", "test-results/**"] },
  ...ts.configs.recommended,
];

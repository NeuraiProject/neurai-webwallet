module.exports = {
  testEnvironment: "node",
  rootDir: "..",
  testMatch: ["<rootDir>/test/__tests__/**/*.test.ts", "<rootDir>/test/__tests__/**/*.test.tsx"],
  setupFiles: ["<rootDir>/test/setupGlobals.cjs"],
  moduleNameMapper: {
    "\\.(css|less|sass|scss)$": "<rootDir>/test/__mocks__/styleMock.js",
    "^@/(.*)$": "<rootDir>/src/$1"
  },
  transform: {
    "^.+\\.tsx?$": ["ts-jest", { tsconfig: "test/tsconfig.json" }],
    // neurai-silent-payments ships CommonJS, but its @noble and @scure dependencies are ES modules only.
    "^.+/node_modules/(?:.+/node_modules/)?@(?:noble|scure)/.+\\.js$": "<rootDir>/test/esm-package-transformer.cjs"
  },
  // A nested copy (node_modules/<package>/node_modules/@noble/...) is compiled too.
  transformIgnorePatterns: ["/node_modules/(?!(?:.*/node_modules/)?(?:@noble|@scure)/)"],
  collectCoverageFrom: [
    "src/utils/**/*.ts",
    "src/utils/**/*.tsx",
    "!src/utils/**/*.d.ts"
  ]
};

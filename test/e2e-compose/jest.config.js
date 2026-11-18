module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '../..',
  roots: ['<rootDir>/test/e2e-compose'],
  testMatch: ['**/*.compose-spec.ts'],
  testPathIgnorePatterns: ['/node_modules/', '/pocs/'],
  testTimeout: 300000,
  maxWorkers: 1,
  transform: {
    '^.+\\.[tj]sx?$': [
      'ts-jest',
      {
        diagnostics: { ignoreCodes: [151002] },
      },
    ],
  },
};

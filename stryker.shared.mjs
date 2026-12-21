// Shared StrykerJS options for every workspace's stryker*.config.mjs. Run them through
// `npm run test:mutation` (scripts/mutation.mjs), which runs each package's configs in turn from
// that package's folder. See docs/docs/contributing/testing.md.

/**
 * @param {object} opts
 * @param {string} opts.name report name, e.g. "core" or "core-integration"
 * @param {string[]} opts.mutate files to mutate, relative to the package
 * @param {boolean} [opts.integration] needs TEST_DATABASE_URL; runs one mutant at a time, since
 *   integration tests share one database and clear rows another run would be checking
 * @returns {import("@stryker-mutator/api/core").PartialStrykerOptions}
 */
export function strykerConfig({ name, mutate, integration = false }) {
  return {
    testRunner: "vitest",
    plugins: ["@stryker-mutator/vitest-runner"],
    // Processes, as vitest runs them: onnxruntime and sharp abort when loaded in worker threads.
    vitest: { related: true, pool: "forks" },
    // Only the tests that cover a mutant run against it.
    coverageAnalysis: "perTest",
    mutate,
    // The API's first, unmutated pass over its integration tests takes about seven minutes, and
    // mutants in module-level code rerun every integration test each, hours in all.
    ...(integration ? { concurrency: 1, dryRunTimeoutMinutes: 15, ignoreStatic: true } : {}),
    // Integration tests start Fastify, sharp and Postgres connections, so a mutant gets longer.
    timeoutMS: integration ? 30_000 : 10_000,
    reporters: ["clear-text", "progress", "html", "json"],
    htmlReporter: { fileName: `../../reports/mutation/${name}.html` },
    jsonReporter: { fileName: `../../reports/mutation/${name}.json` },
    // Mutate the checkout itself, restoring each file afterwards: tests read files across the repo
    // (the desktop's Rust lists, docs, other packages' fixtures) that a sandbox copy doesn't have,
    // and copying the data pipeline's many-gigabyte data/ folder would fill the disk. Don't edit
    // files while it runs.
    inPlace: true,
    // Outside the package, so vitest doesn't pick up the backed-up test files.
    tempDirName: `../../.stryker-tmp/${name}`,
    cleanTempDir: "always",
    // Report only; the score is a guide for where tests are weak, not a gate yet.
    thresholds: { high: 90, low: 80, break: null },
  };
}

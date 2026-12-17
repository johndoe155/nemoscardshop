/**
 * Test stub for the `server-only` package.
 *
 * The real package throws when imported from a client bundle; under Vitest there is no bundle, so
 * it resolves to this empty module. Tests still import only modules that are safe to import without
 * secrets (pure functions + validation), never anything that touches env at module scope.
 */
export {};

## Description
Please include a summary of the changes and which issue is fixed. Please also include relevant motivation and context.

## Type of Change
- [ ] Bug fix (non-breaking change which fixes an issue)
- [ ] New feature (non-breaking change which adds functionality)
- [ ] Breaking change (fix or feature that would cause existing behavior to change)
- [ ] Documentation update / Benchmark update

## Verification & Tests
- [ ] TypeScript workbench tests (`npm run axm -- test` -> 171/171 passed)
- [ ] TypeScript type-check (`npm run lint` -> 0 errors)
- [ ] Native Rust workspace (`cargo test --workspace` & `cargo clippy -- -D warnings`)
- [ ] Benchmarks verified (`npm run axm -- bench`)

## Checklist
- [ ] My code follows the existing architectural style and capability rules.
- [ ] I have updated the documentation accordingly.
- [ ] All new and existing tests pass cleanly.

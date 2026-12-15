# GalaxyJS 4.0.0 callable references implementation plan

**Goal:** Replace string and parsed default-argument bindings on `migrate-to-vite` with an explicit, globally imported `ref` API. No Studio, scheduler redesign, or publication.

**Architecture:** Cache immutable, callable path descriptors, never scope instances. Resolve direct paths once per consumer with GalaxyJS's `ReactiveData`. Track only calls made during synchronous property evaluation, reconcile dependency subscriptions per expression, and dispose them with their owner.

**Tech stack:** ES modules, Vite, Node test runner, Playwright, Chrome.

## 1. Establish the public contract
- [ ] Check `package.json`, build the baseline and refresh affected development packages without adding runtime dependencies.
- [ ] Exercise `import { ref } from './main.js'` in a real browser via `tests/refs.test.js`. Expect failure before implementation. Test path identity, literals, explicit reads, invalid calls, two-way inputs, conditional reads, and teardown.

## 2. Replace the binding engine
- [ ] Export `ref` from `main.js`. In `src/bindings.js`, use proxy paths and an evaluation stack. `ref.data.name` is a descriptor; `ref.data.name()` is a read, never a write.
- [ ] Replace source parsing and generated functions in `src/view.js`. Use `src/reactive-data.js` for leaf subscriptions and object replacement. Diff per-property dependencies; batch invalidations and discard pending work on removal. Ordinary state reads, callbacks and lifecycle hooks must stay untracked.
- [ ] Migrate form properties, `repeat`, router viewports and `test.js`. Verify `ref.this`, child props, repeated aliases, nested objects, class/style/data maps and module-scoped state. Check both component isolation and writes from native inputs.

## 3. Verify and document
- [ ] In `README.md` document direct bindings, expressions, ordinary writes, namespaces, migration and browser test setup. Keep the already-declared version 4.0.0.
- [ ] Run `npm ci`, `npm test`, `npm run lint` and `npm run build`. Verify both bundles, exercise the Vite demo in Chrome, record the interaction, and review changes before pushing a PR against `migrate-to-vite`.

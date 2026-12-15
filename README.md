<p align="center">
  <a href="https://galaxyjs.github.io" target="_blank" rel="noopener noreferrer"><img width="104" src="http://galaxyjs.github.io/styles/images/logo.png" alt="GalaxyJS Logo"></a>
</p>

<p align="center">
  <a href="https://github.com/GalaxyJS/galaxy"><img src="https://img.shields.io/github/license/GalaxyJS/galaxy" alt="License"></a>
  <a href="https://gitter.im/GalaxyJS/galaxy?utm_source=badge&utm_medium=badge&utm_campaign=pr-badge&utm_content=badge" target="_blank"><img src="https://badges.gitter.im/GalaxyJS/galaxy.svg" alt="Chat"></a>
</p>

# GalaxyJS
## The Framework For Elegant Web Applications
GalaxyJS is an opinionated framework for building visually rich web applications. Its main key feature is utilizing the power of a crazy fast animation library called **[GSAP](https://greensock.com/gsap/)**.

## GalaxyJS 4.0.0: callable refs

Use Node.js 22.12+ and run `npm ci` followed by `npm run dev` for the interactive example.
`npm run build` produces `dist/galaxy.js` (ES module) and `dist/galaxy.iife.js` (global `GalaxyJS`).
Use the local build, not the unrelated public npm package named `galaxyjs`. Import both `boot` and `ref` from the **same** GalaxyJS build.

```js
import { boot, ref } from "./dist/galaxy.js";

const app = await boot({
  element: document.querySelector("#app"),
  constructor(scope) {
    const view = scope.useView();
    scope.data = { name: "Ada", guest: false };
    view.blueprint([
      { tag: "input", value: ref.data.name },
      { tag: "p", text: ref.data.name },
      { tag: "h1", text: () => ref.data.guest() ? "Welcome!" : `Hi, ${ref.data.name()}!` },
      { tag: "button", text: "Toggle guest", on: { click: () => { scope.data.guest = !scope.data.guest; } } },
    ]);
  },
});
app.start();
```

**Migrating from v3:** Replace `text: '<>data.name'` with `text: ref.data.name`.
Replace `text: (name = '<>data.name') => name.toUpperCase()` with
`text: () => ref.data.name().toUpperCase()`. Strings are now literal. GalaxyJS no longer parses function source or generates JavaScript to evaluate bindings.

- **Direct paths** are immutable, reusable descriptors. They resolve against each rendered scope. Use them for two-way `value`, `checked` and `selected` models. Write to `scope.data` in event handlers, not through a ref.
- **Expressions** run once initially, then once per microtask batch of relevant writes. Only synchronous `ref.path()` calls register reads. In the example, changing `name` in guest mode updates the paragraph but skips the heading. Reading `scope.data` directly does not register a dependency. Calls outside evaluation, calls with arguments and returning a ref instead of calling it are errors.
- **Scopes:** `ref.router.activePath` and `ref.router.parameters.id` read the router after `scope.useRouter()`. `ref.this.label` reads the view node's local data. `ref.title` can read a component prop passed as `props: { title: ref.data.name }`. Register components with `view.components({ ... })`. Functions passed as props remain callbacks.
- **Lists:** `{ tag: "li", repeat: { data: ref.data.products, as: "product" }, text: ref.product.name }`. Use array mutators such as `push` or `splice` or replace the array. A direct list consumes mutations incrementally. A derived list such as `data: () => ref.data.products().filter(p => p.active)` recomputes a snapshot.
- **Limits:** Initialize model objects before editing their children. An absent leaf may read as `undefined`; a misspelling is not a compile-time error. `then`, `toJSON`, `this` at the root and GalaxyJS internal `__…__` names are reserved. For GSAP animations, load GSAP before importing GalaxyJS. Event handlers, lifecycle hooks and GSAP callbacks are not expressions.

Run `npm test` for real-browser tests (local Chrome, or `npx playwright install chromium`), and `npm run lint` for static checks.

## Documentation
**[Official Website](https://galaxyjs.github.io)**

## License 
**[MIT](https://opensource.org/licenses/MIT)**

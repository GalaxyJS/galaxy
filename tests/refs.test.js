import { after, afterEach, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright";
import { createServer } from "vite";

let browser, server, page, errors;

before(async () => {
  server = await createServer({
    configFile: false,
    server: { host: "127.0.0.1", port: 0, hmr: false },
  });
  await server.listen();
  browser = await chromium.launch(
    existsSync(chromium.executablePath())
      ? { headless: true, channel: "chromium" }
      : { channel: "chrome" },
  );
});

after(async () => {
  await browser?.close();
  await server?.close();
});

beforeEach(async () => {
  page = await browser.newPage();
  errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(4000);
  await page.route("**/fixture", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><main></main>" }),
  );
  await page.goto(server.resolvedUrls.local[0] + "fixture");
  await page.evaluate(async () => {
    const { boot, ref } = await import("/main.js");
    const app = await boot({
      element: document.querySelector("main"),
      constructor(scope) {
        window.app = { ref, scope, view: scope.useView() };
      },
    });
    app.start();
  });
});

afterEach(async () => {
  await page.close();
  assert.deepEqual(errors, []);
});

test("refs are cached, read-only paths, not promises or implicit writes", async () => {
  assert.equal(await page.evaluate(() => typeof window.app.ref), "function");
  assert.deepEqual(
    await page.evaluate(async () => {
      const { ref } = window.app;
      const path = ref.data.name;
      return [
        path === ref.data.name,
        path !== ref.name,
        (await path) === path,
        Reflect.set(path, "x", 1),
      ];
    }),
    [true, true, true, false],
  );
  await assert.rejects(
    page.evaluate(() => window.app.ref.data.name()),
    /expression/i,
  );
  await assert.rejects(
    page.evaluate(() => window.app.ref.data.name("write")),
    /argument|read.only/i,
  );
});

test("direct refs stay writable after object replacement and old syntax is literal", async () => {
  await page.evaluate(() => {
    const { ref, view, scope } = window.app;
    scope.data.user = { name: "Ada" };
    view.blueprint([
      { tag: "input", value: ref.data.user.name },
      { tag: "p", text: ref.data.user.name, title: ref.data.user.name },
      { tag: "span", text: "<>data.user.name" },
    ]);
    scope.data.user = { name: "Grace" };
  });
  assert.equal(await page.locator("input").inputValue(), "Grace");
  await page.fill("input", "Marie");
  assert.equal(await page.evaluate(() => window.app.scope.data.user.name), "Marie");
  assert.equal(await page.textContent("p"), "Marie");
  assert.equal(await page.getAttribute("p", "title"), "Marie");
  assert.equal(await page.textContent("span"), "<>data.user.name");
});

test("reads follow the active branch, coalesce writes and stop on destruction", async () => {
  const runs = await page.evaluate(async () => {
    const { ref, view, scope } = window.app;
    scope.data = { anonymous: true, name: "Ada", suffix: "!", unrelated: 0 };
    const log = [];
    const node = view.blueprint({
      tag: "p",
      text: () => {
        const value = ref.data.anonymous() ? "Guest" : ref.data.name() + ref.data.suffix();
        log.push([value, scope.data.unrelated]);
        return value;
      },
    });
    scope.data.name = "Grace";
    scope.data.unrelated++;
    await Promise.resolve();
    scope.data.anonymous = false;
    await Promise.resolve();
    scope.data.name = "Marie";
    scope.data.suffix = "?";
    await Promise.resolve();
    scope.data.anonymous = true;
    await Promise.resolve();
    scope.data.name = "Lin";
    await Promise.resolve();
    scope.data.anonymous = false;
    node.destroy();
    await Promise.resolve();
    return log;
  });
  assert.deepEqual(runs, [
    ["Guest", 0],
    ["Grace!", 1],
    ["Marie?", 1],
    ["Guest", 1],
  ]);
});

test("component props and repeated rows resolve the same path independently", async () => {
  await page.evaluate(() => {
    const { ref, view, scope } = window.app;
    scope.data = { a: "Ada", b: "Grace", rows: [{ title: "First" }] };
    view.components({
      "name-field": () => ({
        tag: "label",
        children: [
          { tag: "input", value: ref.name },
          { tag: "span", text: () => ref.name().toUpperCase() },
        ],
      }),
    });
    view.blueprint([
      { tag: "name-field", props: { name: ref.data.a } },
      { tag: "name-field", props: { name: ref.data.b } },
      {
        tag: "p",
        repeat: { data: ref.data.rows, as: "row" },
        text: () => ref.row.title() + ref.data.a(),
      },
    ]);
    scope.data.rows.push({ title: "Next" });
    scope.data.rows[0].title = "Changed";
  });
  await page.locator("input").first().fill("Jane");
  assert.deepEqual(await page.locator("span").allTextContents(), ["JANE", "GRACE"]);
  assert.deepEqual(await page.locator("p").allTextContents(), ["ChangedJane", "NextJane"]);
  assert.equal(await page.evaluate(() => window.app.scope.data.a), "Jane");
});

test("class, style, dataset, local state and events use the correct context", async () => {
  await page.evaluate(() => {
    const { ref, view, scope } = window.app;
    scope.data = { ready: false, color: "green" };
    view.blueprint({
      tag: "button",
      _create(local) {
        local.label = "Go";
      },
      text: () => ref.this.label() + (ref.data.ready() ? "!" : ""),
      class: { active: ref.data.ready },
      style: { color: () => (ref.data.ready() ? ref.data.color() : "red") },
      data: { state: () => (ref.data.ready() ? "done" : "waiting") },
      on: {
        click() {
          scope.data.ready = true;
        },
      },
    });
  });
  assert.equal(await page.textContent("button"), "Go");
  await page.click("button");
  assert.deepEqual(
    await page
      .locator("button")
      .evaluate((button) => [
        button.textContent,
        button.className,
        button.style.color,
        button.dataset.state,
      ]),
    ["Go!", "active", "green", "done"],
  );
});

test("router bindings update after navigation, including late parameters", async () => {
  await page.evaluate(() => {
    const { ref, view, scope } = window.app;
    const router = scope.useRouter();
    router.setup([{ path: "/fixture" }, { path: "/item/:id" }]);
    view.blueprint({
      tag: "p",
      text: () => `${ref.router.activePath()}:${ref.router.parameters.id()}`,
    });
    router.start();
    router.navigateToPath("/item/42");
  });
  await page.waitForFunction(() => document.querySelector("p").textContent === "/item/:id:42");
});

test("nested paths survive missing parents and ignore detached objects", async () => {
  const values = await page.evaluate(async () => {
    const { ref, scope, view } = window.app;
    const old = { name: "old" };
    scope.data.user = old;
    let calls = 0;
    const [direct, derived] = view.blueprint([
      { text: ref.data.user.name },
      {
        text: () => {
          calls++;
          return ref.data.user.name() ?? "none";
        },
      },
    ]);
    const states = [];
    async function snapshot() {
      await Promise.resolve();
      states.push([direct.node.textContent, derived.node.textContent, calls]);
    }
    scope.data.user = null;
    await snapshot();
    scope.data.user = {};
    await snapshot();
    scope.data.user.name = "new";
    await snapshot();
    old.name = "stale";
    await snapshot();
    return states;
  });
  assert.deepEqual(values, [
    ["", "none", 2],
    ["", "none", 3],
    ["new", "new", 4],
    ["new", "new", 4],
  ]);
});

test("nested evaluation restores context after errors and never executes callbacks as expressions", async () => {
  const results = await page.evaluate(async () => {
    const { ref, scope, view } = window.app;
    scope.data = { name: "A", call: "B", get: "C" };
    let calls = 0;
    let inner = 0;
    let outer = 0;
    view.components({ action: (props) => ({ tag: "button", on: { click: props.handle } }) });
    view.blueprint({ tag: "action", props: { handle: () => calls++ } });
    const node = view.blueprint({
      tag: "input",
      oninput: () => calls++,
      title: () => {
        outer++;
        const first = ref.data.name();
        if (outer === 1) {
          try {
            view.blueprint({
              text: () => {
                inner++;
                ref.data.get();
                throw Error("stop");
              },
            });
          } catch (error) {
            if (error.message !== "stop") throw error;
          }
        }
        return first + ref.data.call();
      },
    });
    scope.data.get = "other";
    await Promise.resolve();
    scope.data.call = "changed";
    await Promise.resolve();
    const before = calls;
    document.querySelector("button").click();
    node.node.dispatchEvent(new Event("input"));
    return [inner, outer, node.node.title, before, calls];
  });
  assert.deepEqual(results, [1, 2, "Achanged", 0, 2]);
});

test("late arrays drive repeat, length reads and filtered lists without replaying deltas", async () => {
  await page.evaluate(() => {
    const { ref, scope, view } = window.app;
    scope.data.rows = undefined;
    view.blueprint([
      { tag: "p", repeat: { data: ref.data.rows, as: "row" }, text: ref.row.name },
      { tag: "span", text: () => ref.data.rows.length() ?? 0 },
      {
        tag: "b",
        repeat: { data: () => (ref.data.rows() ?? []).filter((row) => row.show), as: "row" },
        text: ref.row.name,
      },
    ]);
    scope.data.rows = [{ name: "A", show: true }];
    scope.data.rows.push({ name: "B", show: false });
    scope.data.rows.push({ name: "C", show: true });
  });
  assert.deepEqual(await page.locator("p").allTextContents(), ["A", "B", "C"]);
  assert.deepEqual(await page.locator("b").allTextContents(), ["A", "C"]);
  assert.equal(await page.textContent("span"), "3");
  await page.evaluate(() => window.app.scope.data.rows.splice(0, 1));
  await page.waitForFunction(() => document.querySelectorAll("b").length === 1);
  assert.deepEqual(await page.locator("p").allTextContents(), ["B", "C"]);
  assert.equal(await page.textContent("b"), "C");
});

test("checkbox, number, select and conditional rendering update in both directions", async () => {
  await page.evaluate(() => {
    const { ref, scope, view } = window.app;
    scope.data = { enabled: false, count: 1, color: "blue" };
    view.blueprint([
      { tag: "input", type: "checkbox", checked: ref.data.enabled },
      { tag: "input", type: "number", value: ref.data.count },
      {
        tag: "select",
        selected: ref.data.color,
        children: [
          { tag: "option", value: "red", text: "Red" },
          { tag: "option", value: "blue", text: "Blue" },
        ],
      },
      { tag: "output", if: () => ref.data.enabled() && ref.data.count() > 1, text: ref.data.color },
    ]);
  });
  assert.equal(await page.inputValue("select"), "blue");
  await page.check("input[type=checkbox]");
  await page.fill("input[type=number]", "3");
  await page.selectOption("select", "red");
  assert.equal(await page.textContent("output"), "red");
  assert.deepEqual(await page.evaluate(() => ({ ...window.app.scope.data })), {
    enabled: true,
    count: 3,
    color: "red",
  });
  await page.evaluate(() => {
    window.app.scope.data.enabled = false;
  });
  await page.waitForSelector("output", { state: "detached" });
  assert.equal(await page.isChecked("input[type=checkbox]"), false);
});

test("a write invalidates only matching expressions, even across hundreds of consumers", async () => {
  const counts = await page.evaluate(async () => {
    const { ref, scope, view } = window.app;
    let runs = 0;
    view.blueprint(
      Array.from({ length: 500 }, (_, index) => {
        const key = "item" + index;
        scope.data[key] = index;
        const read = ref.data[key];
        return {
          text: () => {
            runs++;
            return read() + read();
          },
        };
      }),
    );
    const initial = runs;
    for (let i = 0; i < 100; i++) scope.data.item42++;
    await Promise.resolve();
    return [initial, runs - initial, document.querySelectorAll("main > div")[42].textContent];
  });
  assert.deepEqual(counts, [500, 1, "284"]);
});

test("late keys and component repeat props resolve on real rows, not virtual templates", async () => {
  await page.evaluate(async () => {
    const { ref, scope, view } = window.app;
    scope.data = { ready: false, rows: [{ name: "Ada" }] };
    view.components({ badge: () => ({ tag: "strong", text: ref.label }) });
    view.blueprint([
      { tag: "p", text: () => (ref.data.ready() ? ref.data.late() : "off") },
      { tag: "badge", props: { label: ref.row.name }, repeat: { data: ref.data.rows, as: "row" } },
      {
        tag: "li",
        class: { active: () => ref.row.name().startsWith("A") },
        repeat: { data: () => ref.data.rows.changes(), as: "row" },
        data: { name: () => ref.row.name().toUpperCase() },
      },
    ]);
    scope.data.late = "one";
    scope.data.ready = true;
    await Promise.resolve();
    scope.data.late = "two";
    scope.data.rows.push({ name: "Ben" });
    scope.data.rows.push({ name: "Cy" });
  });
  assert.equal(await page.textContent("p"), "two");
  assert.deepEqual(await page.locator("strong").allTextContents(), ["Ada", "Ben", "Cy"]);
  await page.waitForFunction(() => document.querySelectorAll("li").length === 3);
  assert.deepEqual(
    await page.locator("li").evaluateAll((nodes) => nodes.map((n) => n.dataset.name)),
    ["ADA", "BEN", "CY"],
  );
  assert.equal(await page.locator("li.active").count(), 1);
});

test("module input refs forward writes and are released with the module", async () => {
  await page.route("**/child.js*", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `import { ref } from "/main.js";
      export default function (scope) {
        scope.useView().blueprint({ tag: "input", value: ref.data.label });
      }`,
    }),
  );
  await page.evaluate(() => {
    const { ref, view, scope } = window.app;
    scope.data = { name: "Ada", child: { path: "child.js" } };
    view.blueprint({ tag: "section", module: ref.data.child, data: { label: ref.data.name } });
  });
  assert.equal(await page.inputValue("input"), "Ada");
  await page.fill("input", "Lin");
  assert.equal(await page.evaluate(() => window.app.scope.data.name), "Lin");
  await page.evaluate(() => {
    window.app.scope.data.child = null;
  });
  await page.waitForSelector("input", { state: "detached" });
  assert.equal(
    await page.evaluate(() => window.app.scope.data.__rd__.nodesMap.name.nodes.length),
    0,
  );
});

test("native dialog and SVG elements are valid blueprint targets", async () => {
  const warnings = [];
  page.on("console", (message) => {
    if (message.text().includes("Invalid component/tag")) warnings.push(message.text());
  });
  await page.evaluate(() => {
    const { view, ref, scope } = window.app;
    scope.data.label = "Search";
    view.blueprint({
      tag: "dialog",
      "aria-label": ref.data.label,
      children: { tag: document.createElementNS("http://www.w3.org/2000/svg", "svg") },
    });
  });
  assert.equal(await page.locator("dialog[aria-label=Search] svg").count(), 1);
  assert.deepEqual(warnings, []);
});

import { after, afterEach, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright";
import { createServer } from "vite";

let browser, server, page, errors;

before(async () => {
  server = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 0 } });
  await server.listen();
  browser = await chromium.launch(
    existsSync(chromium.executablePath()) ? { headless: true, channel: "chromium" } : { channel: "chrome" },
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
  assert.deepEqual(await page.evaluate(async () => {
    const { ref } = window.app;
    const path = ref.data.name;
    return [path === ref.data.name, path !== ref.name, (await path) === path, Reflect.set(path, "x", 1)];
  }), [true, true, true, false]);
  await assert.rejects(page.evaluate(() => window.app.ref.data.name()), /expression/i);
  await assert.rejects(page.evaluate(() => window.app.ref.data.name("write")), /argument|read.only/i);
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
  assert.deepEqual(runs, [["Guest", 0], ["Grace!", 1], ["Marie?", 1], ["Guest", 1]]);
});

test("component props and repeated rows resolve the same path independently", async () => {
  await page.evaluate(() => {
    const { ref, view, scope } = window.app;
    scope.data = { a: "Ada", b: "Grace", rows: [{ title: "First" }] };
    view.components({
      "name-field": () => ({
        tag: "label",
        children: [{ tag: "input", value: ref.name }, { tag: "span", text: () => ref.name().toUpperCase() }],
      }),
    });
    view.blueprint([
      { tag: "name-field", props: { name: ref.data.a } },
      { tag: "name-field", props: { name: ref.data.b } },
      { tag: "p", repeat: { data: ref.data.rows, as: "row" }, text: () => ref.row.title() + ref.data.a() },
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
      _create(local) { local.label = "Go"; },
      text: () => ref.this.label() + (ref.data.ready() ? "!" : ""),
      class: { active: ref.data.ready },
      style: { color: () => ref.data.ready() ? ref.data.color() : "red" },
      data: { state: () => ref.data.ready() ? "done" : "waiting" },
      on: { click() { scope.data.ready = true; } },
    });
  });
  assert.equal(await page.textContent("button"), "Go");
  await page.click("button");
  assert.deepEqual(await page.locator("button").evaluate((button) =>
    [button.textContent, button.className, button.style.color, button.dataset.state]),
  ["Go!", "active", "green", "done"]);
});

test("router bindings update after navigation, including late parameters", async () => {
  await page.evaluate(() => {
    const { ref, view, scope } = window.app;
    const router = scope.useRouter();
    router.setup([{ path: "/fixture" }, { path: "/item/:id" }]);
    view.blueprint({ tag: "p", text: () => `${ref.router.activePath()}:${ref.router.parameters.id()}` });
    router.start();
    router.navigateToPath("/item/42");
  });
  await page.waitForFunction(() => document.querySelector("p").textContent === "/item/:id:42");
});

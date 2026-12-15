import { ref } from "./main.js";

export default function (scope) {
  const view = scope.useView();
  scope.data = { name: "Ada", anonymous: false, counter: 0 };
  view.blueprint({
    tag: "main",
    children: [
      { tag: "code", text: "GalaxyJS / v4" },
      {
        tag: "h1",
        text: () =>
          ref.data.anonymous() ? "Hello, guest!" : `Hello, ${ref.data.name() || "friend"}!`,
      },
      { tag: "label", text: "Name", children: [{ tag: "input", value: ref.data.name }] },
      {
        tag: "label",
        children: [
          { tag: "input", type: "checkbox", checked: ref.data.anonymous },
          { tag: "span", text: "Use guest greeting" },
        ],
      },
      { tag: "p", text: "Saved name: ", children: [{ tag: "strong", text: ref.data.name }] },
      {
        tag: "button",
        text: "Count: ",
        on: { click: () => scope.data.counter++ },
        children: [{ tag: "span", text: ref.data.counter }],
      },
      {
        tag: "button",
        text: "Reset",
        on: {
          click: () => {
            scope.data = { name: "Ada", anonymous: false, counter: 0 };
          },
        },
      },
    ],
  });
}

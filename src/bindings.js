// Descriptors cache paths only. A single blueprint can be used by many scopes.
const paths = new WeakMap();
let activeReader;

function createRef(path) {
  const children = new Map();
  const read = (...args) => {
    if (args.length) throw new TypeError("Refs are read-only; write to scope.data instead.");
    if (!activeReader) {
      throw new Error(
        `ref.${path.join(".")}() can only be read in a synchronous binding expression.`,
      );
    }
    return activeReader(path);
  };

  // Leave name and length available as ordinary data keys, even on a frozen target.
  delete read.name;
  delete read.length;
  const descriptor = new Proxy(Object.freeze(read), {
    get(_, key) {
      if (typeof key !== "string" || key === "then" || key === "toJSON") return undefined;
      if (!children.has(key)) children.set(key, createRef(Object.freeze([...path, key])));
      return children.get(key);
    },
  });
  paths.set(descriptor, path);
  return descriptor;
}

export const ref = createRef(Object.freeze([]));

export function refPath(value) {
  return paths.get(value);
}

// One subscription per distinct path per consumer. Stable dependencies are reused
// between runs; switching branches drops subscriptions the expression no longer reads.
export function bindExpression(node, expression, resolve, apply) {
  const dependencies = new Map();
  let generation = 0;
  let queued = false;
  let disposed = false;

  function invalidate() {
    if (queued || disposed) return;
    queued = true;
    queueMicrotask(run);
  }

  function read(path) {
    let dep = dependencies.get(path);
    if (!dep) {
      const { rd, key } = resolve(path);
      dep = { rd, key, unsubscribe: rd.subscribe(key, invalidate) };
      dependencies.set(path, dep);
    }
    dep.seen = generation;
    return dep.rd.data[dep.key];
  }

  function dispose() {
    disposed = true;
    for (const dep of dependencies.values()) dep.unsubscribe();
    dependencies.clear();
  }

  function run() {
    if (disposed) return;
    queued = false;
    generation++;
    const previous = activeReader;
    activeReader = read;
    let value;
    try {
      value = expression.call(node, node.data);
      if (paths.has(value))
        throw new TypeError("Call the ref inside an expression, or bind it directly.");
    } catch (error) {
      dispose();
      throw error;
    } finally {
      activeReader = previous;
    }
    for (const [path, dep] of dependencies) {
      if (dep.seen !== generation) {
        dep.unsubscribe();
        dependencies.delete(path);
      }
    }
    apply(value);
  }

  run();
  if (dependencies.size) node.bindings.push(dispose);
}

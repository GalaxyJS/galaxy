import { clone, def_prop, EMPTY_CALL, obj_keys } from "./utils.js";
import Scope from "./scope.js";
import ViewNode from "./view-node.js";
import Observer from "./observer.js";
import { NODE_BLUEPRINT_PROPERTY_MAP, VALID_TAG_NAMES } from "./constants.js";
import prop_setter from "./setters/prop.js";
import attr_setter from "./setters/attr.js";
import reactive_setter from "./setters/reactive.js";
import ReactiveData from "./reactive-data.js";
import { refPath, bindExpression } from "./bindings.js";

const REACTIVE_BEHAVIORS = {};

for (const key in NODE_BLUEPRINT_PROPERTY_MAP) {
  if (NODE_BLUEPRINT_PROPERTY_MAP[key].type === "reactive") {
    REACTIVE_BEHAVIORS[key] = true;
  }
}

const PROPERTY_SETTERS = {
  "none": function() {
    return EMPTY_CALL;
  },
  "prop": prop_setter,
  "attr": attr_setter,
  "reactive": reactive_setter,
};

/**
 *
 * @param {Array<ViewNode>} toBeRemoved
 * @param {boolean} hasAnimation
 * @static
 */
export function destroy_nodes(toBeRemoved, hasAnimation) {
  let remove = null;

  for (let i = 0, len = toBeRemoved.length; i < len; i++) {
    remove = toBeRemoved[i];
    remove.destroy(hasAnimation);
  }
}

export function create_child_scope(parent) {
  let result = {};

  def_prop(result, "__parent__", {
    enumerable: false,
    value: parent,
  });

  def_prop(result, "__scope__", {
    enumerable: false,
    value: parent.__scope__ || parent,
  });

  return result;
}

// Look up only the first segment in parent scopes: a missing nested key
// belongs to its object, not to a similarly named property in a parent.
function resolvePath(scope, node, path, repeat = false) {
  const local = path[0] === "this";
  let owner = local ? node?.data : scope;
  const start = local ? 1 : 0;
  if (!owner || path.length <= start) throw new Error("Expected a ref with a property path.");
  if (!local) {
    for (let parent = scope; parent; parent = parent.__parent__) {
      if (Object.hasOwn(parent, path[0])) {
        owner = parent;
        break;
      }
    }
  }

  let rd = owner.__rd__ || new ReactiveData(null, owner, owner instanceof Scope ? owner.moduleId : "child");
  for (let i = start; i < path.length; i++) {
    const key = path[i];
    if (key === "__proto__" || key === "__rd__" || key === "__parent__" || key === "__scope__") {
      throw new Error(`Reserved GalaxyJS ref key: ${key}`);
    }
    const value = Object.hasOwn(rd.data, key) ? rd.data[key] : undefined;
    const object = value !== null && typeof value === "object";
    rd.addKeyToShadow(key, repeat && i === path.length - 1 && !object);
    if (i === path.length - 1) {
      if (object && !rd.shadow[key]) new ReactiveData(key, value, rd);
      return { rd, key };
    }
    rd = rd.shadow[key] || new ReactiveData(key, object ? value : null, rd);
  }
}

export function bindProperty(node, key, value, scope) {
  const path = refPath(value);
  if (path) {
    const source = resolvePath(scope, node, path, key === "repeat");
    source.rd.addNode(node, key, source.key);
    return;
  }

  // Property handlers such as repeat distinguish computed values from direct
  // models. Evaluate once, outside the setter, so DOM work cannot capture reads.
  let result;
  activate_property_for_node(node, key, null, () => result);
  bindExpression(node, value, (path) => resolvePath(scope, node, path), (next) => {
    result = next;
    node.setters[key]();
  });
}

// Component props and module inputs can contain callbacks. Only DOM maps
// (class, style and dataset) evaluate their function-valued entries.
export function bind_subjects_to_data(node, subjects, scope, cloneSubject, inputs) {
  const target = cloneSubject ? clone(subjects) : subjects;
  for (const name of obj_keys(target)) {
    const value = target[name];
    const path = refPath(value);
    if (path) {
      const { rd, key } = resolvePath(scope, node, path);
      def_prop(target, name, {
        enumerable: true,
        configurable: true,
        get: () => rd.data[key],
        set(next) {
          if (rd.data[key] !== next) rd.data[key] = next;
        },
      });
      rd.addNode(target, name, key);
      (inputs || node.bindings).push(() => rd.removeNode(target));
    } else if (!inputs && typeof value === "function") {
      bindExpression(node, value, (path) => resolvePath(scope, node, path), (next) => {
        target[name] = next;
        Observer.notify(target, name, next);
      });
    } else if (value && typeof value === "object" && !Array.isArray(value) && !value.__singleton__) {
      bind_subjects_to_data(node, value, scope, false, inputs);
    }
  }
  return target;
}

/**
 *
 * @param {ViewNode} node
 * @param scopeData
 * @param {string} key
 * @param {any} value
 * @return boolean
 */
export function install_property_for_node(node, scopeData, key, value) {
  if (key in REACTIVE_BEHAVIORS) {
    if (value === null || value === undefined) {
      return false;
    }

    const reactiveProperty = NODE_BLUEPRINT_PROPERTY_MAP[key];
    const data = reactiveProperty.getConfig.call(node, scopeData, node.blueprint[key]);
    if (data !== undefined) {
      node.cache[key] = data;
    }

    return reactiveProperty.install.call(node, data);
  }

  return true;
}

/**
 *
 * @param viewNode
 * @param {string} propertyKey
 * @param {ReactiveData} scopeProperty
 * @param expression
 */
export function activate_property_for_node(viewNode, propertyKey, scopeProperty, expression) {
  /**
   *
   * @type {BlueprintProperty}
   */
  const property = NODE_BLUEPRINT_PROPERTY_MAP[propertyKey] || { type: "attr" };
  property.key = property.key || propertyKey;
  if (typeof property.beforeActivate !== "undefined") {
    property.beforeActivate(viewNode, scopeProperty, propertyKey, expression);
  }

  viewNode.setters[propertyKey] = get_property_setter_for_node(property, viewNode, scopeProperty, expression);
}

/**
 *
 * @param {BlueprintProperty} blueprintProperty
 * @param {ViewNode} viewNode
 * @param [scopeProperty]
 * @param {Function} [expression]
 * @returns {EMPTY_CALL|(function())}
 */
export function get_property_setter_for_node(blueprintProperty, viewNode, scopeProperty, expression) {
  // if viewNode is virtual, then the expression should be ignored
  if (blueprintProperty.type !== "reactive" && viewNode.virtual) {
    return EMPTY_CALL;
  }
  // This is the lowest level where the developer can modify the property setter behavior
  // By defining 'createSetter' for the property you can implement your custom functionality for setter
  if (typeof blueprintProperty.getSetter !== "undefined") {
    return blueprintProperty.getSetter(viewNode, blueprintProperty, blueprintProperty, expression);
  }

  return PROPERTY_SETTERS[blueprintProperty.type](viewNode, blueprintProperty, expression);
}

/**
 *
 * @param {ViewNode} viewNode
 * @param {string} propertyKey
 * @param {*} value
 */
export function set_property_for_node(viewNode, propertyKey, value) {
  const bpKey = propertyKey + "_" + viewNode.node.nodeType;
  let property = NODE_BLUEPRINT_PROPERTY_MAP[bpKey] || NODE_BLUEPRINT_PROPERTY_MAP[propertyKey];
  if (!property && propertyKey.startsWith("on") && propertyKey in viewNode.node) {
    property = { type: "event" };
  }
  if (!property) {
    property = { type: "prop" };
    if (!(propertyKey in viewNode.node) && "setAttribute" in viewNode.node) {
      property = { type: "attr" };
    }

    NODE_BLUEPRINT_PROPERTY_MAP[bpKey] = property;
  }

  property.key = property.key || propertyKey;

  switch (property.type) {
    case "attr":
    case "prop":
    case "reactive":
      get_property_setter_for_node(property, viewNode)(value, null);
      break;

    case "event":
      viewNode.node[propertyKey] = function(event) {
        value.call(viewNode, event, viewNode.data);
      };
      break;
  }
}

View.COMPONENTS = {};

/**
 *
 * @param {Scope} scope
 * @constructor
 */
function View(scope) {
  const _this = this;
  _this.scope = scope;

  if (scope.element instanceof ViewNode) {
    _this.container = scope.element;
    // Nested views should inherit components from their parent view
    _this._components = Object.assign({}, scope.element.view._components);
  } else {
    _this.container = new ViewNode({
      tag: scope.element,
    }, null, _this);

    _this.container.setInDOM(true);
  }
}

function TimelineControl(type) {
  this.type = type;
}

TimelineControl.prototype.startKeyframe = function(timeline, position) {
  if (!timeline) {
    throw new Error("Argument Missing: view." + this.type + ".startKeyframe(timeline:string) needs a `timeline`");
  }

  position = position || "+=0";

  const animations = {
    [this.type]: {
      // keyframe: true,
      to: {
        data: "timeline:start",
        duration: 0.001,
      },
      timeline,
      position,
    },
  };

  return {
    tag: "comment",
    text: ["", this.type + ":timeline:start", "position: " + position, "timeline: " + timeline, ""].join("\n"),
    animations,
  };
};

TimelineControl.prototype.keyframe = function(onComplete, timeline, position) {
  if (!timeline) {
    throw new Error("Argument Missing: view." + this.type + ".addKeyframe(timeline:string) needs a `timeline`");
  }

  const animations = {
    [this.type]: {
      // keyframe: true,
      to: {
        duration: 0.001,
        onComplete,
      },
      timeline,
      position,
    },
  };

  return {
    tag: "comment",
    text: this.type + ":timeline:keyframe",
    animations,
  };
};

TimelineControl.prototype.waitKeyframe = function(timeline, position) {
  if (!timeline) {
    throw new Error("Argument Missing: view." + this.type + ".addKeyframe(timeline:string) needs a `timeline`");
  }

  const animations = {
    [this.type]: {
      to: {
        duration: 0.001,
      },
      timeline,
      position,
    },
  };

  return {
    tag: "comment",
    text: this.type + ":timeline:waitKeyframe",
    animations,
  };
};

View.prototype = {
  _components: {},
  components: function(map) {
    for (const key in map) {
      const comp = map[key];
      if (typeof comp !== "function") {
        throw new Error("Component must be type of function: " + key);
      }

      this._components[key] = comp;
    }
  },
  /**
   *
   */
  entering: new TimelineControl("enter"),

  leaving: new TimelineControl("leave"),

  /**
   *
   * @param {string} key
   * @param blueprint
   * @param {Scope|Object} scopeData
   * @returns {*}
   */
  getComponent: function(key, blueprint, scopeData) {
    const bindings = [];
    let componentScope = scopeData;
    let componentBlueprint = blueprint;
    if (key && !(key instanceof Node)) {
      if (key in this._components) {
        if (blueprint.props && typeof blueprint.props !== "object") {
          throw new Error("The `props` must be a literal object.");
        }

        componentScope = create_child_scope(scopeData);
        Object.assign(componentScope, clone(blueprint.props || {}));

        bind_subjects_to_data(null, componentScope, scopeData, false, bindings);
        componentBlueprint = this._components[key].call(null, componentScope, blueprint, this);
        if (blueprint instanceof Array) {
          throw new Error("A component's blueprint can NOT be an array. A component must have only one root node.");
        }
      } else if (VALID_TAG_NAMES.indexOf(key) === -1) {
        console.warn("Invalid component/tag: " + key);
      }
    }

    return {
      blueprint: Object.assign(blueprint, componentBlueprint),
      scopeData: componentScope,
      bindings,
    };
  },

  /**
   *
   * @param {{enter?: AnimationConfig, leave?:AnimationConfig}} animations
   * @returns Blueprint
   */
  addTimeline: function(animations) {
    return {
      tag: "comment",
      text: "timeline",
      animations,
    };
  },

  /**
   *
   * @param {Blueprint|Blueprint[]} blueprint
   * @return {ViewNode|Array<ViewNode>}
   */
  blueprint: function(blueprint) {
    const _this = this;
    return this.createNode(blueprint, _this.scope, _this.container, null);
  },
  /**
   *
   * @param {boolean} [hasAnimation]
   */
  clean: function(hasAnimation) {
    this.container.clean(hasAnimation);
  },
  dispatchEvent: function(event) {
    this.container.dispatchEvent(event);
  },
  /**
   *
   * @param {Object} blueprint
   * @param {Object} scopeData
   * @param {ViewNode} parent
   * @param {Node|Element|null} position
   * @return {ViewNode|Array<ViewNode>}
   */
  createNode: function(blueprint, scopeData, parent, position) {
    const _this = this;
    let i = 0, len = 0;
    if (typeof blueprint === "string") {
      const content = document.createElement("div");
      content.innerHTML = blueprint;
      const nodes = Array.prototype.slice.call(content.childNodes);
      nodes.forEach(function(node) {
        // parent.node.appendChild(node);
        const viewNode = new ViewNode({ tag: node }, parent, _this);
        parent.registerChild(viewNode, position);
        node.parentNode.removeChild(node);
        set_property_for_node(viewNode, "animations", {});
        viewNode.setInDOM(true);
      });

      return nodes;
    } else if (typeof blueprint === "function") {
      return blueprint.call(_this);
    } else if (blueprint instanceof Array) {
      const result = [];
      for (i = 0, len = blueprint.length; i < len; i++) {
        result.push(_this.createNode(blueprint[i], scopeData, parent, null));
      }

      return result;
    } else if (blueprint instanceof Object) {
      // A repeat template has no row scope yet. Only install the list; its
      // component factory, maps and lifecycle hooks belong to each real row.
      if (blueprint.repeat) {
        const template = new ViewNode(blueprint, parent, _this, scopeData);
        parent.registerChild(template, position);
        install_property_for_node(template, scopeData, "repeat", blueprint.repeat);
        return template;
      }
      const component = _this.getComponent(blueprint.tag, blueprint, scopeData);
      let propertyValue, propertyKey;
      const _blueprint = component.blueprint;
      const keys = obj_keys(_blueprint);
      const needInitKeys = [];
      const viewNode = new ViewNode(_blueprint, parent, _this, component.scopeData);
      viewNode.bindings = component.bindings;
      parent.registerChild(viewNode, position);

      // Behaviors installation stage
      for (i = 0, len = keys.length; i < len; i++) {
        propertyKey = keys[i];
        propertyValue = _blueprint[propertyKey];

        const needValueAssign = install_property_for_node(viewNode, component.scopeData, propertyKey, propertyValue);
        if (needValueAssign === false) {
          continue;
        }

        needInitKeys.push(propertyKey);
      }

      // Value assignment stage
      for (i = 0, len = needInitKeys.length; i < len; i++) {
        propertyKey = needInitKeys[i];
        if (propertyKey === "children") continue;

        propertyValue = _blueprint[propertyKey];
        const type = NODE_BLUEPRINT_PROPERTY_MAP[propertyKey]?.type;
        const event = type === "event" || (propertyKey.startsWith("on") && propertyKey in viewNode.node);
        if (typeof propertyValue === "function" && type !== "none" && !event &&
            !propertyKey.startsWith("_") && propertyKey !== "animations" && propertyKey !== "on") {
          bindProperty(viewNode, propertyKey, propertyValue, component.scopeData);
        } else {
          set_property_for_node(viewNode, propertyKey, propertyValue);
        }
      }

      if (!viewNode.virtual) {
        viewNode.setInDOM(true);
        if (_blueprint.children) {
          _this.createNode(_blueprint.children, component.scopeData, viewNode, null);
        }
      }

      return viewNode;
    } else {
      throw Error("blueprint should NOT be null");
    }
  },

  loadStyle(path) {
    if (path.indexOf("./") === 0) {
      path = path.replace("./", this.scope.uri.path);
    }
  },
};

export default View;

// DIL 2.0 L3 Host Action Registry.
// Separates UI intent expression (DIL) from privileged execution (Host):
//   DIL Button / L2 callback -> ActionRegistry.dispatch -> Schema Check -> Permission Check -> Host Execute -> Result.

export function createActionRegistry({
  confirmFn = null,
  onResult = null,
} = {}) {
  const actions = new Map();

  function register(name, spec) {
    if (!name || typeof spec?.execute !== "function") {
      throw new Error(`Invalid action registration: ${name}`);
    }
    actions.set(name, {
      name,
      permission: spec.permission || "confirm", // "auto" | "confirm" | "disabled"
      description: spec.description || name,
      validate: spec.validate || (() => true),
      execute: spec.execute,
    });
  }

  async function dispatch(name, params = null, ctx = {}) {
    const spec = actions.get(name);
    if (!spec) {
      return { ok: false, error: `未注册的宿主动作：${name}` };
    }
    const allowedList = ctx.capabilities?.actions;
    if (Array.isArray(allowedList) && !allowedList.includes(name) && !ctx.capabilities?.externalActions) {
      return { ok: false, error: `当前能力配置未启用动作：${name}` };
    }
    if (spec.permission === "disabled") {
      return { ok: false, error: `动作 ${name} 已被禁止` };
    }
    let validated = params;
    try {
      const check = spec.validate(params);
      if (check === false) return { ok: false, error: `动作 ${name} 参数校验失败` };
      if (check && typeof check === "object") validated = check;
    } catch (err) {
      return { ok: false, error: err?.message || `动作 ${name} 参数无效` };
    }

    if (spec.permission === "confirm") {
      const ask = confirmFn || ((msg) => (typeof window !== "undefined" && typeof window.confirm === "function" ? window.confirm(msg) : false));
      const ok = await ask(`是否允许界面执行操作「${spec.description}」？`);
      if (!ok) return { ok: false, cancelled: true, error: "用户已取消操作" };
    }

    try {
      const data = await spec.execute(validated, ctx);
      const result = { ok: true, data: data ?? null };
      onResult?.(name, result);
      return result;
    } catch (err) {
      const result = { ok: false, error: err?.message || "动作执行失败" };
      onResult?.(name, result);
      return result;
    }
  }

  // Built-in safe L3 host actions
  register("copyText", {
    permission: "auto",
    description: "复制文本到剪贴板",
    validate(params) {
      const text = typeof params === "string" ? params : params?.text;
      if (typeof text !== "string" || !text.length || text.length > 65536) return false;
      return { text };
    },
    async execute({ text }) {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return { copied: true, length: text.length };
      }
      throw new Error("剪贴板不可用");
    },
  });

  register("resetScope", {
    permission: "auto",
    description: "重置当前组件状态",
    validate(params) {
      const scopeId = typeof params === "string" ? params : params?.scopeId;
      return { scopeId: scopeId || null };
    },
    async execute({ scopeId }, ctx) {
      const target = scopeId || ctx.scopeId || "root";
      const ok = ctx.runtime?.resetScope?.(target, { inherit: !scopeId }) ?? false;
      return { reset: ok, scopeId: target };
    },
  });

  return {
    register,
    dispatch,
    has: (name) => actions.has(name),
    list: () => [...actions.keys()],
  };
}

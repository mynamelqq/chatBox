// Strict HTML subset. Tokenization never attaches source to an HTML parser.
// Keep incomplete children off the committed tree, even when the browser
// would implicitly close their tags.
export function check(condition) {
  if (!condition) throw Error("不支持的标记、属性或内容不完整");
}

function decode(text) {
  const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
  return text.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi, (raw, key) =>
    key.startsWith("#") ? String.fromCodePoint(Number(key.slice(1).replace(/^x/i, "0x"))) : entities[key] || raw);
}

const layoutContainers = new Set("main section article header footer aside div ul ol li dl table thead tbody tr".split(" "));
const appContainers = new Set([...layoutContainers, "html", "body", "nav", "form", "fieldset"]);

export function parse(source, limits, partial = false, appPreview = false) {
  check(new TextEncoder().encode(source).length <= limits.bytes && !source.includes("\0"));
  const root = { children: [] };
  const stack = [root];
  let count = 0;
  let pos = 0;
  const tag = /<(\/?)([a-zA-Z][\w-]*)/y;
  const attribute = /\s+([a-zA-Z][\w-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+)))?/y;
  const end = /\s*(\/?)>/y;
  while (pos < source.length) {
    check(++count <= limits.nodes);
    const parent = stack.at(-1);
    if (source.startsWith("<!--", pos)) {
      const stop = source.indexOf("-->", pos + 4);
      if (stop < 0) break;
      pos = stop + 3;
      continue;
    }
    if (source[pos] !== "<") {
      const next = source.indexOf("<", pos);
      if (next < 0 && partial) break;
      const value = source.slice(pos, next < 0 ? source.length : next);
      if (parent !== root || value.trim()) parent.children.push(decode(value));
      pos += value.length;
      continue;
    }
    tag.lastIndex = pos;
    const match = tag.exec(source);
    if (!match) break;
    const name = match[2].toLowerCase();
    let cursor = tag.lastIndex;
    const attrs = Object.create(null);
    if (!match[1]) {
      attribute.lastIndex = cursor;
      let attr;
      while ((attr = attribute.exec(source))) {
        const key = attr[1].toLowerCase();
        check(!(key in attrs) && Object.keys(attrs).length < 40);
        attrs[key] = decode(attr[2] ?? attr[3] ?? attr[4] ?? "");
        cursor = attribute.lastIndex;
      }
    }
    end.lastIndex = cursor;
    const close = end.exec(source);
    if (!close) break;
    pos = end.lastIndex;
    if (match[1]) {
      check(parent.name === name && !close[1]);
      stack.pop();
      stack.at(-1).children.push(parent);
      continue;
    }
    check(stack.length <= limits.depth);
    const node = { name, attrs, children: [] };
    if (["input", "br", "hr", "meta", "wbr", "img", "source", "link", "area", "base", "col", "embed", "track"].includes(name)) {
      parent.children.push(node);
      continue;
    }
    check(!close[1]);
    if (name === "style" || name === "script") {
      const terminator = new RegExp("</" + name + "\\s*>", "ig");
      terminator.lastIndex = pos;
      const stop = terminator.exec(source);
      if (!stop) { pos = cursor; break; }
      node.children.push(source.slice(pos, stop.index));
      pos = terminator.lastIndex;
      parent.children.push(node);
    } else stack.push(node);
  }
  if (!partial) check(pos === source.length && stack.length === 1);
  else {
    // Expose closed items in a nested grid before the outer report closes.
    // Only layout containers may remain open. Never complete a partial leaf.
    for (let i = stack.length - 1; i > 0; i--) {
      const container = stack[i];
      if (((appPreview ? appContainers : layoutContainers).has(container.name)) && container.children.some(child =>
          typeof child !== "string" || child.trim())) {
        stack[i-1].children.push(container);
      }
    }
  }
  return root.children;
}

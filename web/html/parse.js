// Strict HTML subset. Tokenization never attaches source to an HTML parser.
// Preview plain text as it arrives, but never infer attributes or raw code.
export function check(condition) {
  if (!condition) throw Error("不支持的标记、属性或内容不完整");
}

export class MarkupError extends Error {}

function decode(text) {
  const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
  return text.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi, (raw, key) =>
    key.startsWith("#") ? String.fromCodePoint(Number(key.slice(1).replace(/^x/i, "0x"))) : entities[key] || raw);
}

const layoutContainers = new Set("main section article header footer aside div ul ol li dl table thead tbody tr".split(" "));
const appContainers = new Set([...layoutContainers, "html", "body", "nav", "form", "fieldset", "app", "controls"]);
const textContainers = new Set("p span strong b em i small h1 h2 h3 h4 h5 h6 dt dd td th label figcaption blockquote code pre output".split(" "));

export function parse(source, limits, partial = false, appPreview = false, inlineSvg = false) {
  check(new TextEncoder().encode(source).length <= limits.bytes && !source.includes("\0"));
  const root = { children: [] };
  const stack = [root];
  let count = 0;
  let pos = 0;
  const tag = /<(\/?)([a-zA-Z][\w-]*)/y;
  const attribute = /\s+([a-zA-Z][\w-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+)))?/y;
  const end = /\s*(\/?)>/y;
  while (pos < source.length) {
    const parent = stack.at(-1);
    if (source.startsWith("<!--", pos)) {
      const stop = source.indexOf("-->", pos + 4);
      if (stop < 0) break;
      pos = stop + 3;
      continue;
    }
    if (source[pos] !== "<") {
      const next = source.indexOf("<", pos);
      const value = source.slice(pos, next < 0 ? source.length : next);
      if (next < 0 && partial) {
        if (parent !== root && !parent.svg) {
          check(++count <= limits.nodes);
          parent.children.push(decode(value.replace(/&(?:#x?[\da-f]*|[a-z]*)$/i,"")));
        }
        break;
      }
      if (parent !== root || value.trim()) {
        check(++count <= limits.nodes);
        parent.children.push(decode(value));
      }
      pos += value.length;
      continue;
    }
    tag.lastIndex = pos;
    const match = tag.exec(source);
    if (!match) break;
    const svg = inlineSvg && (parent.svg || match[2] === "svg" || match[2] === "diagram");
    const name = svg ? match[2] : match[2].toLowerCase();
    let cursor = tag.lastIndex;
    const attrs = Object.create(null);
    if (!match[1]) {
      attribute.lastIndex = cursor;
      let attr;
      while ((attr = attribute.exec(source))) {
        const key = svg ? attr[1] : attr[1].toLowerCase();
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
      // HTML5 permits omitting </body> immediately before </html> once inner tags are closed.
      if (inlineSvg && !close[1] && name === "html" && parent.name === "body" && stack.at(-2)?.name === "html") {
        stack.pop();
        stack.at(-1).children.push(parent);
      }
      if (inlineSvg && !svg && !close[1] && name === "param" && stack.at(-1).name !== "param") {
        continue;
      }
      const current = stack.at(-1);
      if (current.name !== name || close[1]) {
        const expected = current.name ? "，应先闭合 <" + current.name.slice(0,40) + ">" : "";
        throw new MarkupError("多余或错位的结束标签 </" + name.slice(0,40) + ">" + expected);
      }
      stack.pop();
      stack.at(-1).children.push(current);
      continue;
    }
    if (inlineSvg && !svg && name === "body" && parent.name === "head" && stack.at(-2)?.name === "html") {
      stack.pop();
      stack.at(-1).children.push(parent);
    }
    check(++count <= limits.nodes);
    check(stack.length <= limits.depth);
    const node = { name, attrs, children: [] };
    if (svg) {
      node.svg = true;
      if (close[1]) parent.children.push(node);
      else stack.push(node);
      continue;
    }
    if (["input", "br", "hr", "meta", "wbr", "img", "source", "link", "area", "base", "col", "embed", "track", "param"].includes(name)) {
      parent.children.push(node);
      continue;
    }
    if (inlineSvg && !svg && name === "action" && close[1]) {
      parent.children.push(node);
      continue;
    }
    if (close[1]) throw new MarkupError("请显式闭合 <" + name.slice(0,40) + ">，不能自闭合");
    if (name === "style" || name === "script") {
      const terminator = new RegExp("</" + name + "\\s*>", "ig");
      terminator.lastIndex = pos;
      const stop = terminator.exec(source);
      if (!stop) {
        if (!partial) throw new MarkupError("缺少 </" + name + ">");
        pos = cursor;
        break;
      }
      check(++count <= limits.nodes);
      node.children.push(source.slice(pos, stop.index));
      pos = terminator.lastIndex;
      parent.children.push(node);
    } else stack.push(node);
  }
  if (!partial) {
    if (pos !== source.length) throw new MarkupError("第 " + source.slice(0,pos).split("\n").length + " 行标记不完整或属性格式错误");
    if (stack.length !== 1) throw new MarkupError("缺少 </" + stack.at(-1).name.slice(0,40) + ">");
  }
  else {
    // Expose closed items in a nested grid before the outer report closes.
    // Only known containers with visible children can contribute a preview.
    for (let i = stack.length - 1; i > 0; i--) {
      const container = stack[i];
      if (!container.svg && (textContainers.has(container.name) ||
          (appPreview ? appContainers : layoutContainers).has(container.name)) && container.children.some(child =>
          typeof child !== "string" || child.trim())) {
        stack[i-1].children.push(container);
      }
    }
  }
  return root.children;
}

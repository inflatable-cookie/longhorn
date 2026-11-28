const escape = (value: string) => value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

/** Check declarations, not mentions in comments or string literals. */
export function hasRetainedDeclaration(tree: string, item: string): boolean {
  if (item.startsWith("./")) {
    try {
      const manifest: unknown = JSON.parse(tree);
      if (
        typeof manifest !== "object" ||
        manifest === null ||
        !("exports" in manifest) ||
        typeof manifest.exports !== "object" ||
        manifest.exports === null
      ) {
        return false;
      }
      const exports = Object.keys(manifest.exports);
      return item === "./<domain>/protocol"
        ? exports.some((key) => /^\.\/[^/]+\/protocol$/.test(key))
        : exports.includes(item);
    } catch {
      return false;
    }
  }
  if (item.endsWith("/")) {
    return tree.startsWith(item);
  }
  const source = withoutTestModules(
    tree.replaceAll(/"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " "),
  );
  const parts = item.split(/::|\./);
  const name = parts.at(-1)?.replace(/\*$/, "") ?? "";
  const suffix = item.endsWith("*") ? String.raw`\w*` : String.raw`\b`;
  const member = escape(name) + suffix;
  const declaration = new RegExp(
    `\\b(?:pub\\s+(?:async\\s+|const\\s+|unsafe\\s+)*|export\\s+(?:declare\\s+|abstract\\s+)?)(?:fn|struct|enum|trait|type|const|static|class|interface|function)\\s+${member}`,
  );
  if (parts.length === 1) {
    if (declaration.test(source)) {
      return true;
    }
    // Unqualified variants are meaningful only in a declared enum body.
    return blocks(source, /\bpub\s+enum\s+\w+[^{]*\{/g).some((body) =>
      new RegExp(`\\b${member}`).test(body),
    );
  }
  const owner = escape(parts[0] ?? "");
  const typeBlocks = blocks(
    source,
    new RegExp(`\\bpub\\s+(?:struct|enum)\\s+${owner}\\b[^\\{]*\\{`, "g"),
  );
  const implBlocks = blocks(
    source,
    new RegExp(`\\bimpl(?:<[^>{}]*>)?\\s+${owner}(?:<[^>{}]*>)?(?:\\s+where[^{}]*)?\\s*\\{`, "g"),
  );
  return (
    typeBlocks.some((body) => new RegExp(`\\b${member}\\s*(?:[:,({=]|$)`, "m").test(body)) ||
    implBlocks.some((body) => declaration.test(body))
  );
}

function blocks(source: string, pattern: RegExp): Array<string> {
  const found: Array<string> = [];
  for (const match of source.matchAll(pattern)) {
    const start = (match.index ?? 0) + match[0].length;
    let depth = 1;
    for (let index = start; index < source.length; index += 1) {
      if (source[index] === "{") {
        depth += 1;
      }
      if (source[index] === "}") {
        depth -= 1;
      }
      if (depth === 0) {
        found.push(source.slice(start, index));
        break;
      }
    }
  }
  return found;
}

export function checkHeldSelection(
  selection: string,
  rows: Array<RegExpMatchArray>,
): Array<string> {
  const sections = selection.split("## Held Surface");
  if (sections.length !== 2) {
    throw new Error("package-selection must contain exactly one Held Surface section");
  }
  const selectionParts = (sections[0] ?? "").split("## Add One System At A Time");
  if (selectionParts.length !== 2) {
    throw new Error("package-selection must contain exactly one Add One System At A Time section");
  }
  const selectableBlock = selectionParts[1] ?? "";
  const terms = rows.flatMap((row) => {
    const cell = row[5] ?? "";
    const found = [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? "");
    if (found.length === 0) {
      throw new Error(`held row has no excluded selection: ${row[1]}`);
    }
    return found;
  });
  for (const term of terms) {
    if (selectableBlock.includes(term)) {
      throw new Error(`held surface is presented as selectable: ${term}`);
    }
  }
  return terms;
}

function withoutTestModules(source: string): string {
  const pattern = /#\[cfg\(test\)\]\s*(?:pub\s+)?mod\s+\w+\s*\{/g;
  let result = "";
  let last = 0;
  for (const match of source.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start < last) {
      continue;
    }
    let depth = 1;
    let end = start + match[0].length;
    while (end < source.length && depth > 0) {
      if (source[end] === "{") {
        depth += 1;
      }
      if (source[end] === "}") {
        depth -= 1;
      }
      end += 1;
    }
    if (depth !== 0) {
      throw new Error("unclosed test module");
    }
    result += source.slice(last, start);
    last = end;
  }
  return result + source.slice(last);
}

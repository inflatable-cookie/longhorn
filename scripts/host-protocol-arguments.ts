import ts from "typescript";
import { readFileSync } from "node:fs";

type Arguments = { required: Array<string>; allowed: Array<string> };

function rustArguments(source: string): Map<string, Arguments> {
  const commands = new Map<string, Arguments>();
  const pattern =
    /#\[tauri::command([^\]]*)\]\s*(?:pub\s+)?(?:async\s+)?fn\s+(longhorn_\w+)(?:<[^\n]*>)?\s*\(([^)]*)\)/g;
  for (const match of source.matchAll(pattern)) {
    const [, attribute, name, parameters] = match;
    if (attribute === undefined || name === undefined || parameters === undefined) {
      throw new Error("invalid command signature");
    }
    if (attribute.trim() !== "") {
      throw new Error(`unsupported command attributes for ${name}`);
    }
    const required: Array<string> = [];
    const allowed: Array<string> = [];
    for (const parameter of parameters.split(/,(?![^<]*>)/)) {
      if (!parameter.trim()) {
        continue;
      }
      const parsed = /^\s*(\w+)\s*:\s*(.+?)\s*$/.exec(parameter);
      if (!parsed || !parsed[1] || !parsed[2]) {
        throw new Error(`unsupported parameter in ${name}: ${parameter}`);
      }
      const [, raw, type] = parsed;
      if (/^(?:State|WebviewWindow|Webview|Window|AppHandle)\s*</.test(type)) {
        continue;
      }
      const key = raw.replaceAll(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
      allowed.push(key);
      if (!/^Option\s*</.test(type)) {
        required.push(key);
      }
    }
    commands.set(name, { required, allowed });
  }
  return commands;
}

/** Compare literal command calls with Tauri's camel-cased argument names. */
export function verifyInvokeArguments(rustFiles: Array<string>, rendererFiles: Array<string>) {
  const rust = new Map<string, Arguments>();
  for (const file of rustFiles) {
    for (const [name, args] of rustArguments(readFileSync(file, "utf8"))) {
      rust.set(name, args);
    }
  }
  const constants = new Map<string, string>();
  const sources = rendererFiles.map((file) => {
    const text = readFileSync(file, "utf8");
    const code = file.endsWith(".svelte")
      ? [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
          .map((match) => match[1] ?? "")
          .join("\n")
      : text;
    return ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  });
  for (const source of sources) {
    const visit = (node: ts.Node) => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer &&
        ts.isStringLiteral(node.initializer) &&
        node.initializer.text.startsWith("longhorn_")
      ) {
        const prior = constants.get(node.name.text);
        if (prior !== undefined && prior !== node.initializer.text) {
          throw new Error(`ambiguous command constant ${node.name.text}`);
        }
        constants.set(node.name.text, node.initializer.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  const problems: Array<string> = [];
  const checked = new Set<string>();
  for (const source of sources) {
    // The transfer helper forwards a finite set of command constants through
    // one private method; bridge's commandFor switch returns a finite set too.
    const forwarded = new Set<string>();
    const bridgeCommands = new Set<string>();
    const collect = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.getText(source) === "#invoke"
      ) {
        const first = node.arguments[0];
        if (!first || !ts.isIdentifier(first) || !constants.has(first.text)) {
          throw new Error(`cannot resolve forwarded command in ${source.fileName}`);
        }
        forwarded.add(constants.get(first.text) ?? "");
      }
      if (ts.isFunctionDeclaration(node) && node.name?.text === "commandFor" && node.body) {
        const returns = (child: ts.Node) => {
          if (
            ts.isReturnStatement(child) &&
            child.expression &&
            ts.isIdentifier(child.expression)
          ) {
            const value = constants.get(child.expression.text);
            if (!value) {
              throw new Error(`cannot resolve bridge command in ${source.fileName}`);
            }
            bridgeCommands.add(value);
          }
          ts.forEachChild(child, returns);
        };
        returns(node.body);
      }
      ts.forEachChild(node, collect);
    };
    collect(source);
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ["invoke", "invokeWithProgress"].includes(node.expression.name.text)
      ) {
        const [command, object] = node.arguments;
        const name =
          command &&
          (ts.isStringLiteral(command)
            ? command.text
            : ts.isIdentifier(command)
              ? constants.get(command.text)
              : undefined);
        let names = name ? [name] : [];
        if (
          !name &&
          command &&
          ts.isIdentifier(command) &&
          command.text === "command" &&
          forwarded.size
        ) {
          names = [...forwarded];
        }
        if (
          !name &&
          command &&
          ts.isCallExpression(command) &&
          ts.isIdentifier(command.expression) &&
          command.expression.text === "commandFor"
        ) {
          names = [...bridgeCommands];
        }
        if (
          command &&
          ts.isCallExpression(command) &&
          ts.isIdentifier(command.expression) &&
          command.expression.text === "commandFor" &&
          !names.length
        ) {
          throw new Error("commandFor has no resolvable commands");
        }
        for (const resolved of names) {
          const spec = rust.get(resolved);
          if (!spec) {
            continue;
          } // Consumer-implemented seam.
          checked.add(resolved);
          if (!object || !ts.isObjectLiteralExpression(object)) {
            throw new Error(`cannot inspect invoke arguments for ${resolved}`);
          }
          const keys = object.properties.map((property) => {
            if (
              (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
              (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
            ) {
              return property.name.text;
            }
            throw new Error(`cannot inspect invoke argument in ${resolved}`);
          });
          if (node.expression.name.text === "invokeWithProgress") {
            keys.push("onProgress");
          }
          const missing = spec.required.filter((key) => !keys.includes(key));
          const extra = keys.filter((key) => !spec.allowed.includes(key));
          if (missing.length || extra.length) {
            problems.push(
              `${resolved}: missing [${missing.join(", ")}], unexpected [${extra.join(", ")}]`,
            );
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { problems, checked };
}

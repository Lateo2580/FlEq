import { createHash } from "node:crypto";
import * as ts from "typescript6";
import { expect, it } from "vitest";

const WIRE = "reconstruction/contracts/p4-display-wire.types.ts";
const ROOTS = ["DisplayWireSnapshot", "WireDetailRequest", "WireDetailResponse"];
// 落ちたら、main と比べて下の決まりで版の字を上げるかを決め、どちらでも SHAPE を落ちた時の Received の値に替える（P4-WV-AC01）。
const RULE = "前からある欄の有無・型・意味のどれか 1 つでも変わる配送では、版の字を上げる。欄を足すだけで、古い画面の今ある判定を変えないなら上げない";
const SHAPE = "2dcb3ccacc86500002f21d4cf6f90715ab9eb07dab9b61ee3b9baf8b3b56d5af";

// ROOTS から参照で届く type と interface の字を、注と、語の間の空白を除いて集める（引用符の中の空白は型の一部なので残す）。別名の import は、指す先が替わると形も替わるので、組で足す。typeof・enum・class を通って届く形は入らない（P4-WV-AC03 (11)）。
function shapeOf(): string {
  const program = ts.createProgram([WIRE], { strict: true, types: [] });
  const checker = program.getTypeChecker();
  const printer = ts.createPrinter({ removeComments: true });
  const found = new Map<ts.Node, string>(), aliases = new Set<string>();
  const visit = (node: ts.Node): void => {
    const symbol = ts.isIdentifier(node) ? checker.getSymbolAtLocation(node) : undefined;
    const target = symbol != null && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    if (symbol != null && target != null && symbol.name !== target.name) aliases.add(`${symbol.name} -> ${target.name}`);
    for (const item of target?.declarations ?? []) {
      const file = item.getSourceFile();
      if (found.has(item) || !(ts.isTypeAliasDeclaration(item) || ts.isInterfaceDeclaration(item)) || program.isSourceFileDefaultLibrary(file)) continue;
      found.set(item, printer.printNode(ts.EmitHint.Unspecified, item, file).replace(/("(?:[^"\\]|\\.)*")|\s+/g, (_, quoted?: string) => quoted ?? " "));
      visit(item);
    }
    ts.forEachChild(node, visit);
  };
  const roots = program.getSourceFile(WIRE)?.statements.filter((node) => (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) && ROOTS.includes(node.name.text)) ?? [];
  if (roots.length !== ROOTS.length) throw new Error(`起点の型が ${WIRE} に ${roots.length} 個しか無い。ROOTS を直す`);
  roots.forEach((node) => visit(node));
  return createHash("sha256").update([...found.values(), ...aliases].sort().join("\n")).digest("hex");
}

// 契約境界 P4-WV-T01: 画面へ送る値の型が、版の字を最後に見直した時と同じ。
it("P4-WV-T01 contract boundary: the shape sent to the screen is the one the wire version was last reviewed for", () => {
  expect(shapeOf(), `画面へ送る値の型が変わった。${RULE}`).toBe(SHAPE);
});

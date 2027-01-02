import { createHash } from "node:crypto";
import { basename } from "node:path";
import * as ts from "typescript6";
import { expect, it } from "vitest";

const WIRE = "reconstruction/contracts/p4-display-wire.types.ts";
const ROOTS = ["DisplayWireSnapshot", "WireDetailRequest", "WireDetailResponse"];
// 落ちたら、main と比べて下の決まりで版の字を上げるかを決め、どちらでも SHAPE を落ちた時の Received の値に替える（P4-WV-AC01）。
const RULE = "前からある欄の有無・型・意味のどれか 1 つでも変わる配送では、版の字を上げる。欄を足すだけで、古い画面の今ある判定を変えないなら上げない";
const SHAPE = "ef9f7b7f64559802e3a7bfd47b9a677ea226e5a704748f6351069ec9ab68668c";

type Shape = ts.TypeAliasDeclaration | ts.InterfaceDeclaration;
const isShape = (node: ts.Node): node is Shape => ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node);

// ROOTS から参照で届く type と interface を、「file#名前」と、中の語の並びで集める。型を指す名前は、指す先の「file#名前」に替える
// （別名や file の付け替えで指す先が替われば、字が同じでも形が替わる）。語で比べるので、注と語の間の空白は入らない。
// typeof・enum・class を通って届く形は入らない（P4-WV-AC03 (11)）。
function shapeOf(): string {
  const program = ts.createProgram([WIRE], { strict: true, types: [] });
  const checker = program.getTypeChecker();
  const found = new Map<ts.Node, string>();
  const idOf = (item: Shape): string => `${basename(item.getSourceFile().fileName)}#${item.name.text}`;
  const wordsOf = (node: ts.Node): string[] => {
    const symbol = ts.isIdentifier(node) ? checker.getSymbolAtLocation(node) : undefined;
    const target = symbol != null && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const items = (target?.declarations ?? []).filter(isShape).filter((item) => !program.isSourceFileDefaultLibrary(item.getSourceFile()));
    if (items.length > 0) { items.forEach(collect); return items.map(idOf); }
    const children = node.getChildren().filter((child) => !ts.isJSDoc(child));
    return children.length === 0 ? [node.getText()] : children.flatMap(wordsOf);
  };
  function collect(item: Shape): void {
    if (found.has(item)) return;
    found.set(item, ""); // 自分を指す型で回り続けないように、先に置く
    found.set(item, JSON.stringify([idOf(item), wordsOf(item)]));
  }
  const roots = [...(program.getSourceFile(WIRE)?.statements ?? [])].filter(isShape).filter((node) => ROOTS.includes(node.name.text));
  if (roots.length !== ROOTS.length) throw new Error(`起点の型が ${WIRE} に ${roots.length} 個しか無い。ROOTS を直す`);
  roots.forEach(collect);
  return createHash("sha256").update([...found.values()].sort().join("\n")).digest("hex");
}

// 契約境界 P4-WV-T01: 画面へ送る値の型が、版の字を最後に見直した時と同じ。
it("P4-WV-T01 contract boundary: the shape sent to the screen is the one the wire version was last reviewed for", () => {
  expect(shapeOf(), `画面へ送る値の型が変わった。${RULE}`).toBe(SHAPE);
});

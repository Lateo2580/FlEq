import { Buffer } from "node:buffer";
import { readFileSync, readdirSync } from "node:fs";
import { deflateSync, gunzipSync, unzipSync } from "node:zlib";
import { XMLValidator } from "fast-xml-parser";
import { afterEach, expect, it, vi } from "vitest";
import type { Operation, OperationSourceEvidence, XmlNode } from "../../contracts/p1-parser-boundary.types";
import { ingestXmlData } from "../../src/ingress/ingress";
import { decodeMaterial, familyFor, parserLimits } from "../../src/decode-material/decode-material";
import { leafValues } from "../../src/decode-material/xml-read";
import { resolveOperation } from "../../src/contracts-revision/operation";
import manifest from "../../tools/corpus/manifest.json";
import { classifyCorpus, envelope, measure } from "./evidence.mjs";

vi.mock("node:zlib", async (original) => {
  const z = await original<typeof import("node:zlib")>();
  return { ...z, gunzipSync: vi.fn(z.gunzipSync), unzipSync: vi.fn(z.unzipSync) };
});
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });
const api = { ingestXmlData, decodeMaterial, familyFor, leafValues };
const context = { inputId: "test", inputSequence: 1, receivedAt: 0, origin: "replay" as const };
const base = "<Report><Control><Status>通常</Status></Control><Head><EventID>001</EventID><Serial>02</Serial></Head><Body/></Report>";
function ingress(body: string | Uint8Array, kind: "replay" | "rest" = "replay") {
  const bytes = typeof body === "string" ? Buffer.from(body) : body;
  // P3-REC-AC05: REST の入力は一覧の item の head.test・control.status・id を持つ（replay は今の形）。
  return ingestXmlData(kind === "rest" ? { ...context, kind, headType: "VPWS50", body: bytes, headTest: false, controlStatus: "通常", dmdataId: "test" }
    : { ...context, kind, headType: "VPWS50", body: bytes });
}
// P3-WL2-T03: 木を作ったかは parseTimes.endedMs で読む（受理で値、事前拒否で null）。
function parseTimes(): { startedMs: number | null; endedMs: number | null } { return { startedMs: null, endedMs: null }; }
function decode(body: string | Uint8Array, times = parseTimes()) {
  const entered = ingress(body);
  return entered.kind === "accepted" ? decodeMaterial(entered.item, times) : entered;
}
function ws(frame: Uint8Array) { return ingestXmlData({ ...context, kind: "ws", frame }); }
function wsDecode(body: Uint8Array, times = parseTimes()) {
  const entered = ws(envelope(body));
  return entered.kind === "accepted" ? decodeMaterial(entered.item, times) : entered;
}
function sizedXml(size: number) {
  // Insert padding inside Body, before the closing Report.
  const xml = base.replace("<Body/>", "<Body><!----></Body>");
  return xml.replace("<!---->", `<!--${"x".repeat(size - Buffer.byteLength(xml))}-->`);
}

it("P1-T01 corpusHistory / AC01: independently compares every XML and the explicit rejected fragment", () => {
  const rows = classifyCorpus(api);
  // 台帳の XML の行の数。断るのは、そのうちの断片 1 本だけ（P4-CU-AC05）
  const xmlRows = manifest.fixtures.filter(f => f.path.endsWith(".xml")).length;
  expect(rows).toHaveLength(xmlRows);
  expect(rows.filter(r => r.difference != null)).toEqual([]);
  expect(rows.filter(r => r.actual.kind === "decoded")).toHaveLength(xmlRows - 1);
  const rejectedRows = classifyCorpus({ ...api, decodeMaterial: () => ({ kind: "rejected", diagnostic: { reason: "xmlInvalid" } }) });
  expect(rejectedRows.filter(r => r.difference != null)).toHaveLength(xmlRows - 1);
});

it("P1-T02 acceptance / AC02-04: spies count decode, expansion and full parse, including pre-rejection", () => {
  const validate = vi.spyOn(XMLValidator, "validate");
  const frame = envelope(Buffer.from(base));
  const entered = ws(frame);
  expect(entered.kind).toBe("accepted");
  if (entered.kind !== "accepted") throw Error("ingress");
  const from = vi.spyOn(Buffer, "from");
  const times = parseTimes();
  const result = decodeMaterial(entered.item, times);
  expect(result.kind).toBe("decoded");
  // Buffer.from のどのオーバーロードを spy が拾うかで引数タプル長が変わるので、呼び出し記録は位置で読む
  expect(from.mock.calls.filter((args: readonly unknown[]) => args[1] === "base64")).toHaveLength(1);
  expect(gunzipSync).toHaveBeenCalledTimes(1);
  expect(unzipSync).toHaveBeenCalledTimes(0);
  expect(times.endedMs).not.toBeNull();
  expect(validate).toHaveBeenCalledTimes(1);
  const zip = ws(envelope(Buffer.from(base), "VPWS50", { compression: "zip", body: deflateSync(Buffer.from(base)).toString("base64") }));
  if (zip.kind !== "accepted") throw Error("ingress");
  expect(decodeMaterial(zip.item).kind).toBe("decoded");
  expect(unzipSync).toHaveBeenCalledTimes(1);
  expect(gunzipSync).toHaveBeenCalledTimes(1);
  expect(ws(Buffer.alloc(parserLimits.inputBytes + 1))).toMatchObject({ kind: "rejected", diagnostic: { reason: "inputTooLarge" } });
  validate.mockClear();
  const limited = parseTimes();
  expect(decode(base.replace("<Body/>", `<Body>${"<n>".repeat(parserLimits.depth)}${"</n>".repeat(parserLimits.depth)}</Body>`), limited)).toMatchObject({ kind: "rejected", diagnostic: { reason: "xmlLimitExceeded" } });
  expect(limited.endedMs).toBeNull();
  expect(validate).not.toHaveBeenCalled();
});

it("P1-T03 acceptance / AC05-08: corpus special values and lossless raw metadata", () => {
  const result = decode(readFileSync("test/fixtures/synthetic_phase4a_VXSE53_special.xml"));
  expect(result.kind).toBe("decoded");
  if (result.kind !== "decoded") throw Error("decode");
  expect([...leafValues(result.material).values()]).toEqual(expect.arrayContaining([
    { kind: "number", value: 4, raw: "４" }, { kind: "empty", raw: " 　" }, { kind: "range", bound: "lower", value: 5, raw: "" },
  ]));
  const overflow = `${"9".repeat(400)}以上`;
  const extra = decode(base.replace("<Body/>", `<Body><n a="007">0</n><n>不明</n><n>3以下</n><n> keep </n><n>${overflow}</n></Body>`));
  if (extra.kind !== "decoded") throw Error("decode");
  expect(extra.material).toMatchObject({ eventIdRaw: "001", serialRaw: "02" });
  expect([...leafValues(extra.material).values()]).toEqual(expect.arrayContaining([
    { kind: "number", value: 0, raw: "0" }, { kind: "unknown", raw: "不明" }, { kind: "range", bound: "upper", value: 3, raw: "3以下" }, { kind: "text", value: " keep ", raw: " keep " },
    // 桁あふれの境界は range にせず text に落とす（保存の JSON で Infinity が null になるのを防ぐ）。
    { kind: "text", value: overflow, raw: overflow },
  ]));
  expect(JSON.stringify(extra.material.xml)).toContain('"name":"a","value":"007"');
  const absent = decode(base.replace("<EventID>001</EventID>", ""));
  if (absent.kind !== "decoded") throw Error("decode");
  expect(absent.material.eventIdRaw).toBe("");
});

it("P1-T04 contractBoundary / AC09,R12: checks every source import", async () => {
  function files(dir: string): string[] { return readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(`${dir}/${e.name}`) : [`${dir}/${e.name}`]); }
  const source = files("reconstruction/src").filter(p => p.endsWith(".ts")).map(p => readFileSync(p, "utf8")).join("\n");
  expect(source).not.toMatch(/(?:from|import\()\s*["'][^"']*(?:\.\.\/\.\.\/\.\.\/src|engine|ui)[/"']/);
});

it("P1-T05 contractBoundary / AC10: below/exact/over bytes and structure; no full parse on excess", () => {
  for (const delta of [-1, 0, 1]) {
    const size = parserLimits.inputBytes + delta;
    const raw = Buffer.from(sizedXml(size));
    expect(raw.length).toBe(size);
    for (const kind of ["rest", "replay"] as const) {
      const times = parseTimes();
      const entered = ingress(raw, kind);
      const result = entered.kind === "accepted" ? decodeMaterial(entered.item, times) : entered;
      expect(result.kind).toBe(delta > 0 ? "rejected" : "decoded");
      expect(times.endedMs != null).toBe(delta <= 0);
    }
    const tiny = envelope(Buffer.from(base));
    const frame = Buffer.concat([tiny, Buffer.alloc(size - tiny.length, 32)]);
    const json = vi.spyOn(JSON, "parse");
    const entered = ws(frame);
    expect(json).toHaveBeenCalledTimes(delta > 0 ? 0 : 1);
    json.mockRestore();
    expect(entered.kind).toBe(delta > 0 ? "rejected" : "accepted");
    if (entered.kind === "accepted") expect(decodeMaterial(entered.item).kind).toBe("decoded");
    const expandedTimes = parseTimes();
    const expanded = wsDecode(Buffer.from(sizedXml(parserLimits.expandedBytes + delta)), expandedTimes);
    expect(expanded.kind).toBe(delta > 0 ? "rejected" : "decoded");
    if (delta > 0) expect(expanded).toMatchObject({ diagnostic: { reason: "expandedBodyTooLarge" } });
    expect(expandedTimes.endedMs != null).toBe(delta <= 0);
  }
  const nodeBase = 8; // Report, Control, Status, Head, EventID, Serial, Body plus n container.
  const generators: Array<[number, (n: number) => string]> = [
    [320000, n => base.replace("<Body/>", `<Body><n>${"<x/>".repeat(n - nodeBase)}</n></Body>`)],
    [24, n => base.replace("<Body/>", `<Body>${"<n>".repeat(n - 2)}${"</n>".repeat(n - 2)}</Body>`)],
    [16, n => base.replace("<Body/>", `<Body ${Array.from({ length: n }, (_, i) => `a${i}=">"`).join(" ")}/>`)],
    [256, n => base.replace("<Body/>", `<Body a="${"x\n".repeat(Math.floor(n / 2))}${n % 2 ? "x" : ""}"/>`)],
    [16384, n => base.replace("<Body/>", `<Body>${"x".repeat(Math.floor(n / 2))}<!--split-->${"x".repeat(Math.ceil(n / 2))}</Body>`)],
  ];
  for (const [limit, generate] of generators) for (const delta of [-1, 0, 1]) {
    const times = parseTimes();
    const result = decode(generate(limit + delta), times);
    expect(result.kind, `${limit}/${delta}`).toBe(delta > 0 ? "rejected" : "decoded");
    if (delta > 0) expect(result).toMatchObject({ diagnostic: { reason: "xmlLimitExceeded" } });
    expect(times.endedMs != null).toBe(delta <= 0);
  }
  const large = decodeMaterial({ ...context, dmdataId: null, headType: "VPWS50", encoding: "base64", compression: null, encodedBody: Buffer.alloc(8388608, 65), encodedByteLength: 8388608, headTest: { kind: "notProvided" }, envelopeStatus: { kind: "notProvided" } });
  expect(large.kind).toBe("rejected");
});

it("P1-T06 contractBoundary / AC11-13,15: all values/presences, B03 origins, and unobserved sources", () => {
  const absent = { kind: "notProvided" as const };
  const special = [absent, { kind: "missing" as const }, { kind: "invalid" as const, observed: "toString" }];
  const heads: OperationSourceEvidence<boolean>[] = [{ kind: "provided", value: false }, { kind: "provided", value: true }, ...special];
  const statuses: OperationSourceEvidence<Operation>[] = (["normal", "training", "test"] as const).map(value => ({ kind: "provided", value }));
  statuses.push(...special);
  for (const headTest of heads) for (const controlStatus of statuses) for (const envelopeStatus of statuses) {
    const e = { headTest, controlStatus, envelopeStatus };
    const all = Object.values(e);
    const real = [controlStatus, envelopeStatus].flatMap(s => s.kind === "provided" ? [s.value] : []);
    const reason = all.some(s => s.kind === "missing") ? "operationMissing" : all.some(s => s.kind === "invalid") ? "operationInvalid"
      : real.length === 0 ? "operationAmbiguous" : new Set(real).size > 1 || (headTest.kind === "provided" && headTest.value !== (real[0] !== "normal")) ? "operationMismatch" : null;
    const result = resolveOperation(e);
    expect(result).toMatchObject(reason == null ? { kind: "resolved", operation: real[0] } : { kind: "rejected", reason });
  }
  for (const origin of ["live", "recovery", "replay"] as const) {
    const entered = origin === "live" ? ingestXmlData({ ...context, origin, kind: "ws", frame: envelope(Buffer.from(base)) }) : origin === "recovery"
      ? ingestXmlData({ ...context, origin, kind: "rest", body: Buffer.from(base), headType: "VPWS50", headTest: false, controlStatus: "通常", dmdataId: "test" })
      : ingestXmlData({ ...context, origin, kind: "replay", body: Buffer.from(base), headType: "VPWS50" });
    if (entered.kind !== "accepted") throw Error("ingress");
    expect(entered.item.headTest.kind).toBe(origin === "replay" ? "notProvided" : "provided");
    expect(decodeMaterial(entered.item)).toMatchObject({ kind: "decoded", material: { origin, operation: "normal" } });
  }
  for (const value of ["toString", "__proto__", "constructor"]) {
    expect(decode(base.replace("通常", value))).toMatchObject({ kind: "rejected", diagnostic: { reason: "operationInvalid" } });
    const entered = ws(envelope(Buffer.from(base), "VPWS50", { xmlReport: { control: { status: value } } }));
    if (entered.kind !== "accepted") throw Error("ingress");
    expect(decodeMaterial(entered.item)).toMatchObject({ diagnostic: { reason: "operationInvalid" } });
  }
  for (const format of ["json", "a/n", "binary", null]) expect(ws(envelope(Buffer.from(base), "VPWS50", { format }))).toMatchObject({ kind: "rejected", diagnostic: { reason: "formatUnsupported" } });
  for (const body of [base.replace("<Body/>", "<Body><x></y></Body>"), sizedXml(10485761)]) {
    const result = wsDecode(Buffer.from(body));
    if (result.kind !== "rejected") throw Error("unexpected acceptance");
    expect(result.diagnostic.operation).toEqual({ kind: "undetermined", sources: { headTest: { kind: "provided", value: false }, envelopeStatus: { kind: "provided", value: "normal" } } });
  }
  const broken = ws(envelope(Buffer.from(base), "VPWS50", { body: Buffer.from("broken gzip").toString("base64") }));
  if (broken.kind !== "accepted") throw Error("ingress");
  expect(decodeMaterial(broken.item)).toMatchObject({ kind: "rejected", diagnostic: { reason: "expandedBodyInvalid", operation: { kind: "undetermined" } } });
});

it("P1-T07 acceptance / AC14: actual input/result transfer and null stage reasons", async () => {
  for (const [file, type] of [["15_18_01_250630_VPWS50", "VPWS50"], ["81_09_01_260605_VPWP50", "VPWP50"], ["synthetic_phase4a_VXSE53_special", "VXSE53"]]) {
    const frame = envelope(readFileSync(`test/fixtures/${file}.xml`), type);
    const record = await measure({ ...context, inputId: file, kind: "ws", frame }, file, api);
    expect(Object.values(record.marks).every(v => typeof v === "number" && Number.isFinite(v) && v >= 0)).toBe(true);
    expect(record.unexecutedReasons).toEqual({});
    expect(record.transfer.inputBytes).toBeGreaterThan(500);
    expect(record.transfer.resultInputId).toBe(file);
    expect(record.transfer.resultNodes).toBe(record.nodes);
    if (type === "VPWS50") expect(record.nodes).toBe(155247);
  }
  const raw = await measure({ ...context, kind: "replay", headType: "VPWS50", body: Buffer.from(base) }, "raw", api);
  for (const key of ["ingressJsonMs", "base64DecodeMs", "decompressionMs"]) { expect(raw.marks[key]).toBeNull(); expect(raw.unexecutedReasons[key]).toBeTruthy(); }
});

it("A / AC05-07,10: references have identical semantic values and expanded character limits", () => {
  for (const reference of ["&#65;", "&#x41;", "&#x1F600;", "&amp;", "&lt;", "&gt;", "&apos;", "&quot;"]) {
    const character = reference === "&#65;" || reference === "&#x41;" ? "A" : reference === "&#x1F600;" ? "😀" : ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&apos;": "'", "&quot;": '"' })[reference]!;
    for (const attribute of [false, true]) for (const delta of [0, 1]) {
      const limit = attribute ? 256 : 16384;
      const value = reference.repeat(limit + delta);
      const times = parseTimes();
      const result = decode(base.replace("<Body/>", attribute ? `<Body a="${value}"/>` : `<Body>${value}</Body>`), times);
      expect(result.kind).toBe(delta === 0 ? "decoded" : "rejected");
      expect(times.endedMs != null).toBe(delta === 0);
      if (result.kind === "decoded") {
        const body = result.material.xml.children.find(n => n.kind === "element" && n.name === "Body");
        if (body?.kind !== "element") throw Error("Body");
        expect(attribute ? body.attributes[0].value : body.children.map(n => n.kind === "text" ? n.value : "").join("")).toBe(character.repeat(limit));
      } else expect(result.diagnostic.reason).toBe("xmlLimitExceeded");
    }
  }
  const semantic = decode(base.replace("通常", "&#36890;&#x5E38;").replace("<Body/>", "<Body><n>&#52;</n><n>&amp;#65;</n><n><![CDATA[&#65;&bogus;]]></n></Body>"));
  if (semantic.kind !== "decoded") throw Error("references");
  expect(semantic.material.operation).toBe("normal");
  expect([...leafValues(semantic.material).values()]).toEqual(expect.arrayContaining([{ kind: "number", value: 4, raw: "4" }, { kind: "text", value: "&#65;", raw: "&#65;" }, { kind: "text", value: "&#65;&bogus;", raw: "&#65;&bogus;" }]));
});

it("B / AC15: undeclared entities and non-XML character references reject before full parse", () => {
  for (const value of ["&bogus;", "&#0;", "&#xD800;", "&#xDFFF;", "&#x110000;", "&#xFFFF;", "&#x1;", "&AMP;", "&#x;", "&amp", "\u0000"]) {
    for (const body of [`<Body>${value}</Body>`, `<Body a="${value}"/>`]) {
      const times = parseTimes();
      const result = decode(base.replace("<Body/>", body), times);
      expect(result).toMatchObject({ kind: "rejected", diagnostic: { reason: "xmlInvalid", operation: { kind: "undetermined" } } });
      expect(times.endedMs).toBeNull();
    }
  }
});

it("C / AC10,12: explicit transport metadata, unchanged body bytes and rejected fake headers", () => {
  for (const [field, reason, invalid] of [["encoding", "encodingUnsupported", ["binary", "toString", null]], ["compression", "compressionUnsupported", ["brotli", "__proto__", false]]] as const) {
    for (const value of invalid) expect(ws(envelope(Buffer.from(base), "VPWS50", { [field]: value }))).toMatchObject({ kind: "rejected", diagnostic: { reason } });
  }
  for (const prefix of ["UN\n", "UX\n"]) expect(decode(prefix + base)).toMatchObject({ kind: "rejected", diagnostic: { reason: "xmlInvalid" } });
  for (const kind of ["rest", "replay"] as const) {
    const entered = ingress(base, kind);
    if (entered.kind !== "accepted") throw Error("ingress");
    expect(entered.item).toMatchObject({ encoding: "utf-8", compression: null, encodedByteLength: Buffer.byteLength(base) });
    expect(entered.item.encodedBody).toEqual(Buffer.from(base));
  }
  const entered = ws(envelope(Buffer.from(base), "VPWS50", { encoding: "utf-8", compression: null, body: base }));
  if (entered.kind !== "accepted") throw Error("ingress");
  expect(entered.item).toMatchObject({ encoding: "utf-8", compression: null, encodedByteLength: Buffer.byteLength(base) });
  expect(entered.item.encodedBody).toEqual(Buffer.from(base));
  expect(decodeMaterial(entered.item).kind).toBe("decoded");
});

it("D / AC06: UTF-8 BOM is accepted and does not enter the XML tree", () => {
  const plain = decode(base);
  if (plain.kind !== "decoded") throw Error("decode");
  for (const kind of ["rest", "replay"] as const) {
    const entered = ingress(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(base)]), kind);
    if (entered.kind !== "accepted") throw Error("ingress");
    const result = decodeMaterial(entered.item);
    if (result.kind !== "decoded") throw Error("BOM");
    expect(result.material.xml).toEqual(plain.material.xml);
    expect(result.material.expandedByteLength).toBe(Buffer.byteLength(base) + 3);
  }
});

// P3-WL1-T02: 文字数えを Array.from から配列なしの数え方へ替えたので、.length（UTF-16 の数）との取り違えを境界で止める。
it("P3-WL1-T02 contractBoundary / P3-WL1-AC02: raw non-BMP, CDATA non-BMP and CRLF text count code points at below/exact/over", () => {
  const cases: Array<[string, number, (n: number) => string, (n: number) => string, boolean]> = [
    ["text", 16384, n => `<Body>${"😀".repeat(n)}</Body>`, n => "😀".repeat(n), false],
    // & を含む text は置換の後に数える（AC02 の近道でない側）。
    ["reference", 16384, n => `<Body>${"&#x1F600;".repeat(n)}</Body>`, n => "😀".repeat(n), false],
    ["attribute", 256, n => `<Body a="${"😀".repeat(n)}"/>`, n => "😀".repeat(n), true],
    ["cdata", 16384, n => `<Body><![CDATA[${"😀".repeat(n)}]]></Body>`, n => "😀".repeat(n), false],
    // \r\n は 2 文字と数え、parser の正規化で LF になる。
    ["crlf", 16384, n => `<Body>${"\r\n".repeat(Math.floor(n / 2))}${n % 2 ? "x" : ""}</Body>`, n => `${"\n".repeat(Math.floor(n / 2))}${n % 2 ? "x" : ""}`, false],
  ];
  for (const [label, limit, body, value, attribute] of cases) for (const delta of [-1, 0, 1]) {
    const times = parseTimes();
    const result = decode(base.replace("<Body/>", body(limit + delta)), times);
    expect(result.kind, `${label}/${delta}`).toBe(delta > 0 ? "rejected" : "decoded");
    expect(times.endedMs != null, `${label}/${delta}`).toBe(delta <= 0);
    if (result.kind === "rejected") { expect(result.diagnostic.reason).toBe("xmlLimitExceeded"); continue; }
    const node = result.material.xml.children.find(n => n.kind === "element" && n.name === "Body");
    if (node?.kind !== "element") throw Error("Body");
    expect(attribute ? node.attributes[0].value : node.children.map(n => n.kind === "text" ? n.value : "").join(""), `${label}/${delta}`)
      .toBe(value(limit + delta));
  }
});

// P3-WL2-T02: corpus に無い構文の結果を表で示す（P4-DP-AC01・AC03）。木は Report の子を [名前, 属性, 子]（text は文字列）の形で、sort・trim・繋ぎ直しなしに比べる。
// ended は木を作り終えたか（組立てより前か途中で断れば false）。(イ)〜(ヘ) の行は P4-DECODE-PATH-001 で期待を改めた物で、分けは P4-DP-AC03。
// (イ) 処理命令の要素が木から消える (ロ) 名前が書かれた字のまま残る (ハ) 名前だけで断っていた報を受ける (ニ) 処理命令の中身で断っていた報を受ける
// (ホ) 受けていた報を断る (ヘ) 断る理由が変わる。
type Shape = string | [string, [string, string][], Shape[]];
const shapeOf = (node: XmlNode): Shape => node.kind === "text" ? node.value
  : [node.name, node.attributes.map((attribute): [string, string] => [attribute.name, attribute.value]), node.children.map(shapeOf)];
const R2 = (body: string, status = "通常") => `<Report><Control><Status>${status}</Status></Control><Head><EventID>001</EventID></Head>${body}</Report>`;
const H: Shape[] = [["Control", [], [["Status", [], ["通常"]]]], ["Head", [], [["EventID", [], ["001"]]]]];
const B = (children: Shape[], attributes: [string, string][] = []): Shape[] => [...H, ["Body", attributes, children]];
const hide = (payload: string, quote = '"') => `<?p a=${quote}?> <!--${quote}?>${payload}-->`;
type Expected = Shape[] | { reason: string; ended: boolean };
const boundaryRows: Array<[string, string, Expected]> = [
  // CDATA は、中の字をそのまま 1 つの text にする（空でも 1 つ。前後の字とはつなげない）。
  ["cdataMixed", R2("<Body><![CDATA[a&b]]c<!--d\r\ne\rf]]></Body>"), B(["a&b]]c<!--d\ne\nf"])],
  ["cdataEmpty", R2("<Body><![CDATA[]]></Body>"), B([""])],
  ["cdataAdjacent", R2("<Body><![CDATA[a]]><![CDATA[b]]></Body>"), B(["a", "b"])],
  ["textCommentText", R2("<Body>a<!--c-->b</Body>"), B(["ab"])],
  ["nestedCommentOpen", R2("<Body>a<!--x<!--y-->b</Body>"), B(["ab"])],
  ["textCommentCdataText", R2("<Body>a<!--c-->b<![CDATA[d]]>e<!--f-->g</Body>"), B(["ab", "d", "eg"])],
  ["crAndCrlf", R2('<Body a="x\ry\r\nz">p\rq\r\nr</Body>'), B(["p\nq\nr"], [["a", "x\ny\nz"]])],
  ["crOnly", R2("<Body>\r</Body>"), B(["\n"])],
  ["characterReference13", R2('<Body a="&#13;">&#13;</Body>'), B(["\r"], [["a", "\r"]])],
  ["attributeTabNewline", R2('<Body a="x\ty\nz"/>'), B([], [["a", "x\ty\nz"]])],
  ["tabInTag", R2('<Body\ta="1"\t/>'), B([], [["a", "1"]])],
  ["closeWithSpace", R2("<Body></Body >"), B([])],
  ["multibyte", R2('<本文 属性="値">日本語😀</本文>'), [...H, ["本文", [["属性", "値"]], ["日本語😀"]]]],
  ["references", R2('<Body a="&#0065;&#x1F600;&amp;">&#00065;&#x1F600;&lt;&gt;&quot;&apos;</Body>'), B(["A😀<>\"'"], [["a", "A😀&"]])],
  ["attributeQuotes", R2(`<Body a = 'x"y' b="a>b<c"/>`), B([], [["a", 'x"y'], ["b", "a>b<c"]])],
  ["attributeCase", R2('<Body a="1" A="2"/>'), B([], [["a", "1"], ["A", "2"]])],
  ["prefixedNames", R2('<jmx:Body xmlns:jmx="urn:x" jmx:a="1"/>'), [...H, ["jmx:Body", [["xmlns:jmx", "urn:x"], ["jmx:a", "1"]], []]]],
  ["emptyForms", R2("<Body><A/><A /><A></A></Body>"), B([["A", [], []], ["A", [], []], ["A", [], []]])],
  ["whitespaceText", R2("<Body> \n\t </Body>"), B([" \n\t "])],
  ["longCommentAndPi", R2(`<Body><!--${"x".repeat(200_000)}--><?p ${"y".repeat(70_000)}?></Body>`), B([])], // (イ) 長い処理命令も注釈も木に残らない
  ["textAtLimit", R2(`<Body>${"x".repeat(16_384)}</Body>`), B(["x".repeat(16_384)])],
  ["secondReportSelf", `${R2("<Body/>")}<Report/>`, B([])],
  ["leadingOtherRoot", `<X/>tail${R2("<Body/>")}`, B([])],
  ["textWithCdataEnd", R2("<Body>a]]>b</Body>"), B(["a]]>b"])],
  // XML 宣言とコメントは読み飛ばす。単引用符の宣言は気象庁の見本 VPRN50（73_03_01）の形。
  ["outsideDeclarationComment", `<?xml version="1.0" encoding="UTF-8" standalone="no" ?><!--c-->${R2("<Body/>")}<!--d-->`, B([])],
  ["declarationTab", `<?xml\tversion="1.0"?>${R2("<Body/>")}`, B([])],
  ["declarationSingleQuote", `<?xml version='1.0'?>${R2("<Body/>")}`, B([])],
  ["outsideDeclarationPiComment", `<?xml version="1.0" encoding="UTF-8"?><!--c--><?p a="1"?>${R2("<Body/>")}<!--d--><?q?>`, B([])],
  ["outsidePiBogus", `<?p a="&bogus;"?>${R2("<Body/>")}`, B([])],
  ["innerXmlDeclaration", R2('<Body><?xml version="1.0"?></Body>'), B([])], // (イ) 要素の中の XML 宣言も処理命令と同じ
  ["innerPi", R2(`<Body>a<?p?>b<?q a="1" b='2'?></Body>`), B(["ab"])], // (イ) 前後の字が、注釈と同じく 1 つにつながる
  ["piInHead", "<Report><Control><Status>通常</Status></Control><Head><EventID>001<?p?></EventID></Head><Body/></Report>", B([])], // (イ) EventID の値の途中の処理命令は、値を分けない
  // 名前は \s（U+FEFF を含む）の前で切り、残りは値の無い属性として捨てる。
  ["bomInName", R2("<Body><A﻿B/></Body>"), B([["A", [], []]])],
  // Codex の反例（fast-xml-parser 5.12.1 の総合レビュー）: VXSE53 の Magnitude に ext<U+FEFF>type="Mw" を足す。validator は U+FEFF を名前の一部として通す。
  ["bomInAttributeName", R2('<Body><jmx_eb:Magnitude type="Mj" ext﻿type="Mw" description="Ｍ４．５">4.5</jmx_eb:Magnitude></Body>'), { reason: "xmlInvalid", ended: false }], // (ホ) 属性の並びの U+FEFF は、名前の切り方が 2 通りある
  // JavaScript の決まった名前（P4-DP-AC01 (3)）。
  ["dangerousNames", R2('<Body><toString hasOwnProperty="1" valueOf="2">x</toString><__defineGetter__/><__defineSetter__/><__lookupGetter__/><__lookupSetter__/></Body>'), B([["toString", [["hasOwnProperty", "1"], ["valueOf", "2"]], ["x"]], ["__defineGetter__", [], []], ["__defineSetter__", [], []], ["__lookupGetter__", [], []], ["__lookupSetter__", [], []]])], // (ロ) 改名しない
  // (ロ) 前の 7 つは "__" を付けて改名されていた (ハ) 後の 3 つは報ごと断っていた。どれも書かれた字のまま木に入る。
  ...(["hasOwnProperty", "toString", "valueOf", "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__", "__proto__", "constructor", "prototype"])
    .flatMap((name): Array<[string, string, Expected]> => [
      [`nameElement:${name}`, R2(`<Body><${name}/></Body>`), B([[name, [], []]])],
      [`nameAttribute:${name}`, R2(`<Body ${name}="1"/>`), B([], [[name, "1"]])]]),
  ["piTabsCodex", "<Report><Control><Status>通常</Status></Control><Head/><Body><?p '='\t''?></Body></Report>", [H[0], ["Head", [], []], ["Body", [], []]]], // (イ) 引用符の外のタブがあっても、引用符が閉じていれば読み飛ばす
  ["renameCollision", R2('<Body toString="1" __toString="2"/>'), B([], [["toString", "1"], ["__toString", "2"]])], // (ロ) 改名しないので、2 つの属性が 1 つにまとまらない
  ["renameCollisionReversed", R2('<Body __toString="2" toString="1"/>'), B([], [["__toString", "2"], ["toString", "1"]])], // (ロ) 同じく。順は書かれた順
  // 閉じタグは名前を見ずに 1 段戻るので、</A/> の後の Body は最上位（Report の外）へ出る。
  ["overPopOne", "<Report><Control><Status>通常</Status></Control></A/><Body/></Report>", [H[0]]],
  ["duplicateAttribute", R2('<Body a="1" a="2"/>'), { reason: "xmlInvalid", ended: false }],
  ["valuelessAttribute", R2("<Body a/>"), { reason: "xmlInvalid", ended: false }],
  ["unquotedAttribute", R2("<Body a=1/>"), { reason: "xmlInvalid", ended: false }],
  ["mismatchedClose", R2("<Body><x></y></Body>"), { reason: "xmlInvalid", ended: false }],
  ["truncated", R2("<Body/>").slice(0, -5), { reason: "xmlInvalid", ended: false }],
  ["outsideText", `x${R2("<Body/>")}`, { reason: "xmlInvalid", ended: false }],
  ["doctype", `<!DOCTYPE Report>${R2("<Body/>")}`, { reason: "xmlInvalid", ended: false }],
  ["secondReportPair", `${R2("<Body/>")}<Report></Report>`, { reason: "xmlInvalid", ended: false }],
  ["noReportRoot", "<Foo/>", { reason: "xmlInvalid", ended: true }],
  ["prefixedRoot", "<jmx:Report/>", { reason: "xmlInvalid", ended: true }],
  // 終わりが 2 通りに読める処理命令（P4-DP-AC01 (1)）。
  ["piQuoteInStatus", '<Report><Control><Status>通<?p a="?>"?>常</Status></Control><Head/><Body/></Report>', { reason: "xmlInvalid", ended: false }], // (ホ) 最初の ?> で二重引用符が開いたまま
  ["piQuoteSingle", "<Report><Control><Status>通<?p a='?>'?>常</Status></Control><Head/><Body/></Report>", { reason: "xmlInvalid", ended: false }], // (ホ) 最初の ?> で単引用符が開いたまま
  ["piQuoteWithTag", R2('<Body><?p a="?> <A/> "?></Body>'), { reason: "xmlInvalid", ended: false }], // (ホ) 引用符の中の <A/> が、木に入るか読めるかで 2 通り
  ["emptyPi", "<Report><Control><Status>通常</Status></Control><Head/><Body><?><?p?></Body></Report>", { reason: "xmlInvalid", ended: false }], // (ホ) <?> は、そこで終わるか次の ?> までかの 2 通り
  ["emptyPiOutside", "<?><?p?><Report><Control><Status>通常</Status></Control><Head/><Body/></Report>", { reason: "xmlInvalid", ended: false }], // (ホ) Report の外の <?> も同じ
  ["hiddenDoctype", R2(`<Body>${hide("<!DOCTYPE Report>")}</Body>`), { reason: "xmlInvalid", ended: false }], // (ホ) 引用符が開いたまま。後ろは注釈か DOCTYPE かの 2 通り
  ["hiddenInternalDtd", R2(`<Body>${hide("<!DOCTYPE Report [<!ELEMENT Report ANY>]>")}</Body>`), { reason: "xmlInvalid", ended: false }], // (ホ) 同じく、注釈か内部 DTD か
  ["hiddenTextKey", R2(`<Body>${hide("<#text/>")}</Body>`), { reason: "xmlInvalid", ended: false }], // (ホ) 同じく、注釈か要素 #text か
  ["hiddenCdataKey", R2(`<Body>${hide("<#cdata/>")}</Body>`), { reason: "xmlInvalid", ended: false }], // (ホ) 同じく、注釈か要素 #cdata か
  ["hiddenAttributeKey", R2(`<Body>${hide("<:@/>")}</Body>`), { reason: "xmlInvalid", ended: false }], // (ホ) 同じく、注釈か要素 :@ か
  ["hiddenXmlRootName", R2(`<Body>${hide("<!xml>before<A/>after</!xml>")}</Body>`), { reason: "xmlInvalid", ended: false }], // (ホ) 同じく、注釈か要素 !xml か
  ["hiddenDiscardedSubtree", R2(`<Body>${hide('<:@><A a="&bogus;"/></:@>')}</Body>`), { reason: "xmlInvalid", ended: false }], // (ホ) 同じく、注釈か要素 :@ とその中か
  ["postOperationPi", '<Report><Control><Status>xxx</Status></Control><Head/><Body><?p a="?>"?></Body></Report>', { reason: "xmlInvalid", ended: false }], // (ヘ) 引用符が開いたままなので、運用区分を見る前に断る
  ["piBogusEntity", R2('<Body><?p a="&bogus;"?></Body>'), B([])], // (ニ) 処理命令の中の字は読まないので、不正な実体があっても受ける
  ["piUnclosedQuote", R2('<Body><?p a="?></Body>'), { reason: "xmlInvalid", ended: false }],
  ["piCritical", R2('<Body><?p constructor="x"?></Body>'), B([])], // (ニ) 処理命令の中の constructor も読まない
  ["piCriticalOutside", `<?p constructor="x"?>${R2("<Body/>")}`, B([])], // (ニ) Report の外でも同じ
  ["criticalElement", R2("<Body><constructor/></Body>"), B([["constructor", [], []]])], // (ハ) 知らない名前の要素として受ける
  ["criticalAttribute", R2('<Body prototype="1"/>'), B([], [["prototype", "1"]])], // (ハ) 知らない名前の属性として受ける
  ["criticalElementOutside", `<constructor/>${R2("<Body/>")}`, B([])], // (ハ) Report の外の要素は、名前によらず木に入らない
  ["criticalAttributeOutside", `<X __proto__="1"/>${R2("<Body/>")}`, B([])], // (ハ) Report の外の属性も同じ
  ["criticalLaterElement", `${R2("<Body/>")}<prototype/>`, B([])], // (ハ) Report の後の要素も同じ
  ["bomCritical", R2("<Body><A﻿constructor/></Body>"), B([["A", [], []]])], // (ハ) 名前は U+FEFF の前で切れ、残りの constructor は値の無い属性として捨てる
  // 2 つ閉じすぎても最上位に留まり、Body は Report の外へ出る（作者裁定 2026-12-08 11:00）。
  ["overPopThenElement", "<Report><Control><Status>通常</Status></Control></A/></B/><Body/></Report>", [H[0]]],
];

it("P3-WL2-T02 contractBoundary / P4-DP-AC01,AC03: corpus に無い構文の木・断る理由・木を作り終えたか", () => {
  for (const [label, xml, expected] of boundaryRows) {
    const times = parseTimes();
    const result = decode(xml, times);
    // soft: 落ちた行を全部出す（どの分けの行が落ちたかで、何を壊したかが分かる）。
    expect.soft(result.kind === "decoded" ? result.material.xml.children.map(shapeOf) : { reason: result.diagnostic.reason, ended: times.endedMs != null }, label).toEqual(expected);
  }
});

// P3-XTC-T02 contractBoundary / P3-XTC-AC01,AC03: 木の値は変えずに、空白だけの text の node と空の配列を凍結して共有する（D-XTC-SHARE。
// E05-P の山は実質 J1 で、読み手は木を書き換えない）。期待の literal は baseOid の dist で同じ入力から取った値。
it("P3-XTC-T02 contractBoundary / P3-XTC-AC01,AC03: 木の値は同じで、共有する node と配列は凍結され、要素は共有されない", () => {
  const xml = '<Report>\n  <Control><Status>通常</Status></Control>\n  <Head>\n    <EventID>001</EventID>\n    <Serial>02</Serial>\n  </Head>\n  <Body a="1" b="2">\n    <Item/>\n    <Item k="v">x</Item>\n    <Item/>\n  </Body>\n</Report>';
  const result = decode(xml);
  if (result.kind !== "decoded") throw Error(result.kind);
  const root = result.material.xml;
  expect(root).toEqual(JSON.parse('{"kind":"element","name":"Report","attributes":[],"children":[{"kind":"text","value":"\\n  "},{"kind":"element","name":"Control","attributes":[],"children":[{"kind":"element","name":"Status","attributes":[],"children":[{"kind":"text","value":"通常"}]}]},{"kind":"text","value":"\\n  "},{"kind":"element","name":"Head","attributes":[],"children":[{"kind":"text","value":"\\n    "},{"kind":"element","name":"EventID","attributes":[],"children":[{"kind":"text","value":"001"}]},{"kind":"text","value":"\\n    "},{"kind":"element","name":"Serial","attributes":[],"children":[{"kind":"text","value":"02"}]},{"kind":"text","value":"\\n  "}]},{"kind":"text","value":"\\n  "},{"kind":"element","name":"Body","attributes":[{"name":"a","value":"1"},{"name":"b","value":"2"}],"children":[{"kind":"text","value":"\\n    "},{"kind":"element","name":"Item","attributes":[],"children":[]},{"kind":"text","value":"\\n    "},{"kind":"element","name":"Item","attributes":[{"name":"k","value":"v"}],"children":[{"kind":"text","value":"x"}]},{"kind":"text","value":"\\n    "},{"kind":"element","name":"Item","attributes":[],"children":[]},{"kind":"text","value":"\\n  "}]},{"kind":"text","value":"\\n"}]}'));
  const elements = new Set<unknown>();
  let blanks = 0;
  let empties = 0;
  const walk = (node: XmlNode): void => {
    if (node.kind === "text") {
      if (/^[ \t\r\n]+$/.test(node.value)) { blanks++; expect(Object.isFrozen(node)).toBe(true); expect(() => { (node as { value: string }).value = "x"; }).toThrow(TypeError); }
      return;
    }
    expect(elements.has(node), node.name).toBe(false);
    elements.add(node);
    for (const list of [node.attributes, node.children]) {
      if (list.length > 0) continue;
      empties++;
      expect(Object.isFrozen(list)).toBe(true);
      expect(() => { (list as unknown[]).push({}); }).toThrow(TypeError);
    }
    node.children.forEach(walk);
  };
  walk(root);
  expect(blanks).toBeGreaterThan(0);
  expect(empties).toBeGreaterThan(0);
});

it("P3-DNL-T01 regression / P3-DNL-AC02: 「以」と長い数字の欄で、数値の欄の読みが欄の長さに線形", () => {
  // 台帳 131: 旧の正規表現は「以」＋数字 16,384 字で約 9 分（同期なので testTimeout では止まらない）。
  const result = decode(base.replace("<Body/>", `<Body><n>以${"1".repeat(16_383)}</n></Body>`));
  if (result.kind !== "decoded") throw Error(result.kind);
  const started = performance.now();
  const values = leafValues(result.material);
  expect([performance.now() - started < 200, [...values.values()].at(-1)?.kind]).toEqual([true, "text"]);
});

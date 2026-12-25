import { Buffer } from "node:buffer";
import { gunzipSync, unzipSync } from "node:zlib";
import { XMLValidator } from "fast-xml-parser";

import type {
  DecodedMaterial,
  MaterialValue,
  Operation,
  OperationEvidence,
  OperationSourceEvidence,
  ParserDiagnostic,
  ParserMailboxItem,
  ParserMailboxResult,
  ProcessingMarks,
  XmlAttribute,
  XmlElement,
  XmlNode,
  XmlText,
} from "../../contracts/p1-parser-boundary.types";
import { resolveOperation } from "../contracts-revision/operation";
import { boundedString } from "../runtime/runtime-diagnostic";

const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 10 * 1024 * 1024;
const limits = { nodes: 320_000, depth: 24, attributes: 16, attributeValue: 256, text: 16_384 } as const;

type MutableMarks = { ingressJsonMs: number | null; base64DecodeMs: number | null; decompressionMs: number | null; fullXmlParseMs: number | null; metadataSpecialValueMs: number | null; domainExtractionMs: number | null; workerTransferMs: number | null };

function marks(): MutableMarks {
  return { ingressJsonMs: null, base64DecodeMs: null, decompressionMs: null, fullXmlParseMs: null, metadataSpecialValueMs: null, domainExtractionMs: null, workerTransferMs: null };
}

function now(): number {
  return performance.now();
}

function finiteDuration(started: number): number {
  return Math.max(0, performance.now() - started);
}

function undetermined(item: ParserMailboxItem): ParserDiagnostic["operation"] {
  return { kind: "undetermined", sources: { headTest: item.headTest, envelopeStatus: item.envelopeStatus } };
}

function rejected(item: ParserMailboxItem, reason: string, expandedByteLength: number | null, operation = undetermined(item),
  expandedText?: string): ParserMailboxResult {
  const diagnostic = { inputId: item.inputId, reason, operation, encodedByteLength: item.encodedByteLength, expandedByteLength,
    ...expandedText == null ? {} : { expandedText } };
  return { kind: "rejected", diagnostic };
}

function strictBase64(value: Uint8Array): Uint8Array | null {
  const text = Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("utf8").replace(/[\r\n\t ]/g, "");
  if (text.length === 0 || text.length % 4 !== 0) return null;
  const decoded = Buffer.from(text, "base64");
  return decoded.toString("base64") === text ? decoded : null;
}

function bodyBytes(item: ParserMailboxItem, current: MutableMarks): Uint8Array | null {
  if (item.encoding === "utf-8") return item.encodedBody;
  const started = now();
  const decoded = strictBase64(item.encodedBody);
  current.base64DecodeMs = finiteDuration(started);
  return decoded;
}

function expanded(input: Uint8Array, current: MutableMarks, compression: ParserMailboxItem["compression"]): Uint8Array {
  const started = now();
  const output = compression === "gzip"
    ? gunzipSync(input, { maxOutputLength: MAX_EXPANDED_BYTES })
    : compression === "zip"
      ? unzipSync(input, { maxOutputLength: MAX_EXPANDED_BYTES })
      : input;
  current.decompressionMs = input === output ? null : finiteDuration(started);
  return output;
}

const ENTITIES = new Map([["amp", "&"], ["lt", "<"], ["gt", ">"], ["apos", "'"], ["quot", '"']]);

// Shared by the bounded scan and tree conversion so limits count the same semantic characters.
// & の無い text が大半なので、置換の正規表現を走らせずにそのまま返す（P3-WL1-AC02）。
function xmlValue(raw: string): string {
  if (!raw.includes("&")) return raw;
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|apos|quot);|&/g, (_match, reference: string | undefined) => {
    if (reference == null) throw new Error("xmlInvalid");
    if (reference[0] !== "#") return ENTITIES.get(reference)!;
    const point = reference[1] === "x" ? Number.parseInt(reference.slice(2), 16) : Number(reference.slice(1));
    if (!(point === 9 || point === 10 || point === 13 || (point >= 0x20 && point <= 0xd7ff) || (point >= 0xe000 && point <= 0xfffd) || (point >= 0x10000 && point <= 0x10ffff))) throw new Error("xmlInvalid");
    return String.fromCodePoint(point);
  });
}

// Array.from(text).length と同じ数（サロゲートペアは 1、孤立サロゲートも 1）を、配列を作らずに数える（P3-WL1-AC02）。
function codePointLength(text: string): number {
  let count = text.length;
  for (let index = 0; index < text.length - 1; index++) {
    const unit = text.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) { count--; index++; }
    }
  }
  return count;
}

function withinXmlLimits(xml: string): boolean {
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u.test(xml)) throw new Error("xmlInvalid");
  let nodes = 0;
  const stack: number[] = [];
  let index = 0;
  const textLength = (text: string) => codePointLength(xmlValue(text));
  const addText = (text: string, cdata = false) => {
    if (stack.length === 0) return;
    stack[stack.length - 1] += cdata ? codePointLength(text) : textLength(text);
    if (stack[stack.length - 1] > limits.text) throw new Error("xmlLimitExceeded");
  };
  while (index < xml.length) {
    if (xml[index] !== "<") {
      const end = xml.indexOf("<", index);
      addText(xml.slice(index, end < 0 ? xml.length : end));
      index = end < 0 ? xml.length : end;
      continue;
    }
    if (xml.startsWith("<!--", index) || xml.startsWith("<?", index) || xml.startsWith("<![CDATA[", index)) {
      const cdata = xml.startsWith("<![CDATA[", index);
      const ending = cdata ? "]]>" : xml.startsWith("<!--", index) ? "-->" : "?>";
      const start = index + (cdata ? 9 : ending === "-->" ? 4 : 2);
      const end = xml.indexOf(ending, start);
      if (end < 0) throw new Error("xmlInvalid");
      if (cdata) addText(xml.slice(start, end), true);
      index = end + ending.length;
      continue;
    }
    if (xml.startsWith("<!", index)) throw new Error("xmlInvalid"); // No DTD/entity expansion.
    let end = index + 1;
    let quote = "";
    let attributeStart = 0;
    let attributeCount = 0;
    for (; end < xml.length; end += 1) {
      const ch = xml[end];
      if (quote !== "") {
        if (ch === quote) {
          if (textLength(xml.slice(attributeStart, end)) > limits.attributeValue) throw new Error("xmlLimitExceeded");
          quote = "";
        }
      } else if (ch === '"' || ch === "'") {
        quote = ch;
        attributeStart = end + 1;
        if (++attributeCount > limits.attributes) throw new Error("xmlLimitExceeded");
      } else if (ch === ">") break;
    }
    if (end === xml.length) throw new Error("xmlInvalid");
    if (xml[index + 1] === "/") stack.pop();
    else {
      if (++nodes > limits.nodes || stack.length + 1 > limits.depth) throw new Error("xmlLimitExceeded");
      if (xml[end - 1] !== "/") stack.push(0);
    }
    index = end + 1;
  }
  return true;
}
// FXP 5.5.8 の attrsRegx の形。名前と = の後の空白だけ XML の 4 字にし、後ろの枝で引用符の外のほかの \s を拾う。
const ATTRIBUTE = /([^\s=]+)[ \t\n\r]*(=[ \t\n\r]*(['"])([\s\S]*?)\3)?|[^\S \t\n\r]/g;
const WHITESPACE = /\s/;

// validator が通した属性の文字列は「XML の空白・名前・=・引用符の値」の並びで、名前は重複しない。引用符の外のほかの \s（U+FEFF など）は断る（P4-DP-AC01 (5)）。
// validator はそれを名前の一部とし、ここは \s で切るので、受けると type="Mj" ext<U+FEFF>type="Mw" が同じ名前の属性 2 つになる。値は Report の部分木でだけ展開する。
function attributeList(source: string, expand: boolean, intern: (name: string) => string): readonly XmlAttribute[] {
  const list: XmlAttribute[] = [];
  ATTRIBUTE.lastIndex = 0;
  for (let match = ATTRIBUTE.exec(source); match != null; match = ATTRIBUTE.exec(source)) {
    if (match[1] == null) throw new Error("xmlInvalid");
    const value: string | undefined = match[4];
    if (expand && value !== undefined) list.push({ name: intern(match[1]), value: xmlValue(value) });
  }
  return list.length === 0 ? EMPTY_NODES : list.slice();
}

// 木の共有と詰め方（作者裁定 D-XTC-SHARE）。E05-P の山は実質 J1（GC 待ち）で、最大の VPWS50 は木だけで約 70MiB が生きる。読み手は木を
// 書き換えないので、空の配列と空白だけの text の node は凍結して共有する（書き換えは例外になり、共有先を黙って壊さない）。
// 無いと、配列の余白・空配列・同じ名前と "\n" の node が node ごとに別 object で残り、山の大部分が残る。要素は共有しない（Map の key に使う）。
const EMPTY_NODES: readonly never[] = Object.freeze([]);
const NEWLINE_TEXT: XmlText = Object.freeze({ kind: "text", value: "\n" });
const BLANK = /^[ \t\r\n]+$/;
// 閉じるまで children を伸ばす作業中の要素（閉じるときに要素数ちょうどの配列へ置き換える）。
type Building = { kind: "element"; name: string; attributes: readonly XmlAttribute[]; children: readonly XmlNode[] };

// 引用符の中を飛ばして > を探す。
function quotedEnd(xml: string, from: number): number {
  let quote = 0;
  for (let index = from; index < xml.length; index++) {
    const code = xml.charCodeAt(index);
    if (quote !== 0) { if (code === quote) quote = 0; }
    else if (code === 34 || code === 39) quote = code;
    else if (code === 62) return index;
  }
  return -1;
}

// 木を XmlNode で直接、1 回だけ組み立てる（P4-DP-AC01）。limits と XMLValidator を通った文字列だけを受ける前提。組み立てられない形は投げ、呼び手が
// xmlInvalid で断る。閉じタグは最初の > で終わるので、limits が属性の値として飛ばした字（閉じタグの属性の中）がここへ届くことがあり、終わりの無い形も断る。
function buildTree(input: string): XmlElement | null {
  // 改行を LF に揃える。\r の無い文書は写しを作らない（P3-WL2-AC05）。
  const xml = input.includes("\r") ? input.replace(/\r\n?/g, "\n") : input;
  // "top" は最上位、"outside" は Report の部分木の外の要素（木に作らない）、配列は Report の部分木の要素の子。
  // 閉じタグは名前を見ずに 1 段戻り、閉じすぎは最上位に留まる（P4-DP-AC01 (4)、作者の 2026-12-08 の答え）。
  const parents: Array<XmlNode[] | "top" | "outside"> = [];
  let current: XmlNode[] | "top" | "outside" = "top";
  let root: XmlElement | null = null;
  // 閉じるまで children を伸ばす要素の棚（parents と同じ段で積み降ろす）。Report の外の要素は null。
  let owner: Building | null = null;
  const owners: Array<Building | null> = [];
  let opened: Building | null = null;
  // decode 1 回の間だけの表。入力をまたいで持たない（P3-XTC-RES-02）。
  const names = new Map<string, string>();
  const blanks = new Map<string, XmlText>();
  const intern = (name: string): string => {
    const known = names.get(name);
    if (known !== undefined) return known;
    names.set(name, name);
    return name;
  };
  const textNode = (value: string): XmlText => {
    if (value === "\n") return NEWLINE_TEXT;
    if (!BLANK.test(value)) return { kind: "text", value };
    let node = blanks.get(value);
    if (node === undefined) { node = Object.freeze({ kind: "text", value }); blanks.set(value, node); }
    return node;
  };
  // text はコメントと処理命令をまたいで繋がり、タグと CDATA で区切られる。空の text は保存しない。
  let text = "";
  const saveText = (): void => {
    if (text !== "" && Array.isArray(current)) current.push(textNode(xmlValue(text)));
    text = "";
  };
  // 最上位で最初の "Report" を root にする。ほかの最上位の要素とその中は木に作らない。
  const open = (name: string, attributes: string, selfClosing: boolean): XmlNode[] | "outside" => {
    const inside = Array.isArray(current) || (current === "top" && root == null && name === "Report");
    const list = attributeList(attributes, inside, intern);
    opened = null;
    if (!inside) return "outside";
    const children: XmlNode[] = [];
    // 空要素（/>）は伸ばす配列を使わないので、最初から共有の空の配列にする。
    const node: Building = { kind: "element", name, attributes: list, children: selfClosing ? EMPTY_NODES : children };
    if (Array.isArray(current)) current.push(node); else root = node;
    opened = node;
    return children;
  };
  let index = 0;
  while (index < xml.length) {
    const lt = xml.indexOf("<", index);
    if (lt < 0) break;
    if (lt > index) text += xml.slice(index, lt);
    const next = xml.charCodeAt(lt + 1);
    if (next === 47 /* / */) {
      const end = xml.indexOf(">", lt);
      if (end < 0) throw new Error("xmlInvalid");
      saveText();
      if (owner != null && Array.isArray(current)) owner.children = current.length === 0 ? EMPTY_NODES : current.slice();
      current = parents.pop() ?? "top";
      owner = owners.pop() ?? null;
      index = end + 1;
    } else if (next === 63 /* ? */) {
      // XML 宣言と処理命令は読み飛ばす。終わりは limits・validator と同じ最初の ?>。そこで引用符が開いたままの形と <?> は、終わりが 2 通りに
      // 読めるので断る（P4-DP-AC01 (1)。どちらかを選ぶと、取消の InfoType の字が増えるか消えるかして、取消が警報になりうる）。
      const end = xml.indexOf("?>", lt + 2);
      if (end < 0 || xml[lt + 2] === ">" || /["']/.test(xml.slice(lt + 2, end).replace(/"[^"]*"|'[^']*'/g, ""))) throw new Error("xmlInvalid");
      index = end + 2;
    } else if (xml.startsWith("!--", lt + 1)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end < 0) throw new Error("xmlInvalid");
      index = end + 3;
    } else if (xml.startsWith("![CDATA[", lt + 1)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (end < 0) throw new Error("xmlInvalid");
      saveText();
      if (Array.isArray(current)) current.push(textNode(xml.slice(lt + 9, end)));
      index = end + 3;
    } else if (next === 33 /* ! */) {
      throw new Error("xmlInvalid");
    } else {
      const end = quotedEnd(xml, lt + 1);
      if (end < 0) throw new Error("xmlInvalid");
      const selfClosing = xml.charCodeAt(end - 1) === 47;
      const body = xml.slice(lt + 1, selfClosing ? end - 1 : end);
      const separator = body.search(WHITESPACE);
      const name = intern(separator < 0 ? body : body.slice(0, separator));
      saveText();
      if (selfClosing) open(name, separator < 0 ? "" : body.slice(separator + 1), true);
      else {
        // 閉じすぎの陰の要素は limits の深さで数えられないので、ここでも入れ子を限る（P4-DP-AC01 (6)）。
        if (parents.length > 100) throw new Error("xmlInvalid");
        const children = open(name, separator < 0 ? "" : body.slice(separator + 1), false);
        parents.push(current);
        owners.push(owner);
        current = children;
        owner = opened;
      }
      index = end + 1;
    }
  }
  return root;
}

function child(element: XmlElement, name: string): XmlElement | null {
  return element.children.find((node): node is XmlElement => node.kind === "element" && node.name === name) ?? null;
}

function directText(element: XmlElement | null): string | null {
  if (element == null) return null;
  return element.children.filter((node): node is Extract<XmlNode, { kind: "text" }> => node.kind === "text").map((node) => node.value).join("");
}

function childText(element: XmlElement | null, name: string): string | null {
  return directText(element == null ? null : child(element, name));
}

function normalizeStatus(raw: string | null): OperationSourceEvidence<Operation> {
  if (raw == null || raw === "") return { kind: "missing" };
  const status = new Map<string, Operation>([["通常", "normal"], ["訓練", "training"], ["試験", "test"], ["normal", "normal"], ["training", "training"], ["test", "test"]]).get(raw);
  return status == null ? { kind: "invalid", observed: raw } : { kind: "provided", value: status };
}

// 旧の /([+-]?(?:\d+(?:\.\d+)?|\.\d+)).*(以上|超|未満|以下)/ と全ての入力で同じ結果を、欄の長さに線形で返す（台帳 131、
// P3-DECODE-NUMBER-LINEAR-001）。旧は語の頭の字（以・超・未）が行にあって数字の後ろに語が無いと、文字数の 3 乗に近い時間になった。
// 旧の `.` は行の終わりの字を越えず、貪欲な `.*` は行の最後の語まで伸びるので、旧の一致は「最後の語より前に数字がある最初の行の最初の数字」。
function boundedNumber(text: string): { number: string; lower: boolean } | null {
  for (const line of text.split(/[\n\r\u2028\u2029]/)) {
    const at = Math.max(line.lastIndexOf("以上"), line.lastIndexOf("超"), line.lastIndexOf("未満"), line.lastIndexOf("以下"));
    const number = at < 0 ? null : /[+-]?(?:\d+(?:\.\d+)?|\.\d+)/.exec(line.slice(0, at));
    if (number != null) return { number: number[0], lower: line.startsWith("以上", at) || line.startsWith("超", at) };
  }
  return null;
}

function materialValue(raw: string, condition = ""): MaterialValue {
  const normalized = raw.normalize("NFKC").trim();
  const match = boundedNumber(condition.normalize("NFKC") || normalized);
  // 有限でない境界（桁あふれ）は range にしない。保存の JSON で null になり、どの unit の decode も受けられなくなる。
  if (match != null && Number.isFinite(Number(match.number))) {
    return { kind: "range", bound: match.lower ? "lower" : "upper", value: Number(match.number), raw };
  }
  if (/不明|未定|NaN|なし/.test(condition || normalized)) return { kind: "unknown", raw };
  if (normalized === "") return { kind: "empty", raw };
  const number = Number(normalized);
  if (Number.isFinite(number)) return { kind: "number", value: number, raw };
  return { kind: "text", value: raw, raw };
}

function familyFor(headType: string): string {
  if (headType === "VXSE43") return "eew.warning";
  if (headType === "VXSE44" || headType === "VXSE45") return "eew.forecast";
  if (/^(VF|VZVO)/.test(headType)) return "telegram.volcano";
  if (/^(VTSE|VXSE|VYSE|VZSE)/.test(headType)) return "telegram.earthquake";
  return "telegram.weather";
}

// parseTimes は測定の時だけ渡す記録（P3-C4-PARSE-MARK）。この thread の performance.now() で、開始は全文の最初の走査
// （withinXmlLimits）の直前、終了は parse tree の完成。渡さない呼出しの挙動と marks は変わらない。
/** Decodes, bounds, full-parses and resolves one mailbox item without retaining its raw body. */
export function decodeMaterial(item: ParserMailboxItem,
  parseTimes?: { startedMs: number | null; endedMs: number | null }): ParserMailboxResult {
  if (item.encodedByteLength > MAX_INPUT_BYTES || item.encodedBody.byteLength > MAX_INPUT_BYTES) return rejected(item, "inputTooLarge", null);
  const current = marks();
  let encoded: Uint8Array | null;
  try { encoded = bodyBytes(item, current); } catch { return rejected(item, "bodyDecodeFailed", null); }
  if (encoded == null) return rejected(item, "bodyDecodeFailed", null);
  let raw: Uint8Array;
  try { raw = expanded(encoded, current, item.compression); } catch (error) {
    const tooLarge = error != null && typeof error === "object" && "code" in error && error.code === "ERR_BUFFER_TOO_LARGE";
    return rejected(item, tooLarge ? "expandedBodyTooLarge" : "expandedBodyInvalid", null);
  }
  if (raw.byteLength > MAX_EXPANDED_BYTES) return rejected(item, "expandedBodyTooLarge", raw.byteLength);
  let xmlText: string;
  try {
    // TextDecoder strips a leading UTF-8 BOM (ignoreBOM:false); byte accounting still includes it.
    xmlText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(raw);
  } catch { return rejected(item, "xmlInvalid", raw.byteLength); }
  // P3-UM-AC11 (3)(7): XML の検査で断った報だけ、H43 のカードの原文に本文の先頭を渡す（JSON にした長さ 16,384 byte、引用符を除いて 16,382）。
  const invalid = (reason: "xmlInvalid" | "xmlLimitExceeded") => rejected(item, reason, raw.byteLength, undefined, boundedString(xmlText, 16_382));
  try {
    if (parseTimes != null) parseTimes.startedMs = now();
    withinXmlLimits(xmlText);
    if (XMLValidator.validate(xmlText) !== true) return invalid("xmlInvalid");
  } catch (error) { return invalid(error instanceof Error && error.message === "xmlLimitExceeded" ? "xmlLimitExceeded" : "xmlInvalid"); }
  const parsedAt = now();
  let xml: XmlElement | null;
  try { xml = buildTree(xmlText); } catch { return invalid("xmlInvalid"); }
  current.fullXmlParseMs = finiteDuration(parsedAt);
  if (parseTimes != null) parseTimes.endedMs = now();
  if (xml == null || xml.name !== "Report") return invalid("xmlInvalid");
  const metadataAt = now();
  const controlStatus = normalizeStatus(childText(child(xml, "Control"), "Status"));
  const evidence: OperationEvidence = { headTest: item.headTest, envelopeStatus: item.envelopeStatus, controlStatus };
  const operation = resolveOperation(evidence);
  if (operation.kind === "rejected") return rejected(item, operation.reason, raw.byteLength, operation);
  const head = child(xml, "Head");
  const draft: DecodedMaterial = {
    inputId: item.inputId,
    origin: item.origin,
    operation: operation.operation,
    headType: item.headType,
    reportDateTimeRaw: childText(head, "ReportDateTime") ?? "", controlDateTimeRaw: childText(child(xml, "Control"), "DateTime") ?? "",
    eventIdRaw: childText(head, "EventID") ?? "",
    serialRaw: childText(head, "Serial") ?? "",
    infoTypeRaw: childText(head, "InfoType") ?? "",
    xml,
    decodedByteLength: encoded.byteLength,
    expandedByteLength: raw.byteLength,
    marks: current,
  };
  current.metadataSpecialValueMs = finiteDuration(metadataAt);
  const material: DecodedMaterial = draft;
  return { kind: "decoded", material };
}

export const parserLimits = { inputBytes: MAX_INPUT_BYTES, expandedBytes: MAX_EXPANDED_BYTES, ...limits } as const;
// P3-REC-AC02 (6): 取り直しの束を購読している区分の型だけで作るため、区分の判定をここ 1 か所から引く。
export { familyFor };
// 葉の値の式を xml-read の leafValue と 1 か所で共有する（観測点 30,000 の報で全部の葉を直すと約 30 ms、P4-UQ-REDUCE-PERF-001）。
function leafMaterialValue(node: XmlElement): MaterialValue {
  return materialValue(directText(node) ?? "", node.attributes.find((a) => a.name === "condition")?.value);
}
export { leafMaterialValue };

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { setImmediate as nextTurn, setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runCli } from "../../src/cli/cli";

// cli.test.ts は node:readline を file の全体で mock しているので、本物の readline を通す試験はこの file に置く（P4-IKH-T01）。
const mocks = vi.hoisted(() => ({ exchange: vi.fn() }));
vi.mock("../../src/host/dmdata-rest", () => ({ exchange: mocks.exchange }));

const KEY = "DUMMY-KEY-123";
const PROMPT = "APIキー（入力は表示されません）: ";
// 直す前の木でも時間切れにせず、狙った理由で落とすため、前の問いの字にも当てる。確認の行（APIキー: DUMM****-123）には当てない。
const ASK_KEY = /APIキー(?:（入力は表示されません）)?: (?!DUMM\*)/;
const ASK_NAME = "接続名: ";
const ASK_CLASSES = "選択 [1 2 3 4 5]: ";
const ASK_TEST = "選択 [1]: ";
const ASK_SAVE = "[Y/n]: ";

const stdinProperty = Object.getOwnPropertyDescriptor(process, "stdin");
const stdoutIsTty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
let tmp = "";
let input: PassThrough;
let stdout = "";
let stderr = "";
let seen = 0;
let raw = false;
let rawAtKeyPrompt: boolean[] = [];
let kills: [number, string | number | undefined, boolean][] = [];

const directory = () => join(tmp, "fleq-next");
const saved = (): Record<string, unknown> => JSON.parse(readFileSync(join(directory(), "config.json"), "utf8"));

function start(terminal: { stdin: boolean; stdout: boolean }, settings?: Record<string, string>): Promise<number> {
  stdout = ""; stderr = ""; seen = 0; raw = false; rawAtKeyPrompt = []; kills = [];
  if (settings != null) { mkdirSync(directory(), { recursive: true }); writeFileSync(join(directory(), "config.json"), JSON.stringify(settings)); }
  input = new PassThrough();
  if (terminal.stdin) Object.assign(input, { isTTY: true, setRawMode: (mode: boolean) => { raw = mode; } });
  Object.defineProperty(process, "stdin", { configurable: true, value: input });
  Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: terminal.stdout });
  return runCli(["init"]);
}

/** 前に送った時より後に問いの字が出るのを待ってから送る。2 つ目からは、その次の event loop の回に 1 つずつ送る。 */
async function answer(prompt: string | RegExp, first: string, ...later: string[]): Promise<void> {
  for (const end = Date.now() + 5_000; stdout.slice(seen).search(typeof prompt === "string" ? prompt.replace(/[[\]]/g, "\\$&") : prompt) < 0;) {
    if (Date.now() > end) throw new Error(`問いが出ないまま時間切れ: ${prompt}\n${stdout.slice(seen)}${stderr}`);
    await nextTurn();
  }
  seen = stdout.length;
  input.write(first);
  for (const text of later) { await nextTurn(); input.write(text); }
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "fleq-init-key-"));
  vi.stubEnv("XDG_CONFIG_HOME", tmp);
  vi.stubEnv("HOME", tmp);
  mocks.exchange.mockResolvedValue({ kind: "answered", status: 500 });
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    const text = String(chunk);
    stdout += text;
    if (ASK_KEY.test(text)) rawAtKeyPrompt.push(raw);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => { stderr += String(chunk); return true; });
  // 4 本とも偽物にする。本物だと、誤った実装の SIGINT や SIGTSTP が vitest の process group に届く。
  vi.spyOn(process, "kill").mockImplementation((pid, signal) => { kills.push([pid, signal, raw]); return true; });
});
afterEach(() => {
  input.destroy();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (stdinProperty != null) Object.defineProperty(process, "stdin", stdinProperty);
  if (stdoutIsTty != null) Object.defineProperty(process.stdout, "isTTY", stdoutIsTty); else Reflect.deleteProperty(process.stdout, "isTTY");
  rmSync(tmp, { recursive: true, force: true });
});

describe("P4-INIT-KEY-HIDE-001", () => {
  // P4-IKH-T01 実不具合（台帳 210、AC01・AC03）
  it("端末で打った API キーを画面に書かず、訂正と聞き直しは今のまま効く", async () => {
    const done = start({ stdin: true, stdout: true });
    await answer(ASK_KEY, " \r");
    await answer(ASK_KEY, " DUMMY-KEY-12X\x7f3 \x0c\r");
    await answer(ASK_NAME, "test-n19\r");
    await answer(ASK_CLASSES, "\r");
    await answer(ASK_TEST, "\r");
    await answer(ASK_SAVE, "Y\r");
    expect(await done).toBe(0);
    expect(saved().apiKey).toBe(KEY);
    expect(stdout + stderr).not.toContain("DUMMY");
    expect(stdout.slice(stdout.indexOf(PROMPT), stdout.indexOf("[2/5]")).replaceAll("\r", "")).toBe(`${PROMPT}\nAPIキーは必須です。\n${PROMPT}\n\n`);
    expect(stdout).toContain("APIキー: DUMM****-123");
    expect(rawAtKeyPrompt).toEqual([true, true]);
  });

  // P4-IKH-T02 受入条件（AC02）
  it("隠したキーは次の問いの ↑ と Ctrl+Y でも出ず、CR の続きの LF だけを読み捨てる", async () => {
    let done = start({ stdin: true, stdout: true }, { appName: "old-n19" });
    await answer(ASK_KEY, `${KEY}\x15${KEY}\r`, "\nte");
    await answer(ASK_NAME, "st-n19\r");
    await answer(ASK_CLASSES, "\x19\x15\x1b[A\x1b[A\x15\r");
    await answer(ASK_TEST, "\r");
    await answer(ASK_SAVE, "Y\r");
    expect(await done).toBe(0);
    expect(stdout + stderr).not.toContain(KEY);
    expect(saved()).toMatchObject({ apiKey: KEY, appName: "test-n19" });

    done = start({ stdin: true, stdout: true }, { appName: "old-n19" });
    await answer(ASK_KEY, `${KEY}\r`);
    await sleep(150); // node:readline の時計は偽の時計で動かない（Q-IKH-READLINE (4)）
    input.write("\n");
    await answer(ASK_CLASSES, "\r");
    await answer(ASK_TEST, "\r");
    await answer(ASK_SAVE, "Y\r");
    expect(await done).toBe(0);
    expect(stdout + stderr).not.toContain(KEY);
    expect(saved()).toMatchObject({ apiKey: KEY, appName: "old-n19" });
  });

  // P4-IKH-T03 受入条件（AC02・AC05 (2)）
  it("標準入力がパイプでもキーを画面に書かず、CR LF は 1 つ、LF LF は 2 つの改行と読む", async () => {
    let done = start({ stdin: false, stdout: true }, { appName: "old-n19" });
    await answer(ASK_KEY, `${KEY}\r`, "\n");
    await answer(ASK_NAME, "test-n19\n");
    await answer(ASK_CLASSES, "\n");
    await answer(ASK_TEST, "\n");
    await answer(ASK_SAVE, "Y\n");
    expect(await done).toBe(0);
    expect(stdout + stderr).not.toContain("DUMMY");
    expect(saved()).toMatchObject({ apiKey: KEY, appName: "test-n19" });

    done = start({ stdin: false, stdout: true }, { appName: "old-n19" });
    await answer(ASK_KEY, `${KEY}\n`, "\n");
    await answer(ASK_CLASSES, "\n");
    await answer(ASK_TEST, "\n");
    await answer(ASK_SAVE, "Y\n");
    expect(await done).toBe(0);
    expect(stdout + stderr).not.toContain("DUMMY");
    expect(saved()).toMatchObject({ apiKey: KEY, appName: "old-n19" });
  });

  // P4-IKH-T04 受入条件（AC04 (2)・AC05 (1)(4)）
  it("fleq init | tee log でも隠し、2 回目の Enter は次の答えで、Ctrl+Z は無視し、Ctrl+C は端末を戻してから process group に SIGINT を送る", async () => {
    // [2/5] からは raw でないので、端末は Enter を LF にして渡す（AC02 の場面 3）
    const done = start({ stdin: true, stdout: false }, { apiKey: KEY, appName: "old-n19" });
    await answer(ASK_KEY, "\r", "\n");
    await answer(ASK_CLASSES, "\n");
    await answer(ASK_TEST, "\n");
    await answer(ASK_SAVE, "Y\n");
    expect(await done).toBe(0);
    expect(saved()).toMatchObject({ apiKey: KEY, appName: "old-n19" });

    void start({ stdin: true, stdout: false }, {}); // Ctrl+C の後の runCli は終わらない
    await answer(ASK_KEY, "DUMMY\x1a");
    await nextTurn();
    expect({ raw, kills }).toEqual({ raw: true, kills: [] });
    input.write("\x03");
    await nextTurn();
    expect(stdout + stderr).not.toContain("DUMMY");
    expect({ rawAtKeyPrompt, kills }).toEqual({ rawAtKeyPrompt: [true], kills: [[0, "SIGINT", false]] });
  });
});

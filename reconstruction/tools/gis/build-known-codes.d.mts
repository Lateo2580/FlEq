export function buildKnownCodes(xlsx: Buffer): string;
export function sheetData(files: ReadonlyMap<string, Buffer>, shared: readonly string[], sheetName: string, headers: Readonly<Record<string, string>>, headerA?: string): Record<string, string>[];

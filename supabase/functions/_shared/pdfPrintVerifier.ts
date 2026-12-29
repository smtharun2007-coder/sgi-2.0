/**
 * SGI 2.0 — Shared Server/Test PDF Inspection & Text Extraction Utilities
 *
 * Uses pure Web Standard APIs (DecompressionStream / TextDecoder) so it runs
 * identically in Supabase Edge Functions (Deno), Vitest (Node), and browsers
 * with zero external runtime dependencies.
 *
 * Extracts readable text from:
 *  - Uncompressed & FlateDecode PDF content streams
 *  - PDF 1.5+ /ObjStm compressed object streams
 *  - Type0 /Identity-H subset CID fonts via /ToUnicode CMap tables
 *    (beginbfchar & beginbfrange in both scalar and array forms)
 *  - Standard WinAnsi / UTF-16BE literal string operators (Tj, TJ, ', ")
 */

export function hasIssuedPdfMagicBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 32) return false;
  let offset = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) offset = 3;
  while (
    offset < Math.min(bytes.length, 32) &&
    (bytes[offset] === 0x20 ||
      bytes[offset] === 0x09 ||
      bytes[offset] === 0x0a ||
      bytes[offset] === 0x0d)
  ) {
    offset += 1;
  }
  if (offset + 9 > bytes.length) return false;
  const decoder = new TextDecoder("latin1");
  const headerPrefix = decoder.decode(bytes.subarray(offset, offset + 9));
  if (!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n\t ]/.test(headerPrefix)) return false;

  const fullText = decoder.decode(bytes.subarray(offset));
  if (!/\b\d+\s+\d+\s+obj\b/.test(fullText) || !/\bendobj\b/.test(fullText)) {
    return false;
  }
  if (!(/\/Root\b/.test(fullText) || /\/Encrypt\b/.test(fullText))) {
    return false;
  }
  if (!/\bxref\b|\bstartxref\b|\btrailer\b|\/Type\s*\/XRef\b/.test(fullText)) {
    return false;
  }
  if (/<script\b|<!doctype\s+html|<html\b|<svg\b/i.test(fullText)) {
    return false;
  }
  const eofIdx = fullText.lastIndexOf("%%EOF");
  if (eofIdx < 0) return false;
  const tail = fullText.slice(eofIdx + 5);
  return tail.length <= 64 && /^[\r\n\t \0]*$/.test(tail);
}

export interface PdfInspectionResult {
  extractedText: string;
  normalizedText: string;
  compactText: string;
  foundReportNumbers: string[];
  foundVerificationIds: string[];
  streamCount: number;
  cmapCount: number;
  hasTextOperators: boolean;
}

const REPORT_NUMBER_GLOBAL_RE =
  /\bSGI\/[0-9]{4}-[0-9]{2}\/[A-Z0-9]{2,5}\/[0-9]{5,}\b/gi;
const VERIFY_URL_GLOBAL_RE = /\/verify\/([a-f0-9]{32})\b/gi;

function normalizeUnicodeDashes(text: string): string {
  return text.replace(/[\u2212\u2010-\u2015\uFE58\uFE63\uFF0D]/g, "-");
}

async function tryInflateStream(rawBytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === "undefined" || rawBytes.byteLength === 0) {
    return null;
  }
  const formats: CompressionFormat[] = ["deflate", "deflate-raw"];
  for (const fmt of formats) {
    try {
      const copy = new Uint8Array(rawBytes.byteLength);
      copy.set(rawBytes);
      const ds = new DecompressionStream(fmt);
      const writer = ds.writable.getWriter();
      const writePromise = writer.write(copy).then(() => writer.close());
      const reader = ds.readable.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          total += value.byteLength;
        }
      }
      await writePromise;
      const out = new Uint8Array(total);
      let offset = 0;
      for (const ch of chunks) {
        out.set(ch, offset);
        offset += ch.byteLength;
      }
      return out;
    } catch {
      // Try next compression framing
    }
  }
  return null;
}

function decodeHexToCodePoints(hex: string): string {
  const clean = hex.replace(/\s+/g, "");
  if (clean.length === 0) return "";
  if (clean.length <= 4) {
    const code = Number.parseInt(clean, 16);
    return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
  }
  let out = "";
  for (let i = 0; i + 3 < clean.length; i += 4) {
    const code = Number.parseInt(clean.slice(i, i + 4), 16);
    if (Number.isFinite(code) && code > 0) {
      out += String.fromCharCode(code);
    }
  }
  return out;
}

function parseToUnicodeCMap(cmapText: string): {
  map: Map<number, string>;
  codeByteLen: number;
} {
  const map = new Map<number, string>();
  let codeByteLen = 2;

  const csMatch = /begincodespacerange([\s\S]*?)endcodespacerange/.exec(cmapText);
  if (csMatch?.[1]) {
    const firstHex = /<([0-9a-fA-F]+)>/.exec(csMatch[1]);
    if (firstHex?.[1]) {
      codeByteLen = firstHex[1].length <= 2 ? 1 : 2;
    }
  }

  for (const sec of cmapText.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    const body = sec[1];
    for (const pair of body.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
      const srcHex = pair[1];
      const dstHex = pair[2];
      if (srcHex.length <= 2) codeByteLen = 1;
      else codeByteLen = 2;
      const src = Number.parseInt(srcHex, 16);
      const dst = decodeHexToCodePoints(dstHex);
      if (Number.isFinite(src) && dst) {
        map.set(src, dst);
      }
    }
  }

  for (const sec of cmapText.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    const body = sec[1];
    // Form A: <start> <end> [<dst1> <dst2> ...]
    const arrayClean = body.replace(
      /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*\[([\s\S]*?)\]/g,
      (_, sHex: string, eHex: string, arrBody: string) => {
        if (sHex.length <= 2) codeByteLen = 1;
        const start = Number.parseInt(sHex, 16);
        const end = Number.parseInt(eHex, 16);
        const dsts = Array.from(arrBody.matchAll(/<([0-9a-fA-F]+)>/g)).map((m) =>
          decodeHexToCodePoints(m[1])
        );
        if (Number.isFinite(start) && Number.isFinite(end)) {
          for (let c = start; c <= end && c - start < dsts.length && c - start < 2048; c++) {
            const val = dsts[c - start];
            if (val) map.set(c, val);
          }
        }
        return " ";
      }
    );

    // Form B: <start> <end> <dstStart>
    for (const rng of arrayClean.matchAll(
      /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g
    )) {
      const sHex = rng[1];
      const eHex = rng[2];
      const dHex = rng[3];
      if (sHex.length <= 2) codeByteLen = 1;
      const start = Number.parseInt(sHex, 16);
      const end = Number.parseInt(eHex, 16);
      const dstStart = Number.parseInt(dHex, 16);
      if (Number.isFinite(start) && Number.isFinite(end) && Number.isFinite(dstStart)) {
        for (let c = start; c <= end && c - start < 2048; c++) {
          const cp = dstStart + (c - start);
          if (cp > 0 && cp <= 0x10ffff) {
            map.set(c, String.fromCodePoint(cp));
          }
        }
      }
    }
  }

  return { map, codeByteLen };
}

function unescapePdfLiteral(inner: string): string {
  // Handle UTF-16BE BOM (\376\377 or raw \xfe\xff)
  if (inner.startsWith("\xfe\xff")) {
    let out = "";
    for (let i = 2; i + 1 < inner.length; i += 2) {
      const code = (inner.charCodeAt(i) << 8) | inner.charCodeAt(i + 1);
      if (code > 0) out += String.fromCharCode(code);
    }
    return out;
  }

  let out = "";
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    i++;
    if (i >= inner.length) break;
    const esc = inner[i];
    if (esc === "n") out += "\n";
    else if (esc === "r") out += "\r";
    else if (esc === "t") out += "\t";
    else if (esc === "b") out += "\b";
    else if (esc === "f") out += "\f";
    else if (esc === "\r") {
      if (inner[i + 1] === "\n") i++;
    } else if (esc === "\n") {
      // line continuation
    } else if (esc >= "0" && esc <= "7") {
      let oct = esc;
      if (i + 1 < inner.length && inner[i + 1] >= "0" && inner[i + 1] <= "7") {
        oct += inner[++i];
        if (i + 1 < inner.length && inner[i + 1] >= "0" && inner[i + 1] <= "7") {
          oct += inner[++i];
        }
      }
      out += String.fromCharCode(Number.parseInt(oct, 8));
    } else {
      out += esc;
    }
  }
  return out;
}

type ParsedCMap = { map: Map<number, string>; codeByteLen: number };

function scoreHexWithCmap(
  hex: string,
  cmap: ParsedCMap
): { out: string; hits: number; total: number } {
  const step = cmap.codeByteLen === 1 && hex.length % 4 !== 0 ? 2 : cmap.codeByteLen * 2;
  if (step !== 2 && step !== 4) return { out: "", hits: 0, total: 0 };
  let out = "";
  let hits = 0;
  const total = Math.floor(hex.length / step);
  for (let i = 0; i + step <= hex.length; i += step) {
    const key = Number.parseInt(hex.slice(i, i + step), 16);
    const mapped = cmap.map.get(key);
    if (mapped !== undefined) {
      out += mapped;
      hits += 1;
    }
  }
  return { out, hits, total };
}

function scoreBytesWithCmap(
  raw: string,
  cmap: ParsedCMap
): { out: string; hits: number; total: number } {
  if (cmap.map.size === 0 || raw.length === 0) return { out: "", hits: 0, total: 0 };
  const step = cmap.codeByteLen === 2 && raw.length >= 2 ? 2 : 1;
  let out = "";
  let hits = 0;
  const total = Math.floor(raw.length / step);
  for (let i = 0; i + step <= raw.length; i += step) {
    const key =
      step === 2
        ? ((raw.charCodeAt(i) & 0xff) << 8) | (raw.charCodeAt(i + 1) & 0xff)
        : raw.charCodeAt(i) & 0xff;
    const mapped = cmap.map.get(key);
    if (mapped !== undefined) {
      out += mapped;
      hits += 1;
    }
  }
  return { out, hits, total };
}

function decodeHexOperand(
  hex: string,
  activeCmap?: ParsedCMap | null,
  fallbackCmaps: ParsedCMap[] = []
): string {
  const clean = hex.replace(/\s+/g, "");
  if (!clean) return "";

  if (activeCmap && activeCmap.map.size > 0) {
    const primary = scoreHexWithCmap(clean, activeCmap);
    if (primary.hits > 0 && primary.hits >= Math.ceil(primary.total * 0.5)) {
      return primary.out;
    }
  }

  let bestOut = "";
  let bestHits = 0;
  const candidates = activeCmap ? [activeCmap, ...fallbackCmaps] : fallbackCmaps;
  for (const cm of candidates) {
    if (!cm || cm.map.size === 0) continue;
    const scored = scoreHexWithCmap(clean, cm);
    if (scored.hits > bestHits) {
      bestHits = scored.hits;
      bestOut = scored.out;
    }
  }
  if (bestHits > 0) return bestOut;

  // Fallback UTF-16BE BOM or raw ASCII
  if (clean.toUpperCase().startsWith("FEFF")) {
    return decodeHexToCodePoints(clean.slice(4));
  }
  let ascii = "";
  for (let i = 0; i + 1 < clean.length; i += 2) {
    const b = Number.parseInt(clean.slice(i, i + 2), 16);
    if (b >= 32 && b <= 126) ascii += String.fromCharCode(b);
  }
  return ascii;
}

function decodeLiteralOperand(
  literal: string,
  activeCmap?: ParsedCMap | null,
  fallbackCmaps: ParsedCMap[] = []
): string {
  const unescaped = unescapePdfLiteral(literal);
  if (!unescaped) return "";

  let printableCount = 0;
  let zeroHighBytes = 0;
  for (let i = 0; i < unescaped.length; i++) {
    const code = unescaped.charCodeAt(i);
    if ((code >= 32 && code <= 126) || (code >= 160 && code <= 255)) printableCount++;
    if (i % 2 === 0 && code === 0) zeroHighBytes++;
  }
  const looksLikeCidBytes =
    printableCount < Math.ceil(unescaped.length * 0.65) ||
    (unescaped.length >= 4 && zeroHighBytes >= Math.floor(unescaped.length / 4));

  if (activeCmap && activeCmap.map.size > 0 && (activeCmap.codeByteLen === 2 || looksLikeCidBytes)) {
    const primary = scoreBytesWithCmap(unescaped, activeCmap);
    if (primary.hits > 0 && (looksLikeCidBytes || primary.hits >= Math.ceil(primary.total * 0.6))) {
      return primary.out;
    }
  }

  if (looksLikeCidBytes && fallbackCmaps.length > 0) {
    let bestOut = "";
    let bestHits = 0;
    for (const cm of fallbackCmaps) {
      const scored = scoreBytesWithCmap(unescaped, cm);
      if (scored.hits > bestHits) {
        bestHits = scored.hits;
        bestOut = scored.out;
      }
    }
    if (bestHits > 0) return bestOut;
  }

  return unescaped;
}

function extractTextFromContentStream(
  content: string,
  fontTagToCmap: Map<string, ParsedCMap>,
  fallbackCmaps: ParsedCMap[]
): string {
  const parts: string[] = [];
  let activeFontTag = "";
  let i = 0;
  const len = content.length;

  const getActiveCmap = () => (activeFontTag ? fontTagToCmap.get(activeFontTag) : undefined);

  while (i < len) {
    const ch = content[i];
    // Skip comments
    if (ch === "%") {
      while (i < len && content[i] !== "\n" && content[i] !== "\r") i++;
      continue;
    }

    // Track font selection: /F4 16 Tf
    if (ch === "/") {
      const fontMatch = /^\/([A-Za-z0-9_.-]+)\s+[-+]?\d*\.?\d+\s+Tf\b/.exec(
        content.slice(i, i + 64)
      );
      if (fontMatch) {
        activeFontTag = fontMatch[1];
        i += fontMatch[0].length;
        continue;
      }
    }

    // Literal string: (...)
    if (ch === "(") {
      let depth = 1;
      let j = i + 1;
      while (j < len && depth > 0) {
        if (content[j] === "\\") {
          j += 2;
          continue;
        }
        if (content[j] === "(") depth++;
        else if (content[j] === ")") depth--;
        j++;
      }
      const literal = content.slice(i + 1, j - 1);
      // Verify followed soon by Tj / ' / "
      const lookahead = content.slice(j, j + 16).trimStart();
      if (/^(Tj|'|")/.test(lookahead)) {
        const decoded = decodeLiteralOperand(literal, getActiveCmap(), fallbackCmaps);
        if (decoded) parts.push(decoded);
      }
      i = j;
      continue;
    }

    // Hex string: <...> (skip << >> dictionaries)
    if (ch === "<" && content[i + 1] !== "<") {
      const closeIdx = content.indexOf(">", i + 1);
      if (closeIdx > i) {
        const hex = content.slice(i + 1, closeIdx);
        const lookahead = content.slice(closeIdx + 1, closeIdx + 16).trimStart();
        if (/^(Tj|'|")/.test(lookahead) && /^[0-9a-fA-F\s]+$/.test(hex)) {
          const decoded = decodeHexOperand(hex, getActiveCmap(), fallbackCmaps);
          if (decoded) parts.push(decoded);
        }
        i = closeIdx + 1;
        continue;
      }
    }

    // TJ array: [ ... ] TJ
    if (ch === "[") {
      let j = i + 1;
      let depth = 1;
      let parenDepth = 0;
      while (j < len && depth > 0) {
        if (content[j] === "\\") {
          j += 2;
          continue;
        }
        if (parenDepth === 0) {
          if (content[j] === "(") parenDepth++;
          else if (content[j] === "[") depth++;
          else if (content[j] === "]") depth--;
        } else {
          if (content[j] === "(") parenDepth++;
          else if (content[j] === ")") parenDepth--;
        }
        j++;
      }
      const after = content.slice(j, j + 12).trimStart();
      if (after.startsWith("TJ")) {
        const arrayBody = content.slice(i + 1, j - 1);
        let k = 0;
        let run = "";
        while (k < arrayBody.length) {
          if (arrayBody[k] === "(") {
            let pDepth = 1;
            let pEnd = k + 1;
            while (pEnd < arrayBody.length && pDepth > 0) {
              if (arrayBody[pEnd] === "\\") {
                pEnd += 2;
                continue;
              }
              if (arrayBody[pEnd] === "(") pDepth++;
              else if (arrayBody[pEnd] === ")") pDepth--;
              pEnd++;
            }
            run += decodeLiteralOperand(
              arrayBody.slice(k + 1, pEnd - 1),
              getActiveCmap(),
              fallbackCmaps
            );
            k = pEnd;
          } else if (arrayBody[k] === "<" && arrayBody[k + 1] !== "<") {
            const cEnd = arrayBody.indexOf(">", k + 1);
            if (cEnd > k) {
              const hex = arrayBody.slice(k + 1, cEnd);
              if (/^[0-9a-fA-F\s]+$/.test(hex)) {
                run += decodeHexOperand(hex, getActiveCmap(), fallbackCmaps);
              }
              k = cEnd + 1;
            } else {
              k++;
            }
          } else {
            k++;
          }
        }
        if (run) parts.push(run);
      }
      i = j;
      continue;
    }

    // Add spacing on text positioning / newlines
    if (ch === "T" && (content[i + 1] === "D" || content[i + 1] === "d" || content[i + 1] === "m" || content[i + 1] === "*")) {
      parts.push(" ");
    } else if (ch === "E" && content[i + 1] === "T") {
      parts.push("\n");
    }

    i++;
  }

  return parts.join("");
}

export async function inspectPdfBytesServer(
  pdfBytes: Uint8Array
): Promise<PdfInspectionResult> {
  const latin = new TextDecoder("latin1").decode(pdfBytes);

  // Locate all top-level PDF objects cleanly (jumping over binary stream payloads)
  const objTextById = new Map<number, string>();
  const streamTextByObjId = new Map<number, string>();
  const allStreams: Array<{ objId: number | null; dictText: string; text: string }> = [];

  const objHeaderRe = /(\d+)\s+\d+\s+obj\b/g;
  let scanCursor = 0;
  while (true) {
    objHeaderRe.lastIndex = scanCursor;
    const hdr = objHeaderRe.exec(latin);
    if (!hdr) break;
    const objId = Number(hdr[1]);
    const bodyStart = hdr.index + hdr[0].length;
    const nextEndObj = latin.indexOf("endobj", bodyStart);
    if (nextEndObj < 0) break;

    const firstStreamKw = latin.indexOf("stream", bodyStart);
    let objEnd = nextEndObj;
    let streamKwRel = -1;
    let endstreamRel = -1;

    if (firstStreamKw >= 0 && firstStreamKw < nextEndObj) {
      // Advance to matching endstream first so binary image bytes containing "endobj" never truncate
      const endstreamPos = latin.indexOf("endstream", firstStreamKw + 6);
      if (endstreamPos > firstStreamKw) {
        const trueEndObj = latin.indexOf("endobj", endstreamPos + 9);
        if (trueEndObj >= 0) {
          objEnd = trueEndObj;
          streamKwRel = firstStreamKw - bodyStart;
          endstreamRel = endstreamPos - bodyStart;
        }
      }
    }

    const body = latin.slice(bodyStart, objEnd);
    objTextById.set(objId, body);
    scanCursor = objEnd + 6;

    if (streamKwRel >= 0 && endstreamRel > streamKwRel) {
      const dictText = body.slice(0, streamKwRel);
      let dataStart = streamKwRel + 6;
      if (body[dataStart] === "\r" && body[dataStart + 1] === "\n") dataStart += 2;
      else if (body[dataStart] === "\n" || body[dataStart] === "\r") dataStart += 1;

      let dataEnd = endstreamRel;
      if (body[dataEnd - 1] === "\n") dataEnd -= 1;
      if (body[dataEnd - 1] === "\r") dataEnd -= 1;

      if (dataEnd > dataStart) {
        const rawSlice = pdfBytes.subarray(bodyStart + dataStart, bodyStart + dataEnd);
        let decodedText = "";
        if (/\/FlateDecode\b/.test(dictText)) {
          const inflated = await tryInflateStream(rawSlice);
          if (inflated) {
            decodedText = new TextDecoder("latin1").decode(inflated);
          }
        } else {
          decodedText = new TextDecoder("latin1").decode(rawSlice);
        }
        if (decodedText) {
          streamTextByObjId.set(objId, decodedText);
          allStreams.push({ objId, dictText, text: decodedText });

          // Unpack compressed /ObjStm objects if present
          if (/\/Type\s*\/ObjStm\b/.test(dictText)) {
            const firstMatch = /\/First\s+(\d+)/.exec(dictText);
            const firstOffset = firstMatch ? Number(firstMatch[1]) : 0;
            if (firstOffset > 0 && firstOffset < decodedText.length) {
              const headerPairs = decodedText.slice(0, firstOffset).trim().split(/\s+/);
              const payloadBase = decodedText.slice(firstOffset);
              const entries: Array<{ id: number; off: number }> = [];
              for (let p = 0; p + 1 < headerPairs.length; p += 2) {
                const id = Number(headerPairs[p]);
                const off = Number(headerPairs[p + 1]);
                if (Number.isFinite(id) && Number.isFinite(off)) {
                  entries.push({ id, off });
                }
              }
              for (let idx = 0; idx < entries.length; idx++) {
                const cur = entries[idx];
                const nextOff =
                  idx + 1 < entries.length ? entries[idx + 1].off : payloadBase.length;
                if (!objTextById.has(cur.id)) {
                  objTextById.set(cur.id, payloadBase.slice(cur.off, nextOff));
                }
              }
            }
          }
        }
      }
    }
  }

  // Parse all /ToUnicode CMaps
  const cmapsByObjId = new Map<number, { map: Map<number, string>; codeByteLen: number }>();
  const allCmaps: Array<{ map: Map<number, string>; codeByteLen: number }> = [];
  for (const s of allStreams) {
    if (s.text.includes("begincmap") || s.text.includes("beginbfchar") || s.text.includes("beginbfrange")) {
      const parsed = parseToUnicodeCMap(s.text);
      if (parsed.map.size > 0) {
        if (s.objId !== null) cmapsByObjId.set(s.objId, parsed);
        allCmaps.push(parsed);
      }
    }
  }

  // Map font object -> CMap
  const fontObjToCmap = new Map<number, { map: Map<number, string>; codeByteLen: number }>();
  for (const [objId, objBody] of objTextById.entries()) {
    const tuMatch = /\/ToUnicode\s+(\d+)\s+\d+\s+R\b/.exec(objBody);
    if (tuMatch) {
      const cmap = cmapsByObjId.get(Number(tuMatch[1]));
      if (cmap) fontObjToCmap.set(objId, cmap);
    }
  }

  // Map /FontName (e.g. F4) -> CMap across inline and indirect /Font dictionaries
  const resolveFontDictIntoMap = (
    sourceText: string,
    targetMap: Map<string, ParsedCMap>
  ) => {
    const inlineMatch = /\/Font\s*<<([\s\S]*?)>>/.exec(sourceText);
    if (inlineMatch?.[1]) {
      for (const ref of inlineMatch[1].matchAll(/\/([A-Za-z0-9_.-]+)\s+(\d+)\s+\d+\s+R\b/g)) {
        const cm = fontObjToCmap.get(Number(ref[2]));
        if (cm) targetMap.set(ref[1], cm);
      }
    }
    const indirectMatch = /\/Font\s+(\d+)\s+\d+\s+R\b/.exec(sourceText);
    if (indirectMatch) {
      const indirectBody = objTextById.get(Number(indirectMatch[1])) ?? "";
      for (const ref of indirectBody.matchAll(/\/([A-Za-z0-9_.-]+)\s+(\d+)\s+\d+\s+R\b/g)) {
        const cm = fontObjToCmap.get(Number(ref[2]));
        if (cm) targetMap.set(ref[1], cm);
      }
    }
  };

  const fontTagToCmap = new Map<string, ParsedCMap>();
  for (const objBody of objTextById.values()) {
    resolveFontDictIntoMap(objBody, fontTagToCmap);
  }

  // Also check page-scoped / Form XObject /Contents -> /Resources binding
  const contentStreamFontMap = new Map<number, Map<string, ParsedCMap>>();
  for (const [objId, objBody] of objTextById.entries()) {
    const isFormXObject = /\/Subtype\s*\/Form\b/.test(objBody);
    const hasContents = /\/Type\s*\/Page\b/.test(objBody) || /\/Contents\b/.test(objBody);
    if (!isFormXObject && !hasContents) continue;

    const contentsRefs: number[] = [];
    if (isFormXObject) contentsRefs.push(objId);
    const singleC = /\/Contents\s+(\d+)\s+\d+\s+R\b/.exec(objBody);
    if (singleC) contentsRefs.push(Number(singleC[1]));
    const arrC = /\/Contents\s*\[([\s\S]*?)\]/.exec(objBody);
    if (arrC?.[1]) {
      for (const rm of arrC[1].matchAll(/(\d+)\s+\d+\s+R\b/g)) {
        contentsRefs.push(Number(rm[1]));
      }
    }
    if (contentsRefs.length === 0) continue;

    const pageTagMap = new Map<string, ParsedCMap>();
    const resRef = /\/Resources\s+(\d+)\s+\d+\s+R\b/.exec(objBody);
    const resText = resRef ? objTextById.get(Number(resRef[1])) ?? "" : objBody;
    resolveFontDictIntoMap(resText, pageTagMap);
    if (pageTagMap.size > 0) {
      for (const cid of contentsRefs) {
        contentStreamFontMap.set(cid, pageTagMap);
      }
    }
  }

  // Extract text from all content streams (skip font binary streams & cmap streams)
  const extractedChunks: string[] = [];
  let hasTextOperators = false;
  for (const s of allStreams) {
    if (
      /begincmap|beginbfchar/.test(s.text) ||
      /\/Subtype\s*\/Image\b/.test(s.dictText) ||
      /\/Type\s*\/ObjStm\b/.test(s.dictText)
    ) {
      continue;
    }
    if (!/\bBT\b|\bTj\b|\bTJ\b/.test(s.text)) continue;
    hasTextOperators = true;
    const tagMap = (s.objId !== null ? contentStreamFontMap.get(s.objId) : undefined) ?? fontTagToCmap;
    const text = extractTextFromContentStream(s.text, tagMap, allCmaps);
    if (text.trim()) extractedChunks.push(text);
  }

  const extractedText = normalizeUnicodeDashes(extractedChunks.join("\n"));
  const normalizedText = extractedText.replace(/\s+/g, " ").trim();
  const compactText = normalizedText.replace(/\s+/g, "").toLowerCase();

  const foundReportNumbers = Array.from(
    new Set(
      [
        ...(normalizedText.match(REPORT_NUMBER_GLOBAL_RE) ?? []),
        ...(compactText.match(/sgi\/[0-9]{4}-[0-9]{2}\/[a-z0-9]{2,5}\/[0-9]{5,}/gi) ?? []),
        ...(normalizeUnicodeDashes(latin).match(REPORT_NUMBER_GLOBAL_RE) ?? []),
      ].map((r) => r.toUpperCase())
    )
  );
  const foundVerificationIds = Array.from(
    new Set(
      [
        ...Array.from(normalizedText.matchAll(VERIFY_URL_GLOBAL_RE)).map((m) =>
          m[1].toLowerCase()
        ),
        ...Array.from(compactText.matchAll(/\/verify\/([a-f0-9]{32})/gi)).map((m) =>
          m[1].toLowerCase()
        ),
        ...Array.from(latin.matchAll(VERIFY_URL_GLOBAL_RE)).map((m) => m[1].toLowerCase()),
      ]
    )
  );

  return {
    extractedText,
    normalizedText,
    compactText,
    foundReportNumbers,
    foundVerificationIds,
    streamCount: allStreams.length,
    cmapCount: allCmaps.length,
    hasTextOperators,
  };
}

export function compactPdfMatchToken(raw: string): string {
  return normalizeUnicodeDashes(String(raw ?? ""))
    .replace(/\s+/g, "")
    .trim()
    .toLowerCase();
}

const SUBJECT_GRADE_POINTS: Record<string, number | null> = {
  S: 10,
  "A+": 9,
  A: 8,
  "B+": 7,
  B: 6.5,
  "C+": 6,
  C: 5,
  U: 0,
  SC: 0,
  AB: null,
  WH: null,
  WC: null,
};

function round2Mark(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const rounded = Math.round((n + Math.sign(n) * 1e-12) * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function getGradePointValue(grade: unknown): number | null {
  if (!grade) return null;
  const clean = String(grade).trim().toUpperCase();
  return Object.prototype.hasOwnProperty.call(SUBJECT_GRADE_POINTS, clean)
    ? SUBJECT_GRADE_POINTS[clean]
    : null;
}

function sortSubjectRecordsDefaultOrder<T extends Record<string, any>>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const aInt = a.is_internal !== false ? 1 : 0;
    const bInt = b.is_internal !== false ? 1 : 0;
    if (aInt !== bInt) return bInt - aInt;

    const aCr = Number.isFinite(Number(a.credits)) ? Number(a.credits) : 0;
    const bCr = Number.isFinite(Number(b.credits)) ? Number(b.credits) : 0;
    if (aCr !== bCr) return bCr - aCr;

    const aCode = String(a.code ?? "").trim().toUpperCase();
    const bCode = String(b.code ?? "").trim().toUpperCase();
    const codeCmp = aCode.localeCompare(bCode);
    if (codeCmp !== 0) return codeCmp;

    const aName = String(a.full_name ?? a.name ?? "").trim();
    const bName = String(b.full_name ?? b.name ?? "").trim();
    return aName.localeCompare(bName);
  });
}

function formatCatDisplayAndRaw(
  stateRaw: unknown,
  marksRaw: unknown,
  maxMarks: number
): { displayToken: string; rawVal: number | null; normScore: number | null } {
  const state = String(stateRaw ?? "NOT_PUBLISHED").trim().toUpperCase();
  if (state === "PUBLISHED" && marksRaw !== null && marksRaw !== undefined && marksRaw !== "") {
    const num = Number(marksRaw);
    if (Number.isFinite(num) && num >= 0) {
      const safeMax = Number.isFinite(maxMarks) && maxMarks > 0 ? maxMarks : 100;
      const norm = round2Mark((num / safeMax) * 100);
      return { displayToken: String(norm).toLowerCase(), rawVal: num, normScore: norm };
    }
  }
  if (state === "ABSENT" || state === "AB") {
    return { displayToken: "ab", rawVal: 0, normScore: 0 };
  }
  if (state === "NIL") {
    return { displayToken: "nil", rawVal: null, normScore: null };
  }
  return { displayToken: "-", rawVal: null, normScore: null };
}

function tokensMatchInRowWindow(windowCompact: string, tokens: string[]): boolean {
  const expectedAll = tokens.join("");
  if (windowCompact.startsWith(expectedAll)) return true;

  const nonDashTokens = tokens.filter((t) => t !== "-" && t.length > 0);
  if (nonDashTokens.length === 0) return true;

  const windowNoDash = windowCompact.replace(/-/g, "");
  const expectedNoDash = nonDashTokens.join("");
  if (windowNoDash.startsWith(expectedNoDash)) return true;

  // Fallback for multi-page / wrapped headers inside a row slice: match all non-dash tokens sequentially
  let cursor = 0;
  for (const tok of nonDashTokens) {
    const idx = windowNoDash.indexOf(tok, cursor);
    if (idx < 0) return false;
    cursor = idx + tok.length;
  }
  return true;
}

export interface SubjectMarkVerifyResult {
  ok: boolean;
  reason?: string;
}

/**
 * Verifies printed semester subject marks, CAT/CA totals, grades, grade points, SGPA/CGPA,
 * and verified semester KPIs in extracted PDF compact text against live database records.
 */
export function verifySemesterMarksInPdfText(params: {
  compactText: string;
  reportType: string;
  semesterNo: number | null;
  subjectRows: Array<Record<string, any>>;
  academicsRows: Array<Record<string, any>>;
  workflowRows: Array<Record<string, any>>;
  defaultMax?: { cat1Max?: number; cat2Max?: number; cat3Max?: number; caMax?: number };
}): SubjectMarkVerifyResult {
  const {
    compactText,
    reportType,
    semesterNo,
    subjectRows,
    academicsRows,
    workflowRows,
    defaultMax,
  } = params;

  const wfBySem = new Map<number, Record<string, any>>();
  for (const wf of workflowRows) {
    const sem = Number(wf.semester_no ?? 0);
    if (sem > 0) wfBySem.set(sem, wf);
  }

  const getSemMaxConfig = (sem: number) => {
    const wf = wfBySem.get(sem);
    const resolveMax = (val: unknown, fallback: number) => {
      const n = Number(val);
      return Number.isFinite(n) && n > 0 ? n : fallback;
    };
    return {
      cat1Max: resolveMax(wf?.cat1_max_marks, resolveMax(defaultMax?.cat1Max, 50)),
      cat2Max: resolveMax(wf?.cat2_max_marks, resolveMax(defaultMax?.cat2Max, 50)),
      cat3Max: resolveMax(wf?.cat3_max_marks, resolveMax(defaultMax?.cat3Max, 100)),
      caMax: resolveMax(wf?.ca_max_marks, resolveMax(defaultMax?.caMax, 100)),
    };
  };

  const validSubjects = subjectRows.filter(
    (s) =>
      typeof s.code === "string" &&
      s.code.trim().length > 0 &&
      String(s.credit_status ?? "").toUpperCase() !== "REMOVED"
  );

  if (reportType === "semester_academic" && semesterNo !== null) {
    const activeAcad = academicsRows.find(
      (a) => Number(a.semester_no) === semesterNo && a.is_current !== false && !a.invalidated_at
    );
    if (activeAcad) {
      const kpiTokens: Array<{ label: string; value: string }> = [];
      if (activeAcad.attendance_pct !== null && activeAcad.attendance_pct !== undefined) {
        kpiTokens.push({
          label: "Attendance %",
          value: `${Number(activeAcad.attendance_pct).toFixed(1)}%`,
        });
      }
      const pillarCols = [
        "academic_score",
        "skills_score",
        "projects_score",
        "activities_score",
        "discipline_score",
      ];
      for (const col of pillarCols) {
        if (activeAcad[col] !== null && activeAcad[col] !== undefined) {
          kpiTokens.push({
            label: "SGI Component Scores",
            value: Number(activeAcad[col]).toFixed(2),
          });
        }
      }
      for (const kpi of kpiTokens) {
        if (!compactText.includes(compactPdfMatchToken(kpi.value))) {
          return {
            ok: false,
            reason: `${kpi.label} inside the uploaded PDF do not match the official approved database record.`,
          };
        }
      }
    }

    const semWf = wfBySem.get(semesterNo);
    const semSubjectsAll = sortSubjectRecordsDefaultOrder(
      validSubjects.filter((s) => {
        if (Number(s.semester_no) !== semesterNo) return false;
        if (semWf?.id && s.workflow_id && String(s.workflow_id) !== String(semWf.id)) {
          return false;
        }
        return true;
      })
    );

    if (semSubjectsAll.length > 0) {
      const maxCfg = getSemMaxConfig(semesterNo);
      const codePositions: Array<{ sub: Record<string, any>; idx: number; codeTok: string }> = [];
      const tableAnchor = compactText.indexOf("subjectmarks");
      let cursor = tableAnchor >= 0 ? tableAnchor : 0;

      for (const sub of semSubjectsAll) {
        const codeTok = compactPdfMatchToken(String(sub.code));
        const pos = compactText.indexOf(codeTok, cursor);
        if (pos < 0) {
          return {
            ok: false,
            reason: `Semester subject marks table is missing or altered for subject ${String(sub.code).toUpperCase()}.`,
          };
        }
        codePositions.push({ sub, idx: pos, codeTok });
        cursor = pos + codeTok.length;
      }

      let cat1Total = 0;
      let cat1MaxSum = 0;
      let cat2Total = 0;
      let cat2MaxSum = 0;
      let cat3Total = 0;
      let cat3MaxSum = 0;
      let totalCredits = 0;
      let gradedCredits = 0;
      let totalCreditPoints = 0;

      for (let i = 0; i < codePositions.length; i++) {
        const { sub, idx, codeTok } = codePositions[i];
        const nextIdx =
          i + 1 < codePositions.length
            ? codePositions[i + 1].idx
            : Math.min(compactText.length, idx + 260);
        const rowWindow = compactText.slice(idx, nextIdx);

        const credits = Number.isFinite(Number(sub.credits)) ? Number(sub.credits) : 0;
        totalCredits += credits;
        const isInternal = sub.is_internal !== false;
        const tokens: string[] = [codeTok, String(credits)];

        if (isInternal) {
          const c1 = formatCatDisplayAndRaw(sub.cat1_state, sub.cat1_marks, maxCfg.cat1Max);
          const c2 = formatCatDisplayAndRaw(sub.cat2_state, sub.cat2_marks, maxCfg.cat2Max);
          const c3 = formatCatDisplayAndRaw(sub.cat3_state, sub.cat3_marks, maxCfg.cat3Max);
          tokens.push(c1.displayToken, c2.displayToken, c3.displayToken);

          let subRawTotal = 0;
          let subMaxSum = 0;
          let conducted = 0;
          if (c1.rawVal !== null) {
            conducted += 1;
            subRawTotal += c1.rawVal;
            subMaxSum += maxCfg.cat1Max;
            if (credits > 0) {
              cat1Total += c1.rawVal;
              cat1MaxSum += maxCfg.cat1Max;
            }
          }
          if (c2.rawVal !== null) {
            conducted += 1;
            subRawTotal += c2.rawVal;
            subMaxSum += maxCfg.cat2Max;
            if (credits > 0) {
              cat2Total += c2.rawVal;
              cat2MaxSum += maxCfg.cat2Max;
            }
          }
          if (c3.rawVal !== null) {
            conducted += 1;
            subRawTotal += c3.rawVal;
            subMaxSum += maxCfg.cat3Max;
            if (credits > 0) {
              cat3Total += c3.rawVal;
              cat3MaxSum += maxCfg.cat3Max;
            }
          }

          if (conducted > 0 && subMaxSum > 0) {
            const subTotalRounded = round2Mark(subRawTotal);
            const subPct = round2Mark((subRawTotal / subMaxSum) * 100);
            tokens.push(String(subTotalRounded).toLowerCase(), `${subPct}%`);
          } else {
            tokens.push("-", "-");
          }
        } else {
          tokens.push("nointernal");
        }

        if (sub.final_ca_marks !== null && sub.final_ca_marks !== undefined && sub.final_ca_marks !== "") {
          const caScored = Number.parseFloat(String(sub.final_ca_marks));
          const caMaxRaw =
            sub.final_ca_max_marks !== null && sub.final_ca_max_marks !== undefined
              ? Number.parseFloat(String(sub.final_ca_max_marks))
              : NaN;
          const subCaMax = Number.isFinite(caMaxRaw) && caMaxRaw > 0 ? caMaxRaw : maxCfg.caMax;
          if (Number.isFinite(caScored)) {
            tokens.push(`${caScored}/${subCaMax}`.toLowerCase());
            if (subCaMax > 0 && caScored >= 0 && caScored <= subCaMax) {
              tokens.push(`${round2Mark((caScored / subCaMax) * 100)}%`);
            } else {
              tokens.push("-");
            }
          } else {
            tokens.push("-", "-");
          }
        } else {
          tokens.push("-", "-");
        }

        if (sub.grade && String(sub.grade).trim()) {
          const gStr = String(sub.grade).trim().toUpperCase();
          const gp = getGradePointValue(gStr);
          const crGp = gp !== null ? round2Mark(credits * gp) : null;
          if (gp !== null) {
            gradedCredits += credits;
            totalCreditPoints += credits * gp;
          }
          tokens.push(
            compactPdfMatchToken(gStr),
            gp !== null ? String(gp) : "-",
            crGp !== null ? String(crGp) : "-"
          );
        } else {
          tokens.push("-", "-", "-");
        }

        if (!tokensMatchInRowWindow(rowWindow, tokens)) {
          return {
            ok: false,
            reason: `Semester marks for ${String(sub.code).toUpperCase()} inside the uploaded PDF do not match the official approved record.`,
          };
        }
      }

      const roundedGradedCredits = round2Mark(gradedCredits);
      const roundedTotalCrPts = round2Mark(totalCreditPoints);
      if (roundedGradedCredits > 0) {
        const sgpaVal = round2Mark(roundedTotalCrPts / roundedGradedCredits);
        const sgpaToken = compactPdfMatchToken(
          `SGPA (${roundedTotalCrPts} / ${roundedGradedCredits}) = ${sgpaVal.toFixed(2)}`
        );
        if (!compactText.includes(sgpaToken)) {
          return {
            ok: false,
            reason: "Semester SGPA or total credit points inside the uploaded PDF do not match official records.",
          };
        }
      }

      if (cat1MaxSum > 0) {
        const c1Pct = round2Mark((round2Mark(cat1Total) / cat1MaxSum) * 100);
        if (!compactText.includes(compactPdfMatchToken(`CAT 1 Total ${c1Pct} / 100`))) {
          return {
            ok: false,
            reason: "CAT 1 overall total inside the uploaded PDF does not match official records.",
          };
        }
      }
      if (cat2MaxSum > 0) {
        const c2Pct = round2Mark((round2Mark(cat2Total) / cat2MaxSum) * 100);
        if (!compactText.includes(compactPdfMatchToken(`CAT 2 Total ${c2Pct} / 100`))) {
          return {
            ok: false,
            reason: "CAT 2 overall total inside the uploaded PDF does not match official records.",
          };
        }
      }
      if (cat3MaxSum > 0) {
        const c3Pct = round2Mark((round2Mark(cat3Total) / cat3MaxSum) * 100);
        if (!compactText.includes(compactPdfMatchToken(`CAT 3 Total ${c3Pct} / 100`))) {
          return {
            ok: false,
            reason: "CAT 3 overall total inside the uploaded PDF does not match official records.",
          };
        }
      }
      void totalCredits;
    }
  } else if (reportType === "cat_performance" && semesterNo !== null) {
    const semWf = wfBySem.get(semesterNo);
    const semSubjectsAll = sortSubjectRecordsDefaultOrder(
      validSubjects.filter((s) => {
        if (Number(s.semester_no) !== semesterNo) return false;
        if (semWf?.id && s.workflow_id && String(s.workflow_id) !== String(semWf.id)) {
          return false;
        }
        return true;
      })
    );

    if (semSubjectsAll.length > 0) {
      const maxCfg = getSemMaxConfig(semesterNo);
      const codePositions: Array<{ sub: Record<string, any>; idx: number; codeTok: string }> = [];
      const tableAnchor = compactText.indexOf("subjectmarks");
      let cursor = tableAnchor >= 0 ? tableAnchor : 0;

      for (const sub of semSubjectsAll) {
        const codeTok = compactPdfMatchToken(String(sub.code));
        const pos = compactText.indexOf(codeTok, cursor);
        if (pos < 0) {
          return {
            ok: false,
            reason: `CAT report table in the uploaded PDF is missing subject ${String(sub.code).toUpperCase()}.`,
          };
        }
        codePositions.push({ sub, idx: pos, codeTok });
        cursor = pos + codeTok.length;
      }

      for (let i = 0; i < codePositions.length; i++) {
        const { sub, idx } = codePositions[i];
        const nextIdx =
          i + 1 < codePositions.length
            ? codePositions[i + 1].idx
            : Math.min(compactText.length, idx + 220);
        const rowWindow = compactText.slice(idx, nextIdx);
        const expectedParts: string[] = [];

        if (sub.is_internal !== false) {
          const c1 = formatCatDisplayAndRaw(sub.cat1_state, sub.cat1_marks, maxCfg.cat1Max);
          const c2 = formatCatDisplayAndRaw(sub.cat2_state, sub.cat2_marks, maxCfg.cat2Max);
          const c3 = formatCatDisplayAndRaw(sub.cat3_state, sub.cat3_marks, maxCfg.cat3Max);
          expectedParts.push(c1.displayToken, c2.displayToken, c3.displayToken);

          let subRawTotal = 0;
          let subMaxSum = 0;
          let conducted = 0;
          if (c1.rawVal !== null) {
            conducted += 1;
            subRawTotal += c1.rawVal;
            subMaxSum += maxCfg.cat1Max;
          }
          if (c2.rawVal !== null) {
            conducted += 1;
            subRawTotal += c2.rawVal;
            subMaxSum += maxCfg.cat2Max;
          }
          if (c3.rawVal !== null) {
            conducted += 1;
            subRawTotal += c3.rawVal;
            subMaxSum += maxCfg.cat3Max;
          }
          expectedParts.push(
            conducted > 0 && subMaxSum > 0
              ? `${round2Mark((subRawTotal / subMaxSum) * 100)}%`
              : "nc"
          );
        } else {
          expectedParts.push("nointernal");
        }

        if (sub.final_ca_marks !== null && sub.final_ca_marks !== undefined && sub.final_ca_marks !== "") {
          const caScored = Number.parseFloat(String(sub.final_ca_marks));
          const caMaxRaw =
            sub.final_ca_max_marks !== null && sub.final_ca_max_marks !== undefined
              ? Number.parseFloat(String(sub.final_ca_max_marks))
              : NaN;
          const subCaMax = Number.isFinite(caMaxRaw) && caMaxRaw > 0 ? caMaxRaw : maxCfg.caMax;
          if (Number.isFinite(caScored) && subCaMax > 0 && caScored >= 0 && caScored <= subCaMax) {
            expectedParts.push(`${round2Mark((caScored / subCaMax) * 100)}%`);
          }
        }

        let rCursor = 0;
        for (const tok of expectedParts.filter((t) => t !== "-")) {
          const foundAt = rowWindow.indexOf(tok, rCursor);
          if (foundAt < 0) {
            return {
              ok: false,
              reason: `CAT marks for ${String(sub.code).toUpperCase()} inside the uploaded PDF do not match official records.`,
            };
          }
          rCursor = foundAt + tok.length;
        }
      }
    }
  } else if (reportType === "subject_performance") {
    const verifiedSemSet = new Set<number>(
      academicsRows
        .filter(
          (a) =>
            a.is_current !== false &&
            !a.invalidated_at &&
            String(a.approval_status ?? "").toUpperCase() === "VERIFIED" &&
            a.final_sgi !== null &&
            a.final_sgi !== undefined
        )
        .map((a) => Number(a.semester_no))
    );
    const reportSubjects = Array.from(verifiedSemSet)
      .sort((a, b) => a - b)
      .flatMap((semNo) => {
        const semWf = wfBySem.get(semNo);
        return sortSubjectRecordsDefaultOrder(
          validSubjects.filter(
            (s) =>
              Number(s.semester_no) === semNo &&
              (!semWf?.id || !s.workflow_id || String(s.workflow_id) === String(semWf.id))
          )
        );
      });

    if (reportSubjects.length > 0) {
      const summaryAnchor = compactText.indexOf("allsubjectssummary");
      let tableCursor = summaryAnchor >= 0 ? summaryAnchor : 0;
      let totalCredits = 0;
      let gradedCredits = 0;
      let totalCreditPoints = 0;

      for (const sub of reportSubjects) {
        const semNo = Number(sub.semester_no);
        const maxCfg = getSemMaxConfig(semNo);
        const credits = Number.isFinite(Number(sub.credits)) ? Number(sub.credits) : 0;
        totalCredits += credits;

        const semMarker = `sem${semNo}`;
        const semPos = compactText.indexOf(semMarker, tableCursor);
        if (semPos < 0) {
          return {
            ok: false,
            reason: `All Subject Performance table in the uploaded PDF is missing Semester ${semNo} subject marks.`,
          };
        }

        const rowWindow = compactText.slice(semPos, Math.min(compactText.length, semPos + 140));

        const rowTokens: string[] = [semMarker];
        if (sub.is_internal !== false) {
          const c1 = formatCatDisplayAndRaw(sub.cat1_state, sub.cat1_marks, maxCfg.cat1Max);
          const c2 = formatCatDisplayAndRaw(sub.cat2_state, sub.cat2_marks, maxCfg.cat2Max);
          const c3 = formatCatDisplayAndRaw(sub.cat3_state, sub.cat3_marks, maxCfg.cat3Max);
          let rawTot = 0;
          let maxTot = 0;
          let conducted = 0;
          for (const [cell, mx] of [
            [c1, maxCfg.cat1Max],
            [c2, maxCfg.cat2Max],
            [c3, maxCfg.cat3Max],
          ] as const) {
            if (cell.rawVal !== null) {
              conducted += 1;
              rawTot += cell.rawVal;
              maxTot += mx;
            }
          }
          rowTokens.push(
            conducted > 0 && maxTot > 0 ? String(round2Mark((rawTot / maxTot) * 100)) : "nc"
          );
        } else {
          rowTokens.push("nc");
        }

        if (sub.final_ca_marks !== null && sub.final_ca_marks !== undefined && sub.final_ca_marks !== "") {
          const caScored = Number.parseFloat(String(sub.final_ca_marks));
          const caMaxRaw =
            sub.final_ca_max_marks !== null && sub.final_ca_max_marks !== undefined
              ? Number.parseFloat(String(sub.final_ca_max_marks))
              : NaN;
          const subCaMax = Number.isFinite(caMaxRaw) && caMaxRaw > 0 ? caMaxRaw : maxCfg.caMax;
          if (Number.isFinite(caScored)) {
            rowTokens.push(`${caScored}/${subCaMax}`.toLowerCase());
            rowTokens.push(
              subCaMax > 0 && caScored >= 0 && caScored <= subCaMax
                ? `${round2Mark((caScored / subCaMax) * 100)}%`
                : "-"
            );
          } else {
            rowTokens.push("-", "-");
          }
        } else {
          rowTokens.push("-", "-");
        }

        if (sub.grade && String(sub.grade).trim()) {
          const gStr = String(sub.grade).trim().toUpperCase();
          const gp = getGradePointValue(gStr);
          const crGp = gp !== null ? round2Mark(credits * gp) : null;
          if (gp !== null) {
            gradedCredits += credits;
            totalCreditPoints += credits * gp;
          }
          rowTokens.push(
            compactPdfMatchToken(gStr),
            String(credits),
            gp !== null ? String(gp) : "-",
            crGp !== null ? String(crGp) : "-"
          );
        } else {
          rowTokens.push("-", String(credits), "-", "-");
        }

        if (!tokensMatchInRowWindow(rowWindow, rowTokens)) {
          return {
            ok: false,
            reason: `Subject marks for Semester ${semNo} inside the uploaded PDF do not match official records.`,
          };
        }
        tableCursor =
          semPos +
          Math.max(
            semMarker.length,
            rowTokens.filter((t) => t !== "-").join("").length
          );
      }

      const roundedCrPts = round2Mark(totalCreditPoints);
      const roundedGradedCr = round2Mark(gradedCredits);
      if (roundedGradedCr > 0) {
        const computedCgpa = round2Mark(roundedCrPts / roundedGradedCr);
        if (!compactText.includes(compactPdfMatchToken(`CGPA: ${computedCgpa.toFixed(2)}`))) {
          return {
            ok: false,
            reason: "Cumulative CGPA inside the uploaded PDF does not match official subject grade points.",
          };
        }
      }
      void totalCredits;
    }
  } else if (reportType === "overall_sgi" || reportType === "gpa_history") {
    const verifiedAcads = academicsRows
      .filter(
        (a) =>
          a.is_current !== false &&
          !a.invalidated_at &&
          String(a.approval_status ?? "").toUpperCase() === "VERIFIED" &&
          a.final_sgi !== null &&
          a.final_sgi !== undefined
      )
      .sort((a, b) => Number(a.semester_no ?? 0) - Number(b.semester_no ?? 0));

    for (const acad of verifiedAcads) {
      const checks: string[] = [Number(acad.final_sgi).toFixed(2)];
      if (acad.gpa !== null && acad.gpa !== undefined && Number(acad.gpa) > 0) {
        checks.push(Number(acad.gpa).toFixed(2));
      }
      if (acad.cgpa !== null && acad.cgpa !== undefined && Number(acad.cgpa) > 0) {
        checks.push(Number(acad.cgpa).toFixed(2));
      }
      if (
        reportType === "overall_sgi" &&
        acad.attendance_pct !== null &&
        acad.attendance_pct !== undefined
      ) {
        checks.push(`${Number(acad.attendance_pct).toFixed(1)}%`);
      }
      for (const tok of checks) {
        if (!compactText.includes(compactPdfMatchToken(tok))) {
          return {
            ok: false,
            reason: `Semester ${acad.semester_no} academic summary inside the uploaded PDF does not match official records.`,
          };
        }
      }
    }
  }

  return { ok: true };
}

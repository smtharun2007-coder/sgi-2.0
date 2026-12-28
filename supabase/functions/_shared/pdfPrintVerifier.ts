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

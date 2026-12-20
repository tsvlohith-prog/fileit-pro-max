import JSZip from "jszip";

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface ParsedDocumentResult {
  html: string;
  rawText: string;
  objectUrls: string[];
  formatLabel: string;
  chapters?: { title: string; html: string }[];
  warning?: string;
}

/**
 * Strips script/event/dangerous nodes from parsed document HTML before rendering.
 */
export function sanitizeDocumentHtml(rawHtml: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, "text/html");
  doc.querySelectorAll("script, style, iframe, object, embed, link[rel='stylesheet']").forEach((el) => el.remove());
  doc.querySelectorAll("*").forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim().toLowerCase();
      if (name.startsWith("on")) {
        el.removeAttribute(attr.name);
      } else if ((name === "href" || name === "src" || name === "xlink:href") && val.startsWith("javascript:")) {
        el.removeAttribute(attr.name);
      }
    }
  });
  return doc.body.innerHTML;
}

/**
 * Extracts readable text runs from legacy binary Microsoft Word (.doc) OLE2 files.
 */
export function parseLegacyDocBinary(arrayBuffer: ArrayBuffer): ParsedDocumentResult {
  const bytes = new Uint8Array(arrayBuffer);
  const runs: string[] = [];

  // Attempt UTF-16LE extraction (Word 97-2003 stores most body text in UTF-16LE)
  const utf16Runs: string[] = [];
  let current = "";
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const code = bytes[i] | (bytes[i + 1] << 8);
    if (
      (code >= 32 && code <= 126) ||
      code === 9 ||
      code === 10 ||
      code === 13 ||
      (code >= 0x00a0 && code <= 0x024f) ||
      (code >= 0x2010 && code <= 0x2027)
    ) {
      current += String.fromCharCode(code);
    } else {
      if (current.trim().length >= 24 && /[a-zA-Z]{3,}/.test(current)) {
        utf16Runs.push(current.trim());
      }
      current = "";
    }
  }
  if (current.trim().length >= 24 && /[a-zA-Z]{3,}/.test(current)) {
    utf16Runs.push(current.trim());
  }

  // Fallback ASCII/Latin-1 extraction
  const asciiRuns: string[] = [];
  let asciiBuf = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if ((b >= 32 && b <= 126) || b === 10 || b === 13 || b === 9) {
      asciiBuf += String.fromCharCode(b);
    } else {
      if (asciiBuf.trim().length >= 20 && /[a-zA-Z]{3,}/.test(asciiBuf)) {
        asciiRuns.push(asciiBuf.trim());
      }
      asciiBuf = "";
    }
  }
  if (asciiBuf.trim().length >= 20 && /[a-zA-Z]{3,}/.test(asciiBuf)) {
    asciiRuns.push(asciiBuf.trim());
  }

  // Filter obvious Word OLE metadata noise
  const noise = /^(Root Entry|WordDocument|SummaryInformation|DocumentSummaryInformation|Normal\.dotm|Times New Roman|Calibri|Cambria|Courier New|Microsoft Office Word|CompObj|1Table|0Table|Data|MSWordDoc|bjbj)/i;
  const chosen = utf16Runs.join(" ").length >= asciiRuns.join(" ").length * 0.6 ? utf16Runs : asciiRuns;

  const seen = new Set<string>();
  for (const run of chosen) {
    const parts = run.split(/[\r\n]+/).map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
    for (const part of parts) {
      if (part.length < 4) continue;
      if (noise.test(part)) continue;
      const alphaRatio = (part.match(/[a-zA-Z0-9\s.,!?;:'"()\-]/g)?.length ?? 0) / part.length;
      if (alphaRatio < 0.72) continue;
      if (!seen.has(part)) {
        seen.add(part);
        runs.push(part);
      }
    }
  }

  const rawText = runs.join("\n\n");
  const html =
    runs.length > 0
      ? runs.map((p) => `<p>${escapeHtml(p)}</p>`).join("\n")
      : `<p><em>No readable text paragraphs could be extracted from this legacy .doc binary.</em></p>`;

  return {
    html,
    rawText,
    objectUrls: [],
    formatLabel: "Legacy Word (.doc)",
    warning: "Legacy binary .doc preview extracts readable text locally in your browser. Complex tables or embedded graphics may not appear identically to Word.",
  };
}

/**
 * Pure client-side RTF parser converting common RTF controls into clean HTML.
 */
export function parseRtfToHtml(rtfInput: string): ParsedDocumentResult {
  const skipDestinations = new Set([
    "fonttbl", "colortbl", "stylesheet", "info", "pict", "object",
    "header", "footer", "headerl", "headerr", "footerl", "footerr",
    "generator", "datastore", "themedata", "colorschememapping",
    "latentstyles", "xmlnstbl", "listtable", "listoverridetable", "revtbl",
  ]);

  let i = 0;
  const len = rtfInput.length;
  interface StyleState {
    bold: boolean;
    italic: boolean;
    underline: boolean;
    skip: boolean;
  }
  const stack: StyleState[] = [];
  let state: StyleState = { bold: false, italic: false, underline: false, skip: false };
  let output = "";
  let rawText = "";
  let pendingSkipGroup = false;

  const pushChar = (ch: string) => {
    if (state.skip) return;
    rawText += ch;
    let wrapped = escapeHtml(ch);
    if (state.bold) wrapped = `<strong>${wrapped}</strong>`;
    if (state.italic) wrapped = `<em>${wrapped}</em>`;
    if (state.underline) wrapped = `<u>${wrapped}</u>`;
    output += wrapped;
  };

  while (i < len) {
    const ch = rtfInput[i];
    if (ch === "{") {
      stack.push({ ...state });
      pendingSkipGroup = false;
      i++;
      if (rtfInput[i] === "\\" && rtfInput[i + 1] === "*") {
        state.skip = true;
        i += 2;
      }
    } else if (ch === "}") {
      state = stack.pop() || { bold: false, italic: false, underline: false, skip: false };
      pendingSkipGroup = false;
      i++;
    } else if (ch === "\\") {
      i++;
      if (i >= len) break;
      const next = rtfInput[i];
      if (next === "\\" || next === "{" || next === "}") {
        pushChar(next);
        i++;
      } else if (next === "'") {
        const hex = rtfInput.slice(i + 1, i + 3);
        const code = parseInt(hex, 16);
        if (!Number.isNaN(code)) {
          pushChar(String.fromCharCode(code));
        }
        i += 3;
      } else if (next === "~") {
        pushChar(" ");
        i++;
      } else if (next === "\n" || next === "\r") {
        if (!state.skip) {
          output += "<br />";
          rawText += "\n";
        }
        i++;
      } else if (/[a-zA-Z]/.test(next)) {
        let word = "";
        while (i < len && /[a-zA-Z]/.test(rtfInput[i])) {
          word += rtfInput[i++];
        }
        let paramStr = "";
        if (i < len && (rtfInput[i] === "-" || /[0-9]/.test(rtfInput[i]))) {
          paramStr += rtfInput[i++];
          while (i < len && /[0-9]/.test(rtfInput[i])) {
            paramStr += rtfInput[i++];
          }
        }
        if (i < len && rtfInput[i] === " ") i++;

        if (skipDestinations.has(word)) {
          state.skip = true;
          pendingSkipGroup = true;
          continue;
        }
        if (pendingSkipGroup || state.skip) continue;

        const param = paramStr ? parseInt(paramStr, 10) : undefined;
        switch (word) {
          case "par":
          case "line":
            output += "</p><p>";
            rawText += "\n";
            break;
          case "tab":
            pushChar("\t");
            break;
          case "b":
            state.bold = param !== 0;
            break;
          case "i":
            state.italic = param !== 0;
            break;
          case "ul":
            state.underline = param !== 0;
            break;
          case "ulnone":
            state.underline = false;
            break;
          case "u":
            if (typeof param === "number") {
              const code = param < 0 ? param + 65536 : param;
              pushChar(String.fromCharCode(code));
              if (i < len && rtfInput[i] === "?") i++;
            }
            break;
          default:
            break;
        }
      } else {
        i++;
      }
    } else if (ch === "\r" || ch === "\n") {
      i++;
    } else {
      pushChar(ch);
      i++;
    }
  }

  const html = sanitizeDocumentHtml(`<p>${output}</p>`)
    .replace(/<p>\s*<\/p>/g, "");

  return {
    html: html || "<p><em>Empty RTF document.</em></p>",
    rawText: rawText.trim(),
    objectUrls: [],
    formatLabel: "Rich Text (.rtf)",
  };
}

/**
 * Pure client-side OpenDocument Text (.odt) parser using JSZip + DOMParser.
 */
export async function parseOdtToHtml(arrayBuffer: ArrayBuffer): Promise<ParsedDocumentResult> {
  const zip = await JSZip.loadAsync(arrayBuffer);
  const contentFile = zip.file("content.xml");
  if (!contentFile) {
    throw new Error("Invalid ODT archive: content.xml not found.");
  }
  const xmlText = await contentFile.async("text");
  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(xmlText, "application/xml");
  const objectUrls: string[] = [];

  const renderInline = async (node: Node): Promise<string> => {
    if (node.nodeType === Node.TEXT_NODE) {
      return escapeHtml(node.textContent || "");
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const el = node as Element;
    const local = el.localName;

    if (local === "line-break") return "<br />";
    if (local === "tab") return "&emsp;";
    if (local === "s") {
      const count = parseInt(el.getAttribute("text:c") || "1", 10);
      return "&nbsp;".repeat(Math.min(count, 16));
    }
    if (local === "image") {
      const href = el.getAttribute("xlink:href") || el.getAttribute("href");
      if (href) {
        const media = zip.file(href);
        if (media) {
          const blob = await media.async("blob");
          const objUrl = URL.createObjectURL(blob);
          objectUrls.push(objUrl);
          return `<img src="${objUrl}" alt="Embedded image" style="max-width:100%;height:auto;border-radius:8px;margin:12px 0;" />`;
        }
      }
      return "";
    }

    const innerParts: string[] = [];
    for (const child of Array.from(el.childNodes)) {
      innerParts.push(await renderInline(child));
    }
    const inner = innerParts.join("");

    if (local === "a") {
      const href = el.getAttribute("xlink:href") || "#";
      const safeHref = /^https?:/i.test(href) ? escapeHtml(href) : "#";
      return `<a href="${safeHref}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
    }
    return inner;
  };

  const renderBlock = async (el: Element): Promise<string> => {
    const local = el.localName;
    if (local === "h") {
      const level = Math.min(4, Math.max(1, parseInt(el.getAttribute("text:outline-level") || "2", 10)));
      const parts = await Promise.all(Array.from(el.childNodes).map(renderInline));
      return `<h${level}>${parts.join("")}</h${level}>`;
    }
    if (local === "p") {
      const parts = await Promise.all(Array.from(el.childNodes).map(renderInline));
      const content = parts.join("");
      return content.trim() ? `<p>${content}</p>` : "";
    }
    if (local === "list") {
      const items: string[] = [];
      for (const li of Array.from(el.children)) {
        if (li.localName === "list-item") {
          const inner = await Promise.all(Array.from(li.children).map(renderBlock));
          items.push(`<li>${inner.join("")}</li>`);
        }
      }
      return `<ul>${items.join("")}</ul>`;
    }
    if (local === "table") {
      const rows: string[] = [];
      for (const row of Array.from(el.children)) {
        if (row.localName === "table-row") {
          const cells: string[] = [];
          for (const cell of Array.from(row.children)) {
            if (cell.localName === "table-cell") {
              const inner = await Promise.all(Array.from(cell.children).map(renderBlock));
              cells.push(`<td>${inner.join("")}</td>`);
            }
          }
          rows.push(`<tr>${cells.join("")}</tr>`);
        }
      }
      return `<table><tbody>${rows.join("")}</tbody></table>`;
    }
    return "";
  };

  const officeText = xmlDoc.getElementsByTagNameNS("*", "text")[0];
  const blocks: string[] = [];
  if (officeText) {
    for (const child of Array.from(officeText.children)) {
      const rendered = await renderBlock(child);
      if (rendered) blocks.push(rendered);
    }
  }

  const html = sanitizeDocumentHtml(blocks.join("\n"));
  const temp = new DOMParser().parseFromString(html, "text/html");
  const rawText = temp.body.textContent?.trim() || "";

  return {
    html: html || "<p><em>No text content found in ODT file.</em></p>",
    rawText,
    objectUrls,
    formatLabel: "OpenDocument Text (.odt)",
  };
}

/**
 * Pure client-side EPUB book reader extracting chapters and embedded images.
 */
export async function parseEpubToChapters(arrayBuffer: ArrayBuffer): Promise<ParsedDocumentResult> {
  const zip = await JSZip.loadAsync(arrayBuffer);
  const objectUrls: string[] = [];

  const containerXml = await zip.file("META-INF/container.xml")?.async("text");
  let opfPath = "";
  if (containerXml) {
    const cDoc = new DOMParser().parseFromString(containerXml, "application/xml");
    opfPath = cDoc.querySelector("rootfile")?.getAttribute("full-path") || "";
  }
  if (!opfPath) {
    const foundOpf = Object.keys(zip.files).find((k) => k.toLowerCase().endsWith(".opf"));
    if (!foundOpf) throw new Error("Invalid EPUB package: OPF manifest not found.");
    opfPath = foundOpf;
  }

  const opfDir = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/") + 1) : "";
  const opfText = await zip.file(opfPath)?.async("text");
  if (!opfText) throw new Error("Could not read EPUB package manifest.");

  const opfDoc = new DOMParser().parseFromString(opfText, "application/xml");
  const manifestMap = new Map<string, string>();
  opfDoc.querySelectorAll("manifest > item").forEach((item) => {
    const id = item.getAttribute("id");
    const href = item.getAttribute("href");
    if (id && href) manifestMap.set(id, href);
  });

  const spineIds = Array.from(opfDoc.querySelectorAll("spine > itemref"))
    .map((ref) => ref.getAttribute("idref"))
    .filter((id): id is string => Boolean(id));

  const resolvePath = (baseDir: string, rel: string) => {
    const clean = rel.split("#")[0];
    const parts = (baseDir + clean).split("/");
    const out: string[] = [];
    for (const part of parts) {
      if (!part || part === ".") continue;
      if (part === "..") out.pop();
      else out.push(part);
    }
    return out.join("/");
  };

  const chapters: { title: string; html: string }[] = [];
  const rawParts: string[] = [];

  for (let idx = 0; idx < Math.min(spineIds.length, 40); idx++) {
    const href = manifestMap.get(spineIds[idx]);
    if (!href) continue;
    const chapterPath = resolvePath(opfDir, href);
    const chapterFile = zip.file(chapterPath) || zip.file(decodeURIComponent(chapterPath));
    if (!chapterFile) continue;

    const xhtml = await chapterFile.async("text");
    const doc = new DOMParser().parseFromString(xhtml, "text/html");
    const chapterDir = chapterPath.includes("/") ? chapterPath.slice(0, chapterPath.lastIndexOf("/") + 1) : "";

    // Replace embedded chapter images with revocable Object URLs
    const imgs = Array.from(doc.querySelectorAll("img"));
    for (const img of imgs) {
      const src = img.getAttribute("src");
      if (!src || /^(https?:|data:|blob:)/i.test(src)) continue;
      const imgPath = resolvePath(chapterDir, src);
      const imgEntry = zip.file(imgPath) || zip.file(decodeURIComponent(imgPath));
      if (imgEntry) {
        const blob = await imgEntry.async("blob");
        const objUrl = URL.createObjectURL(blob);
        objectUrls.push(objUrl);
        img.setAttribute("src", objUrl);
      }
    }

    const title =
      doc.querySelector("h1, h2, h3, title")?.textContent?.trim() ||
      `Chapter ${idx + 1}`;
    const html = sanitizeDocumentHtml(doc.body?.innerHTML || "");
    if (!html.trim()) continue;

    chapters.push({ title, html });
    rawParts.push(doc.body?.textContent?.trim() || "");
  }

  return {
    html: chapters[0]?.html || "<p><em>No readable chapters found in EPUB.</em></p>",
    rawText: rawParts.join("\n\n"),
    objectUrls,
    formatLabel: "EPUB eBook",
    chapters,
  };
}

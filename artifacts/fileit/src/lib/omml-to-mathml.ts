import JSZip from "jszip";

export interface MathPlaceholderEntry {
  id: string;
  mathml: string;
  display: boolean;
}

export interface PreparedDocxResult {
  buffer: ArrayBuffer;
  mathMap: Map<string, MathPlaceholderEntry>;
  equationCount: number;
}

const MATH_NS = "http://www.w3.org/1998/Math/MathML";
const WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

// Characters treated as MathML operators (<mo>) rather than identifiers (<mi>)
const OPERATOR_RE =
  /^[+\-−±∓×÷·⋅∗∘•=≠≈≅≡≢∼≃≪≫≤≥<>∝∞∂∇∆∑∏∐∫∬∭∮∯∰⋃⋂∪∩∈∉∋∌⊂⊃⊆⊇⊄⊅⊈⊉∀∃∄∅¬∧∨⊕⊗⊥∥∦→←↔⇒⇐⇔↦↗↘↙↖↑↓⇅⇌⋯…⋮⋱,.;:!?()[\]{}|‖⟨⟩⌊⌋⌈⌉′″‴°%‰^~¯˙¨ˇ˘'`/\\]+$/;

const NUMBER_RE = /^\d+(?:[.,]\d+)*$/;

// Well-known math function names that should render upright
const FUNCTION_NAMES = new Set([
  "sin", "cos", "tan", "cot", "sec", "csc",
  "sinh", "cosh", "tanh", "coth", "sech", "csch",
  "arcsin", "arccos", "arctan", "arccot",
  "asin", "acos", "atan", "log", "ln", "lg", "exp",
  "lim", "limsup", "liminf", "max", "min", "sup", "inf",
  "arg", "det", "dim", "ker", "deg", "gcd", "lcm", "mod",
  "Pr", "Re", "Im", "Tr", "rank", "span", "sgn", "Var", "Cov",
]);

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function localName(node: Node): string {
  const el = node as Element;
  return el.localName || (el.nodeName || "").replace(/^[^:]+:/, "");
}

function getAttr(el: Element, name: string): string | null {
  return (
    el.getAttribute(`m:${name}`) ||
    el.getAttribute(name) ||
    el.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/math", name) ||
    el.getAttributeNS(WORD_NS, name) ||
    null
  );
}

function findChild(parent: Element, name: string): Element | null {
  for (let i = 0; i < parent.childNodes.length; i++) {
    const child = parent.childNodes[i];
    if (child.nodeType === 1 && localName(child) === name) {
      return child as Element;
    }
  }
  return null;
}

function findChildren(parent: Element, name: string): Element[] {
  const out: Element[] = [];
  for (let i = 0; i < parent.childNodes.length; i++) {
    const child = parent.childNodes[i];
    if (child.nodeType === 1 && localName(child) === name) {
      out.push(child as Element);
    }
  }
  return out;
}

function getChildPropVal(parent: Element, propGroup: string, propName: string): string | null {
  const group = findChild(parent, propGroup);
  if (!group) return null;
  const prop = findChild(group, propName);
  if (!prop) return null;
  return getAttr(prop, "val");
}

function getMathVariant(rEl: Element): string | null {
  const rPr = findChild(rEl, "rPr");
  if (!rPr) return null;

  const nor = findChild(rPr, "nor");
  if (nor && getAttr(nor, "val") !== "0" && getAttr(nor, "val") !== "false") {
    return "normal";
  }

  const scr = findChild(rPr, "scr");
  const scrVal = scr ? getAttr(scr, "val") : null;
  const sty = findChild(rPr, "sty");
  const styVal = sty ? getAttr(sty, "val") : null;

  if (scrVal === "script") return styVal === "b" ? "bold-script" : "script";
  if (scrVal === "fraktur") return styVal === "b" ? "bold-fraktur" : "fraktur";
  if (scrVal === "double-struck") return "double-struck";
  if (scrVal === "sans-serif") return styVal === "b" ? "bold-sans-serif" : styVal === "i" ? "sans-serif-italic" : styVal === "bi" ? "sans-serif-bold-italic" : "sans-serif";
  if (scrVal === "monospace") return "monospace";

  if (styVal === "p") return "normal";
  if (styVal === "b") return "bold";
  if (styVal === "i") return "italic";
  if (styVal === "bi") return "bold-italic";

  // Check nested Word formatting <w:rPr>
  const wRpr = findChild(rEl, "rPr");
  if (wRpr) {
    const hasB = Boolean(findChild(wRpr, "b"));
    const hasI = Boolean(findChild(wRpr, "i"));
    if (hasB && hasI) return "bold-italic";
    if (hasB) return "bold";
    if (hasI) return "italic";
  }
  return null;
}

function renderRunText(text: string, variant: string | null): string {
  if (!text) return "";
  const trimmed = text.trim();
  if (!trimmed) {
    // Preserve explicit spacing
    return `<mspace width="0.25em"/>`;
  }

  // Exact single/short function name
  if (FUNCTION_NAMES.has(trimmed) && variant !== "italic") {
    return `<mi mathvariant="normal">${escapeXml(trimmed)}</mi>`;
  }

  if (NUMBER_RE.test(trimmed)) {
    const attr = variant && variant !== "normal" ? ` mathvariant="${variant}"` : "";
    return `<mn${attr}>${escapeXml(trimmed)}</mn>`;
  }

  if (OPERATOR_RE.test(trimmed)) {
    return `<mo>${escapeXml(trimmed)}</mo>`;
  }

  if (variant === "normal") {
    return `<mtext>${escapeXml(text)}</mtext>`;
  }

  // Tokenize mixed strings like "2x+sin(θ)" gracefully so numbers, ops, and vars render naturally
  const tokens = text.match(/(\d+(?:[.,]\d+)*|[a-zA-Z\u0370-\u03FF\u2100-\u214F]+|[^\s\da-zA-Z\u0370-\u03FF\u2100-\u214F]+|\s+)/g);
  if (!tokens || tokens.length === 1) {
    const attr = variant ? ` mathvariant="${variant}"` : trimmed.length > 1 ? ` mathvariant="normal"` : "";
    return `<mi${attr}>${escapeXml(trimmed)}</mi>`;
  }

  return tokens
    .map((tok) => {
      if (/^\s+$/.test(tok)) return `<mspace width="0.2em"/>`;
      if (NUMBER_RE.test(tok)) return `<mn>${escapeXml(tok)}</mn>`;
      if (OPERATOR_RE.test(tok)) return `<mo>${escapeXml(tok)}</mo>`;
      if (FUNCTION_NAMES.has(tok)) return `<mi mathvariant="normal">${escapeXml(tok)}</mi>`;
      const attr = variant ? ` mathvariant="${variant}"` : tok.length > 1 ? ` mathvariant="normal"` : "";
      return `<mi${attr}>${escapeXml(tok)}</mi>`;
    })
    .join("");
}

function renderAccentChar(chr: string | null): string {
  if (!chr) return "&#x0302;"; // combining circumflex (default Word hat)
  const map: Record<string, string> = {
    "^": "&#x005E;",
    "\u0302": "&#x005E;",
    "\u02C6": "&#x005E;",
    "~": "&#x007E;",
    "\u0303": "&#x007E;",
    "\u02DC": "&#x007E;",
    "\u0304": "&#x00AF;",
    "\u00AF": "&#x00AF;",
    "\u203E": "&#x00AF;",
    "\u0307": "&#x02D9;",
    "\u0308": "&#x00A8;",
    "\u20DB": "&#x20DB;",
    "\u20D7": "&#x2192;",
    "\u2192": "&#x2192;",
    "\u20D6": "&#x2190;",
    "\u20E1": "&#x2194;",
    "\u0306": "&#x02D8;",
    "\u030C": "&#x02C7;",
    "\u0301": "&#x00B4;",
    "\u0300": "&#x0060;",
  };
  return map[chr] || escapeXml(chr);
}

function convertChildren(parent: Element): string {
  const parts: string[] = [];
  for (let i = 0; i < parent.childNodes.length; i++) {
    const child = parent.childNodes[i];
    if (child.nodeType === 1) {
      const converted = convertOmmlNode(child as Element);
      if (converted) parts.push(converted);
    }
  }
  return parts.join("");
}

function wrapRow(content: string): string {
  const trimmed = content.trim();
  return trimmed ? `<mrow>${trimmed}</mrow>` : `<mrow></mrow>`;
}

function convertOmmlNode(el: Element): string {
  const tag = localName(el);

  switch (tag) {
    case "oMathPara":
      return convertChildren(el);

    case "oMath":
      return `<mrow>${convertChildren(el)}</mrow>`;

    case "r": {
      const variant = getMathVariant(el);
      const tNodes = findChildren(el, "t");
      const text = tNodes.map((t) => t.textContent || "").join("");
      return renderRunText(text, variant);
    }

    case "t":
      return renderRunText(el.textContent || "", null);

    case "f": {
      const fType = getChildPropVal(el, "fPr", "type") || "bar";
      const numEl = findChild(el, "num");
      const denEl = findChild(el, "den");
      const num = numEl ? wrapRow(convertChildren(numEl)) : `<mrow></mrow>`;
      const den = denEl ? wrapRow(convertChildren(denEl)) : `<mrow></mrow>`;
      if (fType === "noBar") {
        return `<mfrac linethickness="0">${num}${den}</mfrac>`;
      }
      if (fType === "lin") {
        return `<mrow>${num}<mo>/</mo>${den}</mrow>`;
      }
      if (fType === "skw") {
        return `<mfrac bevelled="true">${num}${den}</mfrac>`;
      }
      return `<mfrac>${num}${den}</mfrac>`;
    }

    case "rad": {
      const degHide = getChildPropVal(el, "radPr", "degHide");
      const degEl = findChild(el, "deg");
      const eEl = findChild(el, "e");
      const body = eEl ? wrapRow(convertChildren(eEl)) : `<mrow></mrow>`;
      const degContent = degEl ? convertChildren(degEl).trim() : "";
      if (degHide === "1" || degHide === "true" || !degContent) {
        return `<msqrt>${body}</msqrt>`;
      }
      return `<mroot>${body}<mrow>${degContent}</mrow></mroot>`;
    }

    case "sSup": {
      const e = findChild(el, "e");
      const sup = findChild(el, "sup");
      return `<msup>${e ? wrapRow(convertChildren(e)) : "<mrow></mrow>"}${sup ? wrapRow(convertChildren(sup)) : "<mrow></mrow>"}</msup>`;
    }

    case "sSub": {
      const e = findChild(el, "e");
      const sub = findChild(el, "sub");
      return `<msub>${e ? wrapRow(convertChildren(e)) : "<mrow></mrow>"}${sub ? wrapRow(convertChildren(sub)) : "<mrow></mrow>"}</msub>`;
    }

    case "sSubSup": {
      const e = findChild(el, "e");
      const sub = findChild(el, "sub");
      const sup = findChild(el, "sup");
      return `<msubsup>${e ? wrapRow(convertChildren(e)) : "<mrow></mrow>"}${sub ? wrapRow(convertChildren(sub)) : "<mrow></mrow>"}${sup ? wrapRow(convertChildren(sup)) : "<mrow></mrow>"}</msubsup>`;
    }

    case "sPre": {
      const e = findChild(el, "e");
      const sub = findChild(el, "sub");
      const sup = findChild(el, "sup");
      return `<mmultiscripts>${e ? wrapRow(convertChildren(e)) : "<mrow></mrow>"}<mprescripts/>${sub ? wrapRow(convertChildren(sub)) : "<none/>"}${sup ? wrapRow(convertChildren(sup)) : "<none/>"}</mmultiscripts>`;
    }

    case "nary": {
      const chr = getChildPropVal(el, "naryPr", "chr") || "∫";
      const limLoc = getChildPropVal(el, "naryPr", "limLoc") || (chr === "∑" || chr === "∏" || chr === "⋃" || chr === "⋂" ? "undOvr" : "subSup");
      const subHide = getChildPropVal(el, "naryPr", "subHide");
      const supHide = getChildPropVal(el, "naryPr", "supHide");
      const subEl = findChild(el, "sub");
      const supEl = findChild(el, "sup");
      const eEl = findChild(el, "e");

      const op = `<mo largeop="true" movablelimits="${limLoc === "undOvr" ? "true" : "false"}">${escapeXml(chr)}</mo>`;
      const subContent = subHide === "1" || !subEl ? "" : convertChildren(subEl).trim();
      const supContent = supHide === "1" || !supEl ? "" : convertChildren(supEl).trim();
      const body = eEl ? wrapRow(convertChildren(eEl)) : "";

      let operatorBlock = op;
      if (subContent && supContent) {
        operatorBlock =
          limLoc === "undOvr"
            ? `<munderover>${op}<mrow>${subContent}</mrow><mrow>${supContent}</mrow></munderover>`
            : `<msubsup>${op}<mrow>${subContent}</mrow><mrow>${supContent}</mrow></msubsup>`;
      } else if (subContent) {
        operatorBlock =
          limLoc === "undOvr"
            ? `<munder>${op}<mrow>${subContent}</mrow></munder>`
            : `<msub>${op}<mrow>${subContent}</mrow></msub>`;
      } else if (supContent) {
        operatorBlock =
          limLoc === "undOvr"
            ? `<mover>${op}<mrow>${supContent}</mrow></mover>`
            : `<msup>${op}<mrow>${supContent}</mrow></msup>`;
      }
      return `<mrow>${operatorBlock}${body}</mrow>`;
    }

    case "d": {
      const dPr = findChild(el, "dPr");
      const begEl = dPr ? findChild(dPr, "begChr") : null;
      const endEl = dPr ? findChild(dPr, "endChr") : null;
      const sepEl = dPr ? findChild(dPr, "sepChr") : null;
      const beg = begEl ? getAttr(begEl, "val") ?? "" : "(";
      const end = endEl ? getAttr(endEl, "val") ?? "" : ")";
      const sep = sepEl ? getAttr(sepEl, "val") ?? "" : "|";

      const elems = findChildren(el, "e");
      const inner = elems
        .map((e) => wrapRow(convertChildren(e)))
        .join(sep ? `<mo>${escapeXml(sep)}</mo>` : "");

      const openTag = beg ? `<mo fence="true" stretchy="true">${escapeXml(beg)}</mo>` : "";
      const closeTag = end ? `<mo fence="true" stretchy="true">${escapeXml(end)}</mo>` : "";
      return `<mrow>${openTag}${inner}${closeTag}</mrow>`;
    }

    case "m": {
      const rows = findChildren(el, "mr")
        .map((mr) => {
          const cells = findChildren(mr, "e")
            .map((cell) => `<mtd>${wrapRow(convertChildren(cell))}</mtd>`)
            .join("");
          return `<mtr>${cells}</mtr>`;
        })
        .join("");
      return `<mtable rowspacing="0.4ex" columnspacing="0.9em">${rows}</mtable>`;
    }

    case "eqArr": {
      const rows = findChildren(el, "e")
        .map((row) => `<mtr><mtd columnalign="left">${wrapRow(convertChildren(row))}</mtd></mtr>`)
        .join("");
      return `<mtable rowspacing="0.45ex" columnalign="left">${rows}</mtable>`;
    }

    case "limLow": {
      const e = findChild(el, "e");
      const lim = findChild(el, "lim");
      return `<munder>${e ? wrapRow(convertChildren(e)) : "<mrow></mrow>"}${lim ? wrapRow(convertChildren(lim)) : "<mrow></mrow>"}</munder>`;
    }

    case "limUpp": {
      const e = findChild(el, "e");
      const lim = findChild(el, "lim");
      return `<mover>${e ? wrapRow(convertChildren(e)) : "<mrow></mrow>"}${lim ? wrapRow(convertChildren(lim)) : "<mrow></mrow>"}</mover>`;
    }

    case "acc": {
      const chr = getChildPropVal(el, "accPr", "chr");
      const e = findChild(el, "e");
      return `<mover accent="true">${e ? wrapRow(convertChildren(e)) : "<mrow></mrow>"}<mo>${renderAccentChar(chr)}</mo></mover>`;
    }

    case "bar": {
      const pos = getChildPropVal(el, "barPr", "pos") || "top";
      const e = findChild(el, "e");
      const body = e ? wrapRow(convertChildren(e)) : "<mrow></mrow>";
      return pos === "bot"
        ? `<munder>${body}<mo stretchy="true">&#x00AF;</mo></munder>`
        : `<mover>${body}<mo stretchy="true">&#x00AF;</mo></mover>`;
    }

    case "groupChr": {
      const chr = getChildPropVal(el, "groupChrPr", "chr") || "⏟";
      const pos = getChildPropVal(el, "groupChrPr", "pos") || "bot";
      const e = findChild(el, "e");
      const body = e ? wrapRow(convertChildren(e)) : "<mrow></mrow>";
      return pos === "top"
        ? `<mover>${body}<mo stretchy="true">${escapeXml(chr)}</mo></mover>`
        : `<munder>${body}<mo stretchy="true">${escapeXml(chr)}</mo></munder>`;
    }

    case "func": {
      const fName = findChild(el, "fName");
      const e = findChild(el, "e");
      const nameHtml = fName ? wrapRow(convertChildren(fName)) : "<mrow></mrow>";
      const bodyHtml = e ? wrapRow(convertChildren(e)) : "<mrow></mrow>";
      return `<mrow>${nameHtml}<mo>&#x2061;</mo>${bodyHtml}</mrow>`;
    }

    case "borderBox":
    case "box": {
      const e = findChild(el, "e");
      const inner = e ? convertChildren(e) : "";
      if (tag === "borderBox") {
        return `<menclose notation="box"><mrow>${inner}</mrow></menclose>`;
      }
      return `<mrow>${inner}</mrow>`;
    }

    case "phant": {
      const e = findChild(el, "e");
      return `<mphantom>${e ? wrapRow(convertChildren(e)) : ""}</mphantom>`;
    }

    case "e":
    case "num":
    case "den":
    case "deg":
    case "sub":
    case "sup":
    case "lim":
    case "fName":
    case "mr":
      return convertChildren(el);

    case "math": {
      // Embedded raw MathML element inside OOXML
      const serializer = new XMLSerializer();
      return serializer.serializeToString(el);
    }

    case "oMathParaPr":
    case "fPr":
    case "radPr":
    case "sSupPr":
    case "sSubPr":
    case "sSubSupPr":
    case "sPrePr":
    case "naryPr":
    case "dPr":
    case "mPr":
    case "eqArrPr":
    case "limLowPr":
    case "limUppPr":
    case "accPr":
    case "barPr":
    case "groupChrPr":
    case "funcPr":
    case "borderBoxPr":
    case "boxPr":
    case "phantPr":
    case "rPr":
    case "ctrlPr":
    case "argPr":
      return "";

    default:
      return convertChildren(el);
  }
}

export function ommlElementToMathML(el: Element, display: boolean): string {
  const tag = localName(el);
  if (tag === "math") {
    const raw = new XMLSerializer().serializeToString(el);
    return raw.includes("xmlns=")
      ? raw
      : raw.replace(/<([a-zA-Z0-9:]*math)\b/, `<$1 xmlns="${MATH_NS}"`);
  }
  const inner = convertOmmlNode(el);
  return `<math xmlns="${MATH_NS}" display="${display ? "block" : "inline"}" class="${display ? "fileit-math-block" : "fileit-math-inline"}">${inner}</math>`;
}

function isInsideMath(node: Element): boolean {
  let curr: Node | null = node.parentNode;
  while (curr) {
    if (curr.nodeType === 1) {
      const name = localName(curr);
      if (name === "oMathPara" || name === "oMath" || name === "math") return true;
    }
    curr = curr.parentNode;
  }
  return false;
}

function replaceMathNodesInXml(
  xmlStr: string,
  mathMap: Map<string, MathPlaceholderEntry>,
  seqRef: { value: number },
): { xml: string; count: number } {
  // Fast exit when no equation tags exist at all
  if (!/oMath|<(?:\w+:)?math[\s>]/i.test(xmlStr)) {
    return { xml: xmlStr, count: 0 };
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlStr, "application/xml");
  if (doc.querySelector("parsererror")) {
    return { xml: xmlStr, count: 0 };
  }

  const candidates: { el: Element; display: boolean }[] = [];
  const all = doc.getElementsByTagName("*");
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    const name = localName(el);
    if ((name === "oMathPara" || name === "oMath" || name === "math") && !isInsideMath(el)) {
      candidates.push({ el, display: name === "oMathPara" });
    }
  }

  if (candidates.length === 0) {
    return { xml: xmlStr, count: 0 };
  }

  for (const { el, display } of candidates) {
    const id = `[[FILEIT_MATH_${seqRef.value++}]]`;
    const mathml = ommlElementToMathML(el, display);
    mathMap.set(id, { id, mathml, display });

    const run = doc.createElementNS(WORD_NS, "w:r");
    const t = doc.createElementNS(WORD_NS, "w:t");
    t.setAttribute("xml:space", "preserve");
    t.textContent = id;
    run.appendChild(t);

    const parent = el.parentNode;
    if (!parent) continue;

    // If a standalone oMathPara lives directly inside body/table cell outside a <w:p>, wrap in <w:p>
    const parentName = localName(parent);
    if (display && parentName !== "p") {
      const p = doc.createElementNS(WORD_NS, "w:p");
      const pPr = doc.createElementNS(WORD_NS, "w:pPr");
      const jc = doc.createElementNS(WORD_NS, "w:jc");
      jc.setAttributeNS(WORD_NS, "w:val", "center");
      pPr.appendChild(jc);
      p.appendChild(pPr);
      p.appendChild(run);
      parent.replaceChild(p, el);
    } else {
      parent.replaceChild(run, el);
    }
  }

  const serialized = new XMLSerializer().serializeToString(doc);
  return { xml: serialized, count: candidates.length };
}

/**
 * Single-pass DOCX preparation: inspects word/document.xml, headers, footers,
 * and footnotes for OOXML math equations (OMML / MathML). When none exist,
 * returns the original ArrayBuffer untouched for zero overhead.
 */
export async function prepareDocxWithMath(originalBuffer: ArrayBuffer): Promise<PreparedDocxResult> {
  const mathMap = new Map<string, MathPlaceholderEntry>();
  const seqRef = { value: 0 };

  try {
    const zip = await JSZip.loadAsync(originalBuffer);
    const xmlTargets = Object.keys(zip.files).filter(
      (name) =>
        name === "word/document.xml" ||
        /^word\/(header|footer|footnotes|endnotes)\d*\.xml$/i.test(name),
    );

    let totalEquations = 0;
    for (const target of xmlTargets) {
      const entry = zip.file(target);
      if (!entry) continue;
      const xml = await entry.async("string");
      const replaced = replaceMathNodesInXml(xml, mathMap, seqRef);
      if (replaced.count > 0) {
        zip.file(target, replaced.xml);
        totalEquations += replaced.count;
      }
    }

    if (totalEquations === 0) {
      return { buffer: originalBuffer, mathMap, equationCount: 0 };
    }

    const patchedBuffer = await zip.generateAsync({
      type: "arraybuffer",
      compression: "STORE", // STORE avoids slow deflate overhead for instant rendering
    });

    return { buffer: patchedBuffer, mathMap, equationCount: totalEquations };
  } catch (err) {
    console.warn("DOCX math preprocessing skipped due to parse error:", err);
    return { buffer: originalBuffer, mathMap, equationCount: 0 };
  }
}

const PLACEHOLDER_SPLIT_RE = /(\[\[FILEIT_MATH_\d+\]\])/g;
const PLACEHOLDER_EXACT_RE = /^\[\[FILEIT_MATH_\d+\]\]$/;

/**
 * Replaces [[FILEIT_MATH_N]] text tokens inside a live DOM container
 * with real MathML <math> DOM nodes safely (no document.write or raw scripts).
 */
export function hydrateMathInContainer(
  root: HTMLElement,
  mathMap: Map<string, MathPlaceholderEntry>,
): void {
  if (mathMap.size === 0) return;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (node.nodeValue && node.nodeValue.includes("[[FILEIT_MATH_")) {
      textNodes.push(node as Text);
    }
  }

  const domParser = new DOMParser();

  for (const textNode of textNodes) {
    const val = textNode.nodeValue || "";
    const parts = val.split(PLACEHOLDER_SPLIT_RE);
    if (parts.length <= 1) continue;

    const frag = document.createDocumentFragment();
    for (const part of parts) {
      if (!part) continue;
      if (PLACEHOLDER_EXACT_RE.test(part)) {
        const entry = mathMap.get(part);
        if (entry) {
          const parsed = domParser.parseFromString(entry.mathml, "application/xml");
          const mathEl = parsed.documentElement;
          if (mathEl && localName(mathEl) === "math" && !parsed.querySelector("parsererror")) {
            const wrapper = document.createElement(entry.display ? "span" : "span");
            wrapper.className = entry.display ? "fileit-math-display" : "fileit-math-inline-wrap";
            wrapper.setAttribute("data-math-id", entry.id);
            wrapper.appendChild(document.importNode(mathEl, true));
            frag.appendChild(wrapper);
            continue;
          }
        }
      }
      frag.appendChild(document.createTextNode(part));
    }

    textNode.parentNode?.replaceChild(frag, textNode);
  }
}

/**
 * Replaces [[FILEIT_MATH_N]] tokens inside an HTML string (used by Clean Reader mode).
 */
export function hydrateMathInHtmlString(
  html: string,
  mathMap: Map<string, MathPlaceholderEntry>,
): string {
  if (mathMap.size === 0 || !html.includes("[[FILEIT_MATH_")) return html;
  return html.replace(/\[\[FILEIT_MATH_\d+\]\]/g, (token) => {
    const entry = mathMap.get(token);
    if (!entry) return token;
    return entry.display
      ? `<span class="fileit-math-display">${entry.mathml}</span>`
      : `<span class="fileit-math-inline-wrap">${entry.mathml}</span>`;
  });
}

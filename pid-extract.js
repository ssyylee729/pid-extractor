// P&ID 도면(DWG/DXF)에서 라인 넘버 / 태그 넘버 추출 핵심 로직.
// 브라우저(index.html)와 Node 테스트 양쪽에서 사용한다.
//
// DWG 안의 글자는 TEXT / MTEXT / ATTRIB 객체로 정확한 문자열과 좌표를 가지고 있다.
// 그래서 OCR 없이:
//   1) 도면(모델/배치 공간 + 블록 안)의 모든 글자를 월드 좌표와 함께 모은다.
//   2) 한 파일에 도면이 여러 장 그려져 있으면 영역을 나눠 장마다 도면 번호를 붙인다.
//   3) 라인 넘버는 "100A-CW-2001-A1", 2"-M-BA1-201-HC-25 같은 형태의 글자를 찾는다.
//   4) 계기 태그는 버블 안에 "기능 문자(LIC)" 글자와 그 바로 아래 "번호(1001)" 글자가
//      따로 들어 있으므로, 위치로 짝을 지어 LIC1001로 만든다.

// ---------------------------------------------------------------- 좌표 변환
const IDENTITY = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }; // x' = a x + c y + e, y' = b x + d y + f
const apply = (m, p) => ({ x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f });
const mul = (m, n) => ({
  a: m.a * n.a + m.c * n.b, b: m.b * n.a + m.d * n.b,
  c: m.a * n.c + m.c * n.d, d: m.b * n.c + m.d * n.d,
  e: m.a * n.e + m.c * n.f + m.e, f: m.b * n.e + m.d * n.f + m.f,
});
const scaleOf = (m) => Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
const angleOf = (m) => Math.atan2(m.b, m.a);

// ---------------------------------------------------------------- 공간(모델/배치)
// 최상위 객체가 모델 공간인지, 어느 배치(레이아웃)에 있는지
function spaceInfo(db) {
  const recs = db.tables?.BLOCK_RECORD?.entries || [];
  const model = recs.find((b) => /^\*model_space$/i.test(b.name));
  const layoutName = new Map();
  for (const l of db.objects?.LAYOUT || []) if (l.paperSpaceTableId) layoutName.set(l.paperSpaceTableId, l.layoutName);
  return {
    modelId: model ? model.handle : null,
    nameOf(e) {
      const o = e.ownerBlockRecordSoftId;
      if (!o || !model || o === model.handle) return 'model';
      return layoutName.get(o) || `배치 ${o}`;
    },
  };
}

// ---------------------------------------------------------------- 글자 수집
// db: libredwg-web의 DwgDatabase (libredwg.convert() 결과)
export function collectTexts(db) {
  const blocks = new Map();
  for (const b of db.tables?.BLOCK_RECORD?.entries || []) blocks.set(b.name, b);
  const sp = spaceInfo(db);
  const out = [];
  const seen = new Set(); // 같은 ATTRIB이 최상위 목록과 INSERT 안에 두 번 들어 있는 경우가 있다
  for (const e of db.entities || []) {
    const space = sp.nameOf(e);
    if (e.type === 'ATTRIB') continue; // INSERT.attribs 쪽에서 읽는다
    if (space !== 'model' && e.type === 'VIEWPORT') continue;
    walk([e], IDENTITY, out, blocks, 0, space, seen);
  }
  // INSERT.attribs가 비어 있는 버전 대비: 최상위 ATTRIB 중 아직 안 읽은 것
  for (const e of db.entities || []) {
    if (e.type !== 'ATTRIB' || (e.handle && seen.has(e.handle))) continue;
    if (e.handle) seen.add(e.handle);
    pushText(out, e, IDENTITY, sp.nameOf(e));
  }
  return out.filter((t) => t.text);
}

function walk(entities, m, out, blocks, depth, space, seen) {
  for (const e of entities) {
    if (e.isVisible === false) continue;
    if (e.type === 'TEXT') pushText(out, e, m, space);
    else if (e.type === 'MTEXT') pushMText(out, e, m, space);
    else if (e.type === 'INSERT') {
      // 속성(ATTRIB)은 이미 월드 좌표로 들어 있다 (최상위 INSERT 기준)
      for (const a of e.attribs || []) {
        if (a.handle && seen.has(a.handle)) continue;
        if (a.handle) seen.add(a.handle);
        pushText(out, a, depth === 0 ? IDENTITY : m, space);
      }
      const b = blocks.get(e.name);
      if (!b || !b.entities || depth > 8) continue;
      const r = e.rotation || 0, sx = e.xScale || 1, sy = e.yScale || 1;
      const bp = b.basePoint || { x: 0, y: 0 }, ip = e.insertionPoint || { x: 0, y: 0 };
      const cos = Math.cos(r), sin = Math.sin(r);
      // 블록 좌표 → (기준점 빼기) → 축척 → 회전 → 삽입점
      const local = {
        a: cos * sx, b: sin * sx, c: -sin * sy, d: cos * sy,
        e: ip.x - (cos * sx * bp.x - sin * sy * bp.y),
        f: ip.y - (sin * sx * bp.x + cos * sy * bp.y),
      };
      const cols = Math.max(1, e.columnCount || 1), rows = Math.max(1, e.rowCount || 1);
      for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
        const off = { ...IDENTITY, e: i * (e.columnSpacing || 0), f: j * (e.rowSpacing || 0) };
        // ATTDEF는 정의일 뿐이고 실제 값은 INSERT의 ATTRIB에 있으므로 건너뛴다
        walk(b.entities.filter((x) => x.type !== 'ATTDEF' && x.type !== 'ATTRIB'), mul(m, mul(off, local)), out, blocks, depth + 1, space, seen);
      }
    }
  }
}

// AutoCAD 특수 문자 (%%U 밑줄, %%C 지름 등)
export function cleanText(s) {
  return String(s ?? '')
    .replace(/%%[uUoOkK]/g, '')
    .replace(/%%[cC]/g, 'Ø').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±')
    .replace(/%%%/g, '%')
    .trim();
}

// MTEXT 서식 코드 제거: {\fGulim|b0;글자}, \P(줄바꿈), \L(밑줄) 등
export function cleanMText(s) {
  return String(s ?? '')
    .replace(/\\P/g, '\n')
    .replace(/\\[ACcFfHQTWp][^;]*;/g, '')
    .replace(/\\S([^;]*);/g, '$1')
    .replace(/\\[LlOoKk]/g, '')
    .replace(/\\~/g, ' ')
    .replace(/\\(.)/g, '$1')
    .replace(/[{}]/g, '');
}

function pushText(out, e, m, space) {
  // ATTRIB은 글자 정보가 e.text 안에 객체로 들어 있다
  if (e.text && typeof e.text === 'object') e = { ...e, ...e.text, layer: e.layer };
  if (!e.startPoint) return;
  const text = cleanText(e.text);
  if (!text) return;
  const k = scaleOf(m);
  const h = (e.textHeight || 1) * k;
  const rot = (e.rotation || 0) + angleOf(m);
  const ha = e.halign || 0, va = e.valign || 0;
  // 정렬이 기본(왼쪽·기준선)이 아니면 정렬점(endPoint)이 기준
  const useEnd = (ha || va) && e.endPoint && (e.endPoint.x || e.endPoint.y);
  let p = apply(m, useEnd ? e.endPoint : e.startPoint);
  const w = text.length * h * 0.8 * (e.xScale || 1); // 대략적인 글자 폭
  let dx = 0, dy = 0;
  if (ha === 3 || ha === 5) { // Aligned / Fit: 시작점과 끝점의 가운데
    const s = apply(m, e.startPoint);
    p = { x: (s.x + p.x) / 2, y: (s.y + p.y) / 2 };
    dy = h / 2;
  } else {
    dx = ha === 0 ? w / 2 : ha === 2 ? -w / 2 : 0;
    dy = ha === 4 ? 0 : va === 0 || va === 1 ? h / 2 : va === 3 ? -h / 2 : 0;
  }
  const c = Math.cos(rot), s = Math.sin(rot);
  out.push({ text, kind: e.type, x: p.x + dx * c - dy * s, y: p.y + dx * s + dy * c, h, w, rot, layer: e.layer, space });
}

function pushMText(out, e, m, space) {
  const k = scaleOf(m);
  const h = (e.textHeight || 1) * k;
  const rot = (e.rotation || 0) + angleOf(m);
  const p = apply(m, e.insertionPoint || { x: 0, y: 0 });
  const lines = cleanMText(e.text).split('\n').map(cleanText);
  lines.forEach((text, i) => {
    if (!text) return;
    // MTEXT 위치는 대략적으로만 (태그 짝짓기에는 TEXT가 주로 쓰인다)
    const dy = -h * 1.6 * i;
    out.push({ text, kind: 'MTEXT', x: p.x - dy * Math.sin(rot), y: p.y + dy * Math.cos(rot), h, w: text.length * h * 0.8, rot, layer: e.layer, space });
  });
}

// ---------------------------------------------------------------- 도면(시트) 나누기
// 한 파일의 모델 공간에 도면 여러 장이 나란히 그려져 있는 경우가 많다.
// 선·글자가 차지하는 범위를 x축으로 이어 붙여 묶고(장 사이의 빈 공간에서 끊김),
// 각 묶음을 다시 y축으로 나눈다. 테두리 선이 한 장 전체를 덮으므로 한 장 안에서는 끊기지 않는다.
function modelExtents(db, sp) {
  const ex = [];
  const add = (x0, y0, x1, y1) => {
    if ([x0, y0, x1, y1].every(Number.isFinite)) ex.push({ x0: Math.min(x0, x1), x1: Math.max(x0, x1), y0: Math.min(y0, y1), y1: Math.max(y0, y1) });
  };
  for (const e of db.entities || []) {
    if (sp.nameOf(e) !== 'model') continue;
    if (e.type === 'LINE' && e.startPoint && e.endPoint) add(e.startPoint.x, e.startPoint.y, e.endPoint.x, e.endPoint.y);
    else if ((e.type === 'LWPOLYLINE' || e.type === 'POLYLINE2D') && e.vertices?.length) {
      const xs = e.vertices.map((v) => v.x), ys = e.vertices.map((v) => v.y);
      add(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
    } else if ((e.type === 'CIRCLE' || e.type === 'ARC') && e.center) add(e.center.x - e.radius, e.center.y - e.radius, e.center.x + e.radius, e.center.y + e.radius);
    else if (e.type === 'INSERT' && e.insertionPoint) add(e.insertionPoint.x, e.insertionPoint.y, e.insertionPoint.x, e.insertionPoint.y);
  }
  return ex;
}

// 구간들을 이어 붙여 끊긴 곳마다 나눈다 → [{lo, hi}]
function mergeIntervals(items, lo, hi, gap) {
  const s = items.map((it) => [it[lo], it[hi]]).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [a, b] of s) {
    const last = out[out.length - 1];
    if (last && a <= last.hi + gap) last.hi = Math.max(last.hi, b);
    else out.push({ lo: a, hi: b });
  }
  return out;
}

// 모델 공간의 큰 사각형 폴리선 중 다른 큰 사각형 안에 들어 있지 않은 것 = 도면 테두리
function findFrames(db, sp) {
  const rects = [];
  for (const e of db.entities || []) {
    if (e.type !== 'LWPOLYLINE' || sp.nameOf(e) !== 'model') continue;
    const v = e.vertices || [];
    if (v.length < 4 || v.length > 5) continue;
    const xs = v.map((p) => p.x), ys = v.map((p) => p.y);
    const r = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    const w = r.x1 - r.x0, h = r.y1 - r.y0;
    if (!(w > 0 && h > 0)) continue;
    const tol = Math.max(w, h) * 0.01;
    const onCorner = v.every((p) => (Math.abs(p.x - r.x0) < tol || Math.abs(p.x - r.x1) < tol) && (Math.abs(p.y - r.y0) < tol || Math.abs(p.y - r.y1) < tol));
    if (onCorner) rects.push({ ...r, area: w * h });
  }
  if (!rects.length) return [];
  const maxA = Math.max(...rects.map((r) => r.area));
  const big = rects.filter((r) => r.area >= maxA * 0.25);
  const contains = (a, b) => a !== b && a.x0 <= b.x0 + 1e-6 && a.x1 >= b.x1 - 1e-6 && a.y0 <= b.y0 + 1e-6 && a.y1 >= b.y1 - 1e-6;
  return big.filter((b) => !big.some((a) => contains(a, b) && !(contains(b, a) && big.indexOf(b) < big.indexOf(a))));
}

const DWG_NO_LABEL = /^(DWG|DRAWING|DRG)\.?\s*(NO|NUMBER)\b\.?\s*:?\s*/i;

// 묶음 안의 표제란에서 "DWG. NO. :" 옆의 도면 번호를 찾는다
function sheetName(texts) {
  const labels = texts.filter((t) => DWG_NO_LABEL.test(t.text)).sort((a, b) => a.y - b.y);
  for (const L of labels) {
    const inline = L.text.replace(DWG_NO_LABEL, '').trim();
    if (inline.length >= 3 && /\d/.test(inline)) return inline;
    let best = null, bestD = Infinity;
    for (const t of texts) {
      if (t === L || DWG_NO_LABEL.test(t.text) || t.text.length < 3 || !/\d/.test(t.text) || !/[A-Z]/i.test(t.text)) continue;
      const dx = t.x - L.x, dy = t.y - L.y, h = Math.max(L.h, t.h);
      const right = dx > -h && dx < 40 * h && Math.abs(dy) < 2.5 * h;
      const below = dy < 0 && dy > -5 * h && Math.abs(dx) < 20 * h;
      if (!right && !below) continue;
      const d = Math.hypot(dx, dy * 3);
      if (d < bestD) { bestD = d; best = t; }
    }
    if (best) return best.text;
  }
  return null;
}

// 각 글자에 sheet(도면 이름)를 붙인다. 반환: 도면 이름 목록(순서대로)
export function assignSheets(db, texts) {
  const sp = spaceInfo(db);
  const model = texts.filter((t) => t.space === 'model');
  const hs = model.map((t) => t.h).sort((a, b) => a - b);
  const medH = hs.length ? hs[Math.floor(hs.length / 2)] : 1;
  const gap = medH * 5;
  const ext = modelExtents(db, sp).concat(model.map((t) => ({ x0: t.x - t.w / 2, x1: t.x + t.w / 2, y0: t.y - t.h, y1: t.y + t.h })));

  // 1순위: 도면 테두리(큰 사각형 폴리선)를 찾아 그 안을 한 장으로 본다
  let cells = findFrames(db, sp).map((f) => ({ ...f, texts: [] }));
  const inside = (c, t, g) => t.x >= c.x0 - g && t.x <= c.x1 + g && t.y >= c.y0 - g && t.y <= c.y1 + g;
  if (!cells.length || model.filter((t) => cells.some((c) => inside(c, t, 0))).length < model.length * 0.5) {
    // 2순위: 빈 공간으로 나누기
    cells = [];
    for (const c of mergeIntervals(ext, 'x0', 'x1', gap)) {
      const inCol = ext.filter((e) => e.x0 >= c.lo - gap && e.x1 <= c.hi + gap);
      for (const r of mergeIntervals(inCol, 'y0', 'y1', gap)) cells.push({ x0: c.lo, x1: c.hi, y0: r.lo, y1: r.hi, texts: [] });
    }
  }
  for (const t of model) {
    const c = cells.find((k) => t.x >= k.x0 - gap && t.x <= k.x1 + gap && t.y >= k.y0 - gap && t.y <= k.y1 + gap);
    if (c) c.texts.push(t); else t.sheet = '도면 밖';
  }
  // 글자가 거의 없는 조각(멀리 떨어진 잡동사니)은 따로 표시
  const big = cells.filter((c) => c.texts.length >= Math.max(5, model.length * 0.01));
  // 위→아래, 왼→오른 순서
  big.sort((a, b) => (Math.abs(a.y1 - b.y1) > (a.y1 - a.y0) / 2 ? b.y1 - a.y1 : a.x0 - b.x0));
  const used = new Map();
  big.forEach((c, i) => {
    let name = sheetName(c.texts) || (big.length === 1 ? null : `${i + 1}번째 영역`);
    if (!name) {
      // 한 장짜리이고 모델 공간에 표제란이 없으면 배치(레이아웃)의 표제란에서 찾는다
      name = sheetName(texts.filter((t) => t.space !== 'model')) || '도면';
    }
    // 같은 이름이 또 나오면 구분
    const n = (used.get(name) || 0) + 1; used.set(name, n);
    c.name = n > 1 ? `${name} (${n})` : name;
    for (const t of c.texts) t.sheet = c.name;
  });
  for (const c of cells) if (!big.includes(c)) for (const t of c.texts) t.sheet = '도면 밖';
  // 배치 공간의 글자는 배치 이름으로
  for (const t of texts) if (t.space !== 'model') t.sheet = `배치: ${t.space}`;
  return big.map((c) => c.name);
}

// ---------------------------------------------------------------- 라인 넘버
// 지원하는 형태 (사이즈 단위: A, B, ", P(파이프), T(튜브), 또는 단위 없는 분수):
//   사이즈-서비스-번호-스펙[-보온…]   예) 200A-EXG-1001-AK1, 2P-CWR-5024-AA1-C25, 1/4T-TL-1108-A22
//   사이즈-서비스-스펙-번호[-보온-두께] 예) 2"-M-BA1-201-HC-25, 1"-M-AA1-103-NI
const SIZE = /^(\d+(?:\.\d+)?|\d+\/\d+|\d+-\d+\/\d+)(A|B|"|''|P|T)?$/;

export function parseLineNumber(raw) {
  let parts = raw.toUpperCase().replace(/\s+/g, '').replace(/[–—]/g, '-').split('-');
  // 2-1/2" 처럼 사이즈 안에 하이픈이 있는 경우
  if (parts.length > 1 && /^\d+$/.test(parts[0]) && /^\d+\/\d+(A|B|"|''|P|T)?$/.test(parts[1])) parts = [`${parts[0]}-${parts[1]}`, ...parts.slice(2)];
  if (parts.length < 4 || parts.length > 7) return null;
  const sm = parts[0].match(SIZE);
  if (!sm) return null;
  // 단위 없는 큰 숫자(333-18003-108 같은 문서 번호)는 사이즈가 아님
  if (!sm[2] && !sm[1].includes('/') && sm[1].length > 2) return null;
  const rest = parts.slice(1);
  if (!rest.every((p) => /^[A-Z0-9]{1,8}$/.test(p))) return null;
  const service = rest[0];
  if (!/^[A-Z][A-Z0-9]{0,5}$/.test(service)) return null;
  const ni = rest.findIndex((p, i) => i > 0 && /^\d{2,6}[A-Z]?$/.test(p));
  if (ni < 0) return null;
  let spec, extra;
  if (ni >= 2) { spec = rest.slice(1, ni).join('-'); extra = rest.slice(ni + 1); }
  else { spec = rest[ni + 1] || ''; extra = rest.slice(ni + 2); }
  if (!spec || !/[A-Z]/.test(spec)) return null;
  return { text: parts.join('-'), size: parts[0], service, number: rest[ni], spec, extra: extra.join('-') };
}

// 사용자가 고친 값처럼 형식이 안 맞아도 표/엑셀 칸을 채우기 위한 분해
export function lineFields(text) {
  const p = parseLineNumber(text);
  if (p) return p;
  const s = text.trim().toUpperCase().split('-');
  return { text: text.trim().toUpperCase(), size: s[0] || '', service: s[1] || '', number: s[2] || '', spec: s[3] || '', extra: s.slice(4).join('-') };
}

export function extractLineNumbers(texts) {
  const out = [];
  for (const t of texts) {
    // 한 글자 안에 라인 넘버가 다른 말과 같이 들어 있는 경우도 찾는다
    for (const tok of t.text.split(/[\s,()]+/)) {
      const p = parseLineNumber(tok);
      if (p) out.push({ ...p, x: t.x, y: t.y, layer: t.layer, sheet: t.sheet });
    }
  }
  return out;
}

// ---------------------------------------------------------------- 태그
const TAG_LETTERS = /^[A-Z]{1,5}$/;
const TAG_NUMBER = /^\d{3,5}[A-Z]?$/;

// 기능 문자 글자의 바로 아래(글자 방향 기준)에 있는 번호 글자와 짝짓는다.
// circles: [{x, y, r}] — 짝이 없는 문자가 버블 안에 있으면 "확인 필요"로 남기기 위해 사용
export function extractTags(texts, circles = []) {
  const letters = texts.filter((t) => TAG_LETTERS.test(t.text));
  const numbers = texts.filter((t) => TAG_NUMBER.test(t.text));
  // 격자로 나눠 가까운 번호만 비교 (글자가 수천 개인 도면 대비)
  const cell = Math.max(1e-6, ...letters.map((l) => l.h)) * 4;
  const grid = new Map();
  const key = (x, y) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
  for (const N of numbers) {
    const k = key(N.x, N.y);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(N);
  }
  const cands = [];
  for (const L of letters) {
    const cx = Math.floor(L.x / cell), cy = Math.floor(L.y / cell);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const N of grid.get(`${cx + i},${cy + j}`) || []) {
      if (N.space !== L.space) continue;
      if (N.h / L.h < 0.6 || N.h / L.h > 1.6) continue;
      if (Math.abs(angleDiff(N.rot, L.rot)) > 0.1) continue;
      const vx = N.x - L.x, vy = N.y - L.y;
      const c = Math.cos(-L.rot), s = Math.sin(-L.rot);
      const lx = vx * c - vy * s, ly = vx * s + vy * c; // L 글자 기준 좌표 (아래가 -y)
      const h = Math.max(L.h, N.h);
      if (ly > -0.5 * h || ly < -3 * h) continue;
      if (Math.abs(lx) > h * 1.5) continue;
      cands.push({ L, N, d: Math.hypot(lx * 2, ly) });
    }
  }
  // 가까운 짝부터 하나씩 확정 (문자 하나 ↔ 번호 하나)
  cands.sort((a, b) => a.d - b.d);
  const usedL = new Set(), usedN = new Set(), tags = [];
  for (const { L, N } of cands) {
    if (usedL.has(L) || usedN.has(N)) continue;
    usedL.add(L); usedN.add(N);
    tags.push({ text: L.text + N.text, letters: L.text, number: N.text, x: (L.x + N.x) / 2, y: (L.y + N.y) / 2, layer: L.layer, sheet: L.sheet, review: false });
  }
  // 버블 안에 있는데 번호가 없는 기능 문자 (예: 번호를 안 적은 LG)
  for (const L of letters) {
    if (usedL.has(L) || L.text.length < 2) continue;
    const inBubble = circles.some((ci) => ci.r > L.h * 1.5 && ci.r < L.h * 3.5 && Math.hypot(ci.x - L.x, ci.y - L.y) < ci.r);
    if (inBubble) tags.push({ text: L.text, letters: L.text, number: '', x: L.x, y: L.y, layer: L.layer, sheet: L.sheet, review: true, note: '번호 없음' });
  }
  return tags;
}

const angleDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

// 모델 공간의 원(버블 후보). 블록 안의 원까지는 보지 않는다.
export function collectCircles(db) {
  return (db.entities || []).filter((e) => e.type === 'CIRCLE' && e.center)
    .map((e) => ({ x: e.center.x, y: e.center.y, r: e.radius }));
}

export function extractAll(db) {
  const texts = collectTexts(db);
  const sheets = assignSheets(db, texts);
  const lines = extractLineNumbers(texts);
  const tags = extractTags(texts, collectCircles(db));
  for (const it of [...lines, ...tags]) if (it.sheet === '도면 밖') it.review = true;
  return { texts, sheets, lines, tags };
}

export const naturalKey = (s) => String(s).replace(/\d+/g, (d) => d.padStart(8, '0'));

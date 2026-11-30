// P&ID 도면(DWG/DXF)에서 라인 넘버 / 태그 넘버 추출 핵심 로직.
// 브라우저(index.html)와 Node 테스트 양쪽에서 사용한다.
//
// DWG 안의 글자는 TEXT / MTEXT / ATTRIB 객체로 정확한 문자열과 좌표를 가지고 있다.
// 그래서 OCR 없이:
//   1) 도면(모델/배치 공간 + 블록 안)의 모든 글자를 월드 좌표와 함께 모은다.
//   2) 라인 넘버는 글자 하나가 "200A-EXG-1005-AK2" 형태인 것을 찾는다.
//   3) 계기 태그는 버블 안에 "기능 문자(LIC)" 글자와 그 바로 아래 "번호(1001)" 글자가
//      따로 들어 있으므로, 위치로 짝을 지어 LIC1001로 만든다.

// ---------------------------------------------------------------- 글자 수집
// db: libredwg-web의 DwgDatabase (libredwg.convert() 결과)
export function collectTexts(db) {
  const blocks = new Map();
  for (const b of db.tables?.BLOCK_RECORD?.entries || []) blocks.set(b.name, b);
  const out = [];
  walk(db.entities || [], IDENTITY, out, blocks, 0);
  return out.filter((t) => t.text);
}

const IDENTITY = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }; // x' = a x + c y + e, y' = b x + d y + f
const apply = (m, p) => ({ x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f });
const mul = (m, n) => ({
  a: m.a * n.a + m.c * n.b, b: m.b * n.a + m.d * n.b,
  c: m.a * n.c + m.c * n.d, d: m.b * n.c + m.d * n.d,
  e: m.a * n.e + m.c * n.f + m.e, f: m.b * n.e + m.d * n.f + m.f,
});
const scaleOf = (m) => Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
const angleOf = (m) => Math.atan2(m.b, m.a);

function walk(entities, m, out, blocks, depth) {
  for (const e of entities) {
    if (e.isVisible === false) continue;
    if (e.type === 'TEXT' || e.type === 'ATTRIB') pushText(out, e, m);
    else if (e.type === 'MTEXT') pushMText(out, e, m);
    else if (e.type === 'INSERT') {
      // 속성(ATTRIB)은 이미 월드 좌표로 들어 있다
      for (const a of e.attribs || []) pushText(out, a, m);
      const b = blocks.get(e.name);
      if (!b || !b.entities || depth > 8) continue;
      const r = e.rotation || 0, sx = e.xScale || 1, sy = e.yScale || 1;
      const bp = b.basePoint || { x: 0, y: 0 }, ip = e.insertionPoint;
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
        walk(b.entities.filter((x) => x.type !== 'ATTDEF'), mul(m, mul(off, local)), out, blocks, depth + 1);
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

function pushText(out, e, m) {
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
  out.push({ text, kind: e.type, x: p.x + dx * c - dy * s, y: p.y + dx * s + dy * c, h, w, rot, layer: e.layer });
}

function pushMText(out, e, m) {
  const k = scaleOf(m);
  const h = (e.textHeight || 1) * k;
  const rot = (e.rotation || 0) + angleOf(m);
  const p = apply(m, e.insertionPoint || { x: 0, y: 0 });
  const lines = cleanMText(e.text).split('\n').map(cleanText);
  lines.forEach((text, i) => {
    if (!text) return;
    // MTEXT 위치는 대략적으로만 (태그 짝짓기에는 TEXT가 주로 쓰인다)
    const dy = -h * 1.6 * i;
    out.push({ text, kind: 'MTEXT', x: p.x - dy * Math.sin(rot), y: p.y + dy * Math.cos(rot), h, w: text.length * h * 0.8, rot, layer: e.layer });
  });
}

// ---------------------------------------------------------------- 라인 넘버
// "200A-EXG-1005-AK2" 형태: 사이즈-서비스-번호-스펙 (끝에 보온 코드 등이 하나 더 붙어도 허용)
export function parseLineNumber(raw) {
  const t = raw.toUpperCase().replace(/\s+/g, '').replace(/[–—]/g, '-');
  const parts = t.split('-');
  if (parts.length < 4 || parts.length > 5) return null;
  const [size, svc, num, spec] = parts;
  if (!/^(\d+(\.\d+)?|\d+\/\d+)(A|B|")$/.test(size)) return null;
  if (!/^[A-Z]{1,6}$/.test(svc)) return null;
  if (!/^\d{3,6}[A-Z]?$/.test(num)) return null;
  if (!/^[A-Z][A-Z0-9]{0,5}$/.test(spec)) return null;
  if (parts[4] !== undefined && !/^[A-Z0-9]{1,4}$/.test(parts[4])) return null;
  return parts;
}

export function extractLineNumbers(texts) {
  const out = [];
  for (const t of texts) {
    // 한 글자 안에 라인 넘버가 다른 말과 같이 들어 있는 경우도 찾는다
    for (const tok of t.text.split(/[\s,()]+/)) {
      const parts = parseLineNumber(tok);
      if (parts) out.push({ text: parts.join('-'), parts, x: t.x, y: t.y, layer: t.layer });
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
  const cands = [];
  for (const L of letters) for (const N of numbers) {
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
  // 가까운 짝부터 하나씩 확정 (문자 하나 ↔ 번호 하나)
  cands.sort((a, b) => a.d - b.d);
  const usedL = new Set(), usedN = new Set(), tags = [];
  for (const { L, N } of cands) {
    if (usedL.has(L) || usedN.has(N)) continue;
    usedL.add(L); usedN.add(N);
    tags.push({ text: L.text + N.text, letters: L.text, number: N.text, x: (L.x + N.x) / 2, y: (L.y + N.y) / 2, layer: L.layer, review: false });
  }
  // 버블 안에 있는데 번호가 없는 기능 문자 (예: 번호를 안 적은 LG)
  for (const L of letters) {
    if (usedL.has(L) || L.text.length < 2) continue;
    const inBubble = circles.some((ci) => ci.r > L.h * 1.5 && ci.r < L.h * 3.5 && Math.hypot(ci.x - L.x, ci.y - L.y) < ci.r);
    if (inBubble) tags.push({ text: L.text, letters: L.text, number: '', x: L.x, y: L.y, layer: L.layer, review: true, note: '번호 없음' });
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
  return {
    texts,
    lines: extractLineNumbers(texts),
    tags: extractTags(texts, collectCircles(db)),
  };
}

export const naturalKey = (s) => s.replace(/\d+/g, (d) => d.padStart(8, '0'));

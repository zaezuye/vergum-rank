// GitHub Actions에서 실행: 스마트스토어 검색 순위 진단 데이터를 받아 data/에 저장하고 index.html을 다시 만든다.
// 필요 환경변수: MEMOPAN_HASH (스마트스토어 검색 순위 진단 인증 키)
import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const DATA = path.join(ROOT, 'data');
const API = 'https://in-app.memopan.io/mmp/api/diagnosis/ranking/';
const FORCE = process.env.FORCE === 'true';
const BUILD_ONLY = process.env.BUILD_ONLY === 'true';

const kst = new Date(Date.now() + 9 * 3600e3);
const nowKst = kst.toISOString().replace('T', ' ').slice(0, 16);
const expected = new Date(kst.getTime() - 24 * 3600e3).toISOString().slice(0, 10); // KST 어제

await fs.mkdir(DATA, { recursive: true });
const exists = async (p) => fs.access(p).then(() => true, () => false);
const out = (o) => console.log(JSON.stringify(o));

async function fetchData() {
  const hash = process.env.MEMOPAN_HASH;
  if (!hash) throw new Error('MEMOPAN_HASH 시크릿이 없습니다');
  const headers = {
    Authorization: 'Bearer ' + hash,
    Accept: 'application/json, text/plain, */*',
    Referer: 'https://in-app.memopan.io/mmp/ranking-diagnosis',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  };
  const j = async (p) => {
    for (let i = 0; i < 3; i++) {
      const r = await fetch(API + p, { headers });
      if (r.ok) return r.json();
      const t = await r.text();
      if (r.status === 401 || r.status === 403) throw new Error(`인증 실패 ${r.status}: ${t.slice(0, 200)}`);
      if (i === 2) throw new Error(`${p} 실패 ${r.status}: ${t.slice(0, 200)}`);
      await new Promise((s) => setTimeout(s, 5000));
    }
  };
  const sd = await j('statDate');
  const sm = await j('summary');
  const items = [];
  let pg = 1, more = true;
  while (more && pg < 50) {
    const d = await j(`products?page=${pg}&size=10`);
    items.push(...d.items);
    more = d.hasNext;
    pg++;
  }
  return { statDate: sd.data.statDate, delayed: sd.data.delayed, summary: sm.data, items, fetchedAt: nowKst, source: 'github-actions' };
}

async function build() {
  const files = (await fs.readdir(DATA)).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  const byDate = {};
  let lastFetched = '';
  for (const f of files) {
    const raw = JSON.parse(await fs.readFile(path.join(DATA, f), 'utf8'));
    if ((raw.fetchedAt || '') > lastFetched) lastFetched = raw.fetchedAt;
    const d = raw.statDate.replace(/\./g, '-');
    byDate[d] = {
      summary: Object.fromEntries(raw.summary.map((s) => [s.rankStatus, s.count])),
      items: raw.items.map((it) => ({
        no: String(it.channelProductNo),
        name: it.productName.replace(/\s+/g, ' ').trim(),
        img: it.imageUrl,
        cat: it.wholeCategoryName,
        cr: (it.categoryRanks || []).map((c) => [c.statDate, c.rank]),
        cl: it.catalogRank,
        kw: it.keywordRanks.map((k) => [k.query, k.rankToday, k.rankYesterday, k.rankStatus]),
      })),
    };
  }
  const payload = JSON.stringify({ dates: Object.keys(byDate).sort(), byDate, generatedAt: lastFetched || nowKst }).replace(/</g, '\\u003c');
  const tpl = await fs.readFile(path.join(ROOT, 'tools', 'viewer_template.html'), 'utf8');
  await fs.writeFile(path.join(ROOT, 'index.html'), tpl.replace('/*__DATA__*/', () => payload));
  return Object.keys(byDate).length;
}

if (BUILD_ONLY) { out({ built: await build() }); process.exit(0); }

if (!FORCE && (await exists(path.join(DATA, expected + '.json')))) {
  out({ skipped: true, reason: `${expected} 이미 기록됨` });
  process.exit(0);
}

const raw = await fetchData();
const statDate = raw.statDate.replace(/\./g, '-');
const file = path.join(DATA, statDate + '.json');
const isNew = !(await exists(file));
if (isNew) await fs.writeFile(file, JSON.stringify(raw));

// 처음 갱신을 확인한 시각 기록
const stFile = path.join(DATA, 'state.json');
let st = { updateSeen: {} };
try { st = { ...st, ...JSON.parse(await fs.readFile(stFile, 'utf8')) }; } catch {}
if (isNew && !st.updateSeen[statDate]) st.updateSeen[statDate] = nowKst + ' (github-actions)';
await fs.writeFile(stFile, JSON.stringify(st, null, 1));

const dates = await build();
out({ statDate, expected, isNew, notUpdatedYet: statDate < expected, dates });

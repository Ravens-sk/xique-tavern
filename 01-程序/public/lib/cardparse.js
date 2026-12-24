/**
 * 角色卡 / 世界书解析（浏览器与 Node 通用 ES Module）
 *
 * 支持：
 *   - PNG 卡片：tEXt / iTXt 块里的 `chara`(V2 base64) 与 `ccv3`(V3 base64)
 *   - JSON 卡片：Character Card V1（顶层平铺）、V2（spec + data）、V3（spec + data + assets）
 *   - 世界书：SillyTavern `{entries:{0:{...}}}`、`{entries:[...]}`、裸数组、卡片内嵌 `character_book`
 */

const utf8 = (u8) => new TextDecoder('utf-8').decode(u8);
const latin1 = (u8) => new TextDecoder('latin1').decode(u8);

/** 从 ArrayBuffer 里取出所有 PNG 文本块，返回 { key: string } */
export function pngTextChunks(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 8) throw new Error('文件太小，不是 PNG');
  for (let i = 0; i < 8; i++) if (bytes[i] !== sig[i]) throw new Error('不是 PNG 文件（缺少 PNG 签名）');

  const dv = new DataView(arrayBuffer);
  const out = {};
  let off = 8;

  while (off + 8 <= bytes.length) {
    const len = dv.getUint32(off); off += 4;
    if (off + 4 > bytes.length) break;
    const type = latin1(bytes.subarray(off, off + 4)); off += 4;
    if (off + len > bytes.length) break;
    const data = bytes.subarray(off, off + len);
    off += len + 4; // 跳过 CRC

    if (type === 'tEXt') {
      const z = data.indexOf(0);
      if (z < 0) continue;
      out[latin1(data.subarray(0, z))] = latin1(data.subarray(z + 1));
    } else if (type === 'iTXt') {
      const z = data.indexOf(0);
      if (z < 0) continue;
      const key = latin1(data.subarray(0, z));
      let p = z + 1;
      if (p + 2 > data.length) continue;
      const compFlag = data[p]; p += 2; // compFlag + compMethod
      let z2 = data.indexOf(0, p); if (z2 < 0) continue; p = z2 + 1; // languageTag
      let z3 = data.indexOf(0, p); if (z3 < 0) continue; p = z3 + 1; // translatedKeyword
      const bodyBytes = data.subarray(p);
      if (compFlag) { out[key + '__compressed'] = '1'; continue; }
      out[key] = utf8(bodyBytes);
    } else if (type === 'IEND') {
      break;
    }
  }
  return out;
}

function b64ToUtf8(b64) {
  const clean = String(b64).replace(/\s+/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return utf8(bytes);
}

function decodeCardPayload(text) {
  const t = String(text || '').trim();
  if (!t.startsWith('{')) {
    try { return JSON.parse(b64ToUtf8(t)); } catch (e) { /* 落到下面 */ }
    const b64 = t.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(b64ToUtf8(b64));
  }
  return JSON.parse(t);
}

/** 从 PNG 抽出角色卡 JSON（优先 ccv3，再 chara） */
export function extractCardFromPng(arrayBuffer) {
  const chunks = pngTextChunks(arrayBuffer);
  for (const key of ['ccv3', 'chara', 'ccv2', 'character']) {
    if (chunks[key]) return decodeCardPayload(chunks[key]);
  }
  const compressed = Object.keys(chunks).filter((k) => k.endsWith('__compressed'));
  if (compressed.length) throw new Error('卡片使用了压缩 iTXt 块，暂不支持，请导出为 JSON 后导入');
  throw new Error('这张 PNG 里没有角色卡数据（缺 chara / ccv3 块）');
}

/** 把任意格式的角色卡归一化成前端用的结构 */
export function normalizeCard(raw) {
  const src = raw || {};
  const isSpec = typeof src.spec === 'string' && src.spec.startsWith('chara_card');
  const d = isSpec ? (src.data || {}) : src;

  const pick = (...names) => {
    for (const n of names) {
      if (d[n] !== undefined && d[n] !== null && d[n] !== '') return d[n];
    }
    return '';
  };

  const alt = Array.isArray(d.alternate_greetings) ? d.alternate_greetings.filter(Boolean) : [];
  const book = d.character_book || d.world_info || d.world || null;
  const ext = d.extensions && typeof d.extensions === 'object' ? d.extensions : {};

  return {
    spec: isSpec ? src.spec : 'chara_card_v1',
    name: String(pick('name', 'char_name') || '未命名角色'),
    description: String(pick('description', 'char_persona', 'persona') || ''),
    personality: String(pick('personality', 'char_personality') || ''),
    scenario: String(pick('scenario', 'world_scenario') || ''),
    firstMes: String(pick('first_mes', 'char_greeting', 'greeting') || ''),
    mesExample: String(pick('mes_example', 'example_dialogue') || ''),
    systemPrompt: String(pick('system_prompt') || ''),
    postHistory: String(pick('post_history_instructions') || ''),
    creatorNotes: String(pick('creator_notes', 'creatorcomment') || ''),
    creator: String(pick('creator') || ''),
    version: String(pick('character_version') || ''),
    tags: Array.isArray(d.tags) ? d.tags.map(String) : [],
    alternateGreetings: alt.map(String),
    regexp: Array.isArray(ext.regexp) ? ext.regexp.filter((r) => r && r.regex) : [],
    statusbar: String(ext.statusbar || ''),
    source: String(ext.source || ''),
    regexOn: true,
    worldInfo: normalizeWorldInfo(book),
    raw: raw
  };
}

/** 世界书归一化：统一成扁平条目数组 */
export function normalizeWorldInfo(book) {
  if (!book) return [];
  let arr = [];
  if (Array.isArray(book)) arr = book;
  else if (Array.isArray(book.entries)) arr = book.entries;
  else if (book.entries && typeof book.entries === 'object') arr = Object.values(book.entries);
  else if (Array.isArray(book.entry) || (book.entry && typeof book.entry === 'object')) {
    arr = Array.isArray(book.entry) ? book.entry : Object.values(book.entry);
  }

  return arr
    .map((e, i) => {
      const keys = Array.isArray(e.key) ? e.key
        : Array.isArray(e.keys) ? e.keys
          : typeof e.key === 'string' ? e.key.split(',') : [];
      const secondary = Array.isArray(e.keysecondary) ? e.keysecondary
        : Array.isArray(e.secondary_keys) ? e.secondary_keys : [];
      return {
        uid: e.uid !== undefined ? e.uid : i,
        name: String(e.comment || e.name || e.memo || ('条目 ' + (i + 1))),
        keys: keys.map((k) => String(k).trim()).filter(Boolean),
        secondary: secondary.map((k) => String(k).trim()).filter(Boolean),
        content: String(e.content || ''),
        constant: !!(e.constant || e.always),
        selective: e.selective !== false,
        logic: Number(e.selectiveLogic !== undefined ? e.selectiveLogic : (e.selective_logic || 0)),
        order: Number(e.order !== undefined ? e.order : 100),
        position: Number(e.position !== undefined ? e.position : 4),
        depth: Number(e.depth !== undefined ? e.depth : 4),
        probability: Number(e.probability !== undefined ? e.probability : 100),
        enabled: !(e.disable === true || e.enabled === false),
        role: Number(e.role !== undefined ? e.role : 0)
      };
    })
    .filter((e) => e.content && e.content.trim());
}

/** 世界书条目是否命中（selectiveLogic: 0=AND_ANY 1=NOT_ALL 2=NOT_ANY 3=AND_ALL） */
export function entryMatches(entry, scanText, rand = Math.random) {
  if (!entry.enabled) return false;
  if (entry.constant) return true;
  if (!entry.keys.length) return false;
  const text = String(scanText || '');
  const has = (k) => text.includes(k);

  const anyMain = entry.keys.some(has);
  if (!entry.selective || !entry.secondary.length) return anyMain ? roll(entry, rand) : false;

  const anySec = entry.secondary.some(has);
  const allSec = entry.secondary.every(has);
  const allMain = entry.keys.every(has);
  let hit = false;
  switch (entry.logic) {
    case 1: hit = anyMain && !allSec; break; // NOT_ALL
    case 2: hit = anyMain && !anySec; break; // NOT_ANY
    case 3: hit = anyMain && allSec && allMain; break; // AND_ALL
    default: hit = anyMain && anySec; break; // AND_ANY
  }
  return hit ? roll(entry, rand) : false;
}

function roll(entry, rand) {
  const p = Number(entry.probability);
  if (!Number.isFinite(p) || p >= 100) return true;
  if (p <= 0) return false;
  return rand() * 100 < p;
}

/** 选取本次要注入的世界书条目，返回按 order 升序排列的数组 */
export function selectWorldInfo(entries, scanText, rand = Math.random) {
  const picked = (entries || []).filter((e) => entryMatches(e, scanText, rand));
  picked.sort((a, b) => a.order - b.order);
  return picked;
}

/** 极简 token 估算：中文按 1 字≈1.1 token，其他按 3.5 字符≈1 token */
export function estimateTokens(text) {
  if (!text) return 0;
  const s = String(text);
  const cjk = (s.match(/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/g) || []).length;
  return Math.ceil(cjk * 1.1 + (s.length - cjk) / 3.5) + 4;
}

export function normalizeSettings(s) {
  const n = Object.assign({}, s);
  n.name = String(n.name || '未命名角色').trim();
  n.description = String(n.description || '');
  n.personality = String(n.personality || '');
  n.scenario = String(n.scenario || '');
  n.firstMes = String(n.firstMes || '');
  n.mesExample = String(n.mesExample || '');
  n.systemPrompt = String(n.systemPrompt || '');
  n.postHistory = String(n.postHistory || '');
  n.worldInfo = Array.isArray(n.worldInfo) ? n.worldInfo : normalizeWorldInfo(n.worldInfo);
  n.alternateGreetings = Array.isArray(n.alternateGreetings) ? n.alternateGreetings.map(String) : [];
  n.tags = Array.isArray(n.tags) ? n.tags.map(String) : [];
  return n;
}

/** 导出成 V2 规范 JSON（可被 SillyTavern 等前端直接吃回去） */
export function toV2(card) {
  const c = normalizeSettings(card);
  return {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: c.name,
      description: c.description,
      personality: c.personality,
      scenario: c.scenario,
      first_mes: c.firstMes,
      mes_example: c.mesExample,
      creator_notes: c.creatorNotes || '',
      system_prompt: c.systemPrompt || '',
      post_history_instructions: c.postHistory || '',
      alternate_greetings: c.alternateGreetings || [],
      tags: c.tags || [],
      creator: c.creator || 'magpie-tavern',
      character_version: c.version || '1.0',
      extensions: {},
      character_book: c.worldInfo && c.worldInfo.length
        ? {
          name: c.name + ' 的世界书',
          entries: c.worldInfo.map((e, i) => ({
            id: i,
            keys: e.keys,
            secondary_keys: e.secondary,
            comment: e.name,
            content: e.content,
            constant: !!e.constant,
            selective: e.selective !== false,
            insertion_order: e.order,
            enabled: e.enabled !== false,
            position: e.position === 4 ? 'at_depth' : 'before_char',
            extentions: { depth: e.depth, probability: e.probability }
          }))
        }
        : undefined
    }
  };
}

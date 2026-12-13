(() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const state = {
    data: null,
    groupByName: new Map(),
    partByP: new Map(),
    busy: false,
    objectUrl: null,
    currentFile: null,
    lastAnalysis: null,
    worker: null,
    workerModel: null,
    workerPromise: null,
    baseW: 0,
    baseH: 0,
    iconData: null,
    landmarkData: null,
    landmarkByIcon: new Map(),
    iconTemplates: [],
    pointData: null,
    pointScale: 0,
    pointsByKind: { waypoint: [], domain: [], statue: [], boss: [] },
    terrain: { ready: false, w: 0, h: 0, data: null },
    questData: null,
  };

  const els = {
    dropzone: $('#dropzone'),
    fileInput: $('#fileInput'),
    dzIdle: $('#dzIdle'),
    dzPreview: $('#dzPreview'),
    previewImg: $('#previewImg'),
    previewMeta: $('#previewMeta'),
    removeImg: $('#removeImg'),
    textInput: $('#textInput'),
    textBtn: $('#textBtn'),
    status: $('#status'),
    results: $('#results'),
    manualList: $('#manualList'),
    questInput: $('#questInput'),
    questBtn: $('#questBtn'),
    questResult: $('#questResult'),
  };

  const OTHER_LABELS = [
    '蒙德城', '果酒湖', '低语森林', '千风神殿', '鹰翔海滩', '坠星山谷', '风起地',
    '望风山地', '望风角', '摘星崖', '清泉镇', '晨曦酒庄', '奔狼领', '明冠峡',
    '风龙废墟', '达达乌帕谷', '誓言岬', '马斯克礁',
  ];

  init();

  async function init() {
    preloadTerrain();
    loadQuestData();
    wireQuestEvents();
    try {
      const res = await fetch('assets/guide.json');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      state.data = await res.json();
    } catch (err) {
      els.status.innerHTML =
        '<div class="status-inner error"><div class="status-ico">!</div><div>攻略数据加载失败，请刷新页面重试。</div></div>';
      return;
    }
    for (const g of state.data.groups) {
      g.ocrAliases = Array.from(new Set([g.name, ...g.aliases.filter((a) => a.length >= 3)]));
      g.matchable = g.name !== '主线必拿';
    }
    for (const r of state.data.regions) state.partByP.set(r.p, r);
    for (const g of state.data.groups) state.groupByName.set(g.name, g);
    await loadIconData();
    renderManual();
    wireEvents();
  }

  async function loadIconData() {
    try {
      const res = await fetch('assets/icons.json');
      if (res.ok) state.iconData = await res.json();
    } catch (err) {
      console.warn('图标特征库加载失败，小地图模式将只能提示图标类型', err);
    }
    try {
      const res = await fetch('assets/landmarks.json');
      if (res.ok) state.landmarkData = await res.json();
    } catch (err) {
      console.warn('图标地点对照加载失败', err);
    }
    try {
      const res = await fetch('assets/points.json');
      if (res.ok) state.pointData = await res.json();
    } catch (err) {
      console.warn('点位库加载失败，精确定位不可用', err);
    }
    for (const l of (state.landmarkData && state.landmarkData.landmarks) || []) {
      state.landmarkByIcon.set(l.iconType, l);
    }
    if (state.pointData && Array.isArray(state.pointData.points)) {
      state.pointScale = Number(state.pointData.s) || 1.2;
      for (const p of state.pointData.points) {
        if (!p || !Object.prototype.hasOwnProperty.call(state.pointsByKind, p.k)) continue;
        const x = Number(p.x);
        const y = Number(p.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        state.pointsByKind[p.k].push({ k: p.k, x, y, n: p.n || '' });
      }
    }
    const types = (state.iconData && state.iconData.types) || {};
    for (const [id, t] of Object.entries(types)) {
      const rows = t && t.features && t.features.symbol && t.features.symbol.template24;
      if (!Array.isArray(rows) || rows.length !== 24) continue;
      const grid = new Uint8Array(576);
      let ok = true;
      for (let y = 0; y < 24; y++) {
        const row = String(rows[y] || '');
        if (row.length !== 24) {
          ok = false;
          break;
        }
        for (let x = 0; x < 24; x++) if (row[x] === '1') grid[y * 24 + x] = 1;
      }
      if (ok) state.iconTemplates.push({ id, type: t, grid });
    }
  }

  async function loadQuestData() {
    try {
      const res = await fetch('assets/site_geo.json');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const d = await res.json();
      if (!d || !Array.isArray(d.quests) || !Array.isArray(d.steps)) throw new Error('格式不对');
      state.questData = d;
    } catch (err) {
      console.warn('任务数据加载失败，任务搜索不可用', err);
    }
  }

  /* ---------------- basics ---------------- */

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtTime(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  function biliUrl(p, t) {
    return `https://www.bilibili.com/video/${state.data.video.bvid}?p=${p}&t=${Math.max(0, Math.round(t))}`;
  }

  function norm(str) {
    return String(str || '')
      .replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '')
      .toLowerCase();
  }

  function bigrams(str) {
    const s = norm(str);
    const out = new Set();
    for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
    return out;
  }

  function levenshtein(a, b) {
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    let prev = new Array(b.length + 1);
    let cur = new Array(b.length + 1);
    for (let j = 0; j <= b.length; j++) prev[j] = j;
    for (let i = 1; i <= a.length; i++) {
      cur[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      }
      [prev, cur] = [cur, prev];
    }
    return prev[b.length];
  }

  function sim(a, b) {
    const x = norm(a);
    const y = norm(b);
    if (!x || !y) return 0;
    if (x === y) return 1;
    if (x.length >= 3 && y.length >= 3 && (x.includes(y) || y.includes(x))) {
      const ratio = Math.min(x.length, y.length) / Math.max(x.length, y.length);
      return 0.76 + 0.24 * ratio;
    }
    const lev = 1 - levenshtein(x, y) / Math.max(x.length, y.length);
    const gx = bigrams(x);
    const gy = bigrams(y);
    let inter = 0;
    for (const g of gx) if (gy.has(g)) inter++;
    const dice = gx.size + gy.size ? (2 * inter) / (gx.size + gy.size) : 0;
    return Math.max(lev, dice * 0.92);
  }

  function setStatus(opts) {
    if (!opts || !opts.text) {
      els.status.innerHTML = '';
      return;
    }
    const { text, progress = null, indeterminate = false, error = false, detail = '' } = opts;
    const bar =
      progress == null && !indeterminate
        ? ''
        : `<div class="progress ${indeterminate ? 'indeterminate' : ''}"><span style="${progress != null ? `width:${Math.max(0, Math.min(100, progress))}%` : ''}"></span></div>`;
    els.status.innerHTML = `<div class="status-inner ${error ? 'error' : ''}">
      <div class="status-ico">${error ? '!' : '<div class="spinner"></div>'}</div>
      <div style="flex:1;min-width:0"><div>${escapeHtml(text)}</div>${detail ? `<div style="font-size:11px;color:var(--muted);margin-top:3px">${escapeHtml(detail)}</div>` : ''}${bar}</div>
    </div>`;
  }

  function setBusy(busy) {
    state.busy = busy;
    els.dropzone.classList.toggle('is-busy', busy);
    els.dropzone.style.pointerEvents = busy ? 'none' : '';
    els.textBtn.disabled = busy;
  }

  function scrollToResults() {
    if (!els.results.hidden) {
      els.results.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  /* ---------------- manual list ---------------- */

  function renderManual() {
    els.manualList.innerHTML = state.data.groups
      .map((g) => {
        const parts = g.parts
          .map((p) => {
            const r = state.partByP.get(p);
            const label = r.partNo ? `第${r.partNo}段` : `分P ${r.p}`;
            return `<button type="button" data-p="${r.p}" title="${escapeHtml(r.part)}">${label} · #${r.start}–#${r.end}</button>`;
          })
          .join('');
        return `<div class="manual-item">
          <div class="m-head"><strong>${escapeHtml(g.name)}</strong><small>${g.count} 个 · #${g.start}–#${g.end}</small></div>
          <p>${g.name === '主线必拿' ? '主线任务获取，不在大地图上' : g.parts.length > 1 ? `攻略分 ${g.parts.length} 段，按你在地图上的位置选择` : `攻略分P ${g.parts[0]}`}</p>
          <div class="m-btns">${parts}</div>
        </div>`;
      })
      .join('');
  }

  /* ---------------- result rendering ---------------- */

  function renderGroup(name, opts = {}) {
    const group = state.groupByName.get(name);
    if (!group) return;
    const part = opts.openPart ? state.partByP.get(opts.openPart) : group.parts.length === 1 ? state.partByP.get(group.parts[0]) : null;
    const evidence = opts.evidence || [];
    const badge =
      group.parts.length === 1 && part
        ? `<div class="result-badge"><strong>${part.count}</strong><span>本段神瞳</span></div>`
        : `<div class="result-badge"><strong>${group.count}</strong><span>区域神瞳</span></div>`;

    const partChips =
      group.parts.length > 1
        ? `<div class="part-picker" role="group" aria-label="选择攻略分段">${group.parts
            .map((p) => {
              const r = state.partByP.get(p);
              return `<button class="part-chip ${part && part.p === p ? 'active' : ''}" type="button" data-part="${p}">
                <strong>${r.partNo ? `第${r.partNo}段` : `分P ${p}`}</strong>
                <small>#${r.start}–#${r.end} · ${r.count} 个 · ${fmtTime(r.duration)}</small>
              </button>`;
            })
            .join('')}</div>`
        : '';

    const notice =
      group.parts.length > 1
        ? `<p class="notice">「${escapeHtml(group.name)}」在攻略里分成 ${group.parts.length} 段，共 ${group.count} 个风神瞳。仅凭地名无法判断你位于第几段——下面列出全部编号，请按你的实际位置选一段，不替你猜。</p>`
        : '';
    const extraNotice = opts.notice ? `<p class="notice">${escapeHtml(opts.notice)}</p>` : '';

    els.results.innerHTML = `<div class="result-card">
      <div class="result-top">
        <div style="min-width:0">
          <span class="eyebrow">${escapeHtml(opts.eyebrow || '识别结果')}</span>
          <h2 class="result-title">${escapeHtml(group.name)}</h2>
          <p class="result-sub">共 <b>${group.count}</b> 个风神瞳 · 编号 <b>#${group.start}–#${group.end}</b>${group.parts.length === 1 ? ` · 攻略分P ${group.parts[0]}` : ` · 攻略分 ${group.parts.length} 段`}</p>
        </div>
        ${badge}
      </div>
      ${opts.iconPanel || ''}
      ${opts.coordLine || ''}
      ${evidence.length ? `<div class="evidence">${evidence.map((e) => `<span>${escapeHtml(e)}</span>`).join('')}</div>` : ''}
      ${extraNotice}
      ${notice}
      ${partChips}
      ${part ? renderPartContent(part) : ''}
      <div class="result-tools">
        <span>只覆盖蒙德风神瞳 66 个，不是全游戏。</span>
        <span><button class="link-btn" type="button" data-reset="1">不是这里？重新识别 / 选区域</button></span>
      </div>
    </div>`;
    els.results.hidden = false;
    scrollToResults();
  }

  function renderPartContent(part) {
    const items = part.times
      .map((t, i) => {
        const num = part.start + i;
        const line = nearestLine(part, t);
        return `<article class="item">
          <div class="item-num">${num}</div>
          <div class="item-body">
            <div class="item-head">
              <h4>风神瞳 #${num}</h4>
              <a class="jump" href="${biliUrl(part.p, t)}" target="_blank" rel="noopener noreferrer">${fmtTime(t)} 跳到 B 站 ↗</a>
            </div>
            ${line ? `<p class="quote">${escapeHtml(line.text)} <em>· ${fmtTime(line.t)}</em></p>` : '<p class="quote">这一段没有可用转写，直接看视频即可。</p>'}
          </div>
        </article>`;
      })
      .join('');

    const refs = part.segments
      .map(
        (s) => `<li class="ref-row"><a href="${biliUrl(part.p, s.t)}" target="_blank" rel="noopener noreferrer">${fmtTime(s.t)}</a><span>${escapeHtml(s.text)}</span></li>`
      )
      .join('');

    return `<div class="part-content">
      <div class="part-head">
        <div>
          <h3>${escapeHtml(part.name)}</h3>
          <p>${part.count} 个风神瞳 · #${part.start}–#${part.end} · 攻略时长 ${fmtTime(part.duration)} · 分P ${part.p}</p>
        </div>
        <a class="btn ghost small" href="${biliUrl(part.p, 0)}" target="_blank" rel="noopener noreferrer">打开完整分P ↗</a>
      </div>
      <div class="item-list">${items}</div>
      <details class="ref-lines" ${part.segments.length <= 130 ? 'open' : ''}>
        <summary>本段转写整理 · ${part.segments.length} 句（非原字幕） <span>点击时间可直接跳到视频对应秒</span></summary>
        <div class="ref-body">
          <ol>${refs}</ol>
          <p class="ref-note">语音转写可能存在同音字错误，已做轻度校正，仅供定位对照；完整内容以原视频为准。</p>
        </div>
      </details>
    </div>`;
  }

  function nearestLine(part, t) {
    let best = null;
    let bestScore = Infinity;
    for (const s of part.segments) {
      if (s.t < t - 6) continue;
      const d = Math.abs(s.t - t);
      if (d < bestScore) {
        bestScore = d;
        best = s;
      }
      if (s.t > t + 18 && best) break;
    }
    if (best) return best;
    for (const s of part.segments) {
      const d = Math.abs(s.t - t);
      if (d < bestScore) {
        bestScore = d;
        best = s;
      }
    }
    return best;
  }

  function renderCandidates(opts = {}) {
    const { title = '没有十足的把握，先不猜', message = '', hint = '', hits = [], notes = [], extraHtml = '', coordLine = '', eyebrow = '不能确定' } = opts;
    const hitHtml = hits.length
      ? `<div class="hit-list">${hits
          .map(
            (h, i) => `<div class="hit">
              <div class="hit-rank">${i + 1}</div>
              <div>
                <strong>${escapeHtml(h.part.name)} · #${h.part.start}–#${h.part.end}</strong>
                <small>分P ${h.part.p} · ${fmtTime(h.seg.t)} · ${escapeHtml(h.seg.text)}</small>
              </div>
              <a class="btn small" href="${biliUrl(h.part.p, h.seg.t)}" target="_blank" rel="noopener noreferrer">看这一段 ↗</a>
            </div>`
          )
          .join('')}</div>`
      : '';
    const notesHtml = notes.length ? `<div class="evidence">${notes.map((n) => `<span>${escapeHtml(n)}</span>`).join('')}</div>` : '';

    const cards = state.data.groups
      .map((g) => {
        const parts =
          g.parts.length > 1
            ? `<div class="mini-parts">${g.parts
                .map((p) => {
                  const r = state.partByP.get(p);
                  return `<span>第${r.partNo}段 #${r.start}–#${r.end}</span>`;
                })
                .join('')}</div>`
            : '';
        return `<button class="candidate ${g.name === hint ? 'is-hint' : ''}" type="button" data-group="${escapeHtml(g.name)}">
          <strong>${escapeHtml(g.name)}</strong>
          <small>${g.count} 个 · #${g.start}–#${g.end}${g.name === '主线必拿' ? ' · 主线任务' : ''}</small>
          ${parts}
        </button>`;
      })
      .join('');

    els.results.innerHTML = `<div class="result-card">
      <div class="candidates-head">
        <span class="eyebrow">${escapeHtml(eyebrow)}</span>
        <h2>${escapeHtml(title)}</h2>
        ${message ? `<p>${escapeHtml(message)}</p>` : ''}
      </div>
      ${extraHtml}
      ${coordLine}
      ${notesHtml}
      ${hitHtml}
      <div class="candidate-grid" style="margin-top:22px">${cards}</div>
      <div class="result-tools">
        <span>只覆盖蒙德风神瞳 66 个；点一个区域即可查看对应编号与时间点。</span>
        <span><button class="link-btn" type="button" data-reset="1">重新上传 / 描述</button></span>
      </div>
    </div>`;
    els.results.hidden = false;
    scrollToResults();
  }

  /* ---------------- events ---------------- */

  function wireEvents() {
    els.dropzone.addEventListener('click', (e) => {
      if (e.target.closest('#removeImg')) return;
      els.fileInput.click();
    });
    els.dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        els.fileInput.click();
      }
    });
    els.fileInput.addEventListener('change', () => {
      const f = els.fileInput.files && els.fileInput.files[0];
      if (f) handleFile(f);
      els.fileInput.value = '';
    });

    ['dragenter', 'dragover'].forEach((ev) =>
      els.dropzone.addEventListener(ev, (e) => {
        e.preventDefault();
        e.stopPropagation();
        els.dropzone.classList.add('is-drag');
      })
    );
    ['dragleave', 'drop'].forEach((ev) =>
      els.dropzone.addEventListener(ev, (e) => {
        e.preventDefault();
        e.stopPropagation();
        els.dropzone.classList.remove('is-drag');
      })
    );
    els.dropzone.addEventListener('drop', (e) => {
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) handleFile(f);
    });

    document.addEventListener('paste', (e) => {
      if (!e.clipboardData) return;
      const items = Array.from(e.clipboardData.items || []);
      const item = items.find((i) => i.type && i.type.startsWith('image/'));
      if (item) {
        const f = item.getAsFile();
        if (f) handleFile(f);
      }
    });

    els.removeImg.addEventListener('click', (e) => {
      e.stopPropagation();
      resetInputs();
    });

    els.textBtn.addEventListener('click', () => {
      const q = els.textInput.value.trim();
      if (!q) {
        setStatus({ text: '先写一句你看到的画面，例如「蒲公英旁边的坡上」。', error: false });
        els.textInput.focus();
        return;
      }
      handleText(q);
    });
    els.textInput.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        els.textBtn.click();
      }
    });

    els.manualList.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-p]');
      if (!b) return;
      const part = state.partByP.get(Number(b.dataset.p));
      if (!part) return;
      renderGroup(part.base, { openPart: part.p, evidence: ['手动选择'] });
    });

    els.results.addEventListener('click', (e) => {
      const partBtn = e.target.closest('button[data-part]');
      if (partBtn) {
        const part = state.partByP.get(Number(partBtn.dataset.part));
        if (part) renderGroup(part.base, { openPart: part.p, evidence: state.lastAnalysis ? state.lastAnalysis.evidence : ['手动选择'] });
        return;
      }
      const groupBtn = e.target.closest('button[data-group]');
      if (groupBtn) {
        renderGroup(groupBtn.dataset.group, { evidence: ['手动选择'] });
        return;
      }
      if (e.target.closest('[data-reset]')) {
        resetInputs();
        els.dropzone.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  }

  function resetInputs() {
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = null;
    state.currentFile = null;
    state.lastAnalysis = null;
    els.previewImg.removeAttribute('src');
    els.dzPreview.classList.add('hidden');
    els.dzIdle.classList.remove('hidden');
    els.results.hidden = true;
    els.results.innerHTML = '';
    setStatus(null);
    els.textInput.value = '';
    els.fileInput.value = '';
  }

  /* ---------------- text search ---------------- */

  function handleText(query) {
    const q = norm(query);
    if (q.length < 2) {
      setStatus({ text: '描述太短了，至少写两个字。', error: false });
      return;
    }
    setStatus({ text: '正在攻略转写里检索…', indeterminate: true });

    const matches = [];
    for (const g of state.data.groups) {
      for (const alias of g.aliases) {
        const a = norm(alias);
        if (!a) continue;
        let idx = q.indexOf(a);
        while (idx !== -1) {
          matches.push({ group: g, len: a.length, start: idx, end: idx + a.length, alias: a });
          idx = q.indexOf(a, idx + 1);
        }
      }
    }
    const kept = matches.filter(
      (m) => !matches.some((o) => o.len > m.len && o.start <= m.start && o.end >= m.end)
    );
    if (kept.length) {
      const maxLen = kept.reduce((m, x) => Math.max(m, x.len), 0);
      if (maxLen < 3) {
        const ambiguous = Array.from(
          new Set(
            state.data.groups
              .filter(
                (g) =>
                  g.name.startsWith(q) ||
                  g.aliases.some((a) => {
                    const na = norm(a);
                    return na.startsWith(q) || q.startsWith(na);
                  })
              )
              .map((g) => g.name)
          )
        );
        if (ambiguous.length > 1) {
          setStatus(null);
          renderCandidates({
            title: '这个说法太笼统',
            message: `「${q}」可能指 ${ambiguous.map((n) => `「${n}」`).join('、')}，请说得更具体，或直接选一个区域。`,
            hint: ambiguous[0],
          });
          return;
        }
      }
      const byGroup = new Map();
      for (const m of kept) {
        const prev = byGroup.get(m.group.name);
        if (!prev || m.len > prev.len) byGroup.set(m.group.name, m);
      }
      const names = Array.from(byGroup.keys());
      setStatus(null);
      if (names.length === 1) {
        state.lastAnalysis = { evidence: [`描述中提到「${names[0]}」`] };
        renderGroup(names[0], { evidence: state.lastAnalysis.evidence });
      } else {
        renderCandidates({
          title: '描述里出现了多个区域',
          message: `你的描述同时提到 ${names.map((n) => `「${n}」`).join('、')}，请自己选一个。`,
          hint: names[0],
        });
      }
      return;
    }

    const qg = bigrams(q);
    if (!qg.size) {
      setStatus({ text: '没读懂这段描述，换个说法再试。', error: true });
      return;
    }
    const hits = [];
    for (const part of state.data.regions) {
      let best = null;
      for (const seg of part.segments) {
        const sg = bigrams(seg.text);
        if (!sg.size) continue;
        let inter = 0;
        for (const g of qg) if (sg.has(g)) inter++;
        const score = inter / qg.size + Math.min(0.12, inter * 0.02);
        if (!best || score > best.score) best = { score, seg };
      }
      if (best && best.score >= 0.14) hits.push({ part, score: best.score, seg: best.seg });
    }
    hits.sort((a, b) => b.score - a.score);
    setStatus(null);
    if (!hits.length) {
      renderCandidates({
        title: '描述没有撞上任何攻略段落',
        message: '按规则不猜。可以换一句描述，或直接从下面的区域里选。',
      });
      return;
    }
    const top = hits.slice(0, 4);
    renderCandidates({
      title: '找到相关段落，但还不能确定位置',
      message: '这些是转写里和你描述最接近的段落。请点「看这一段」确认，或直接选区域。',
      hint: top[0].part.base,
      hits: top,
      notes: [`按描述检索到 ${top.length} 个候选段落`],
    });
  }

  /* ---------------- image upload & OCR ---------------- */

  async function handleFile(file) {
    if (state.busy) return;
    if (!file.type || !file.type.startsWith('image/')) {
      setStatus({ text: '这个文件不是图片，请换一张截图。', error: true });
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setStatus({ text: '图片超过 20MB，请压缩后再试。', error: true });
      return;
    }
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.currentFile = file;
    state.objectUrl = URL.createObjectURL(file);
    state.lastAnalysis = null;
    els.previewImg.src = state.objectUrl;
    els.previewMeta.textContent = `${file.name || '剪贴板图片'} · ${(file.size / 1024 / 1024).toFixed(1)} MB`;
    els.dzPreview.classList.remove('hidden');
    els.dzIdle.classList.add('hidden');
    els.results.hidden = true;
    els.results.innerHTML = '';
    await analyzeImage(file);
  }

  async function analyzeImage(file) {
    setBusy(true);
    const t0 = performance.now();
    try {
      setStatus({ text: '正在读取截图…', indeterminate: true });
      const img = await loadImage(state.objectUrl);

      setStatus({ text: '正在检查是不是游戏画面小地图…', indeterminate: true });
      const gate = detectMinimapGate(img);
      if (gate) {
        setStatus({ text: '正在识别小地图图标…', indeterminate: true });
        const mm = analyzeMinimap(img, gate, t0);
        state.lastAnalysis = mm;
        setStatus(null);
        renderMinimapResult(mm);
        return;
      }

      const MAX = 1600;
      const scale = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      state.baseW = w;
      state.baseH = h;
      const base = document.createElement('canvas');
      base.width = w;
      base.height = h;
      const bctx = base.getContext('2d', { willReadFrequently: true });
      bctx.imageSmoothingQuality = 'high';
      bctx.drawImage(img, 0, 0, w, h);
      const imageData = bctx.getImageData(0, 0, w, h);

      setStatus({ text: '正在寻找玩家箭头…', indeterminate: true });
      const arrow = detectArrow(imageData.data, w, h);

      if (!window.Tesseract) {
        throw new Error('OCR 组件未加载，请刷新页面或直接用文字描述。');
      }

      if (!state.workerModel) state.workerModel = pickModel();
      setStatus({ text: '正在加载中文识别模型…', indeterminate: true, detail: modelLabel() });
      const worker = await ensureWorker((msg, progress) => {
        setStatus({ text: msg, progress, indeterminate: progress == null });
      });

      const lines = [];
      for (let i = 0; i < 3; i++) {
        setStatus({
          text: `正在读取地图文字（${i + 1}/3）…`,
          progress: Math.round((i / 3) * 100),
          detail: '多阈值扫描，尽量不漏掉地名',
        });
        const batch = await ocrOneVariant(worker, imageData, w, h, i);
        lines.push(...batch);
      }
      const merged = mergeLines(lines);

      setStatus({ text: '正在匹配区域…', indeterminate: true });
      const analysis = decideFromLines(merged, arrow, {
        w,
        h,
        ms: Math.round(performance.now() - t0),
        model: state.workerModel,
      });
      analysis.lines = merged.length;
      analysis.arrow = arrow;
      analysis.evidence = analysis.evidence || [];
      state.lastAnalysis = analysis;

      base.width = base.height = 0;
      setStatus(null);
      if (analysis.type === 'group') {
        renderGroup(analysis.group.name, { evidence: analysis.evidence });
      } else {
        renderCandidates({
          title: analysis.title || '没有十足的把握，先不猜',
          message: analysis.message,
          hint: analysis.hint,
          notes: analysis.evidence,
        });
      }
    } catch (err) {
      console.error(err);
      setStatus({ text: '这张图没识别成功：' + (err && err.message ? err.message : '未知错误'), error: true });
      renderCandidates({
        title: '识别中断，按规则不猜',
        message: '可以换一张更清晰的大地图截图（能看到地名），或者直接用文字描述 / 手动选区域。',
      });
    } finally {
      setBusy(false);
    }
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('图片解码失败'));
      img.src = src;
    });
  }

  function pickModel() {
    const p = new URLSearchParams(location.search);
    if (p.get('fast') === '1') return 'fast';
    if (p.get('best') === '1') return 'best';
    const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
    const mem = navigator.deviceMemory || 8;
    return mobile || mem <= 4 ? 'fast' : 'best';
  }

  function modelLabel() {
    return state.workerModel === 'fast'
      ? '轻量模型约 1.7MB，适合手机；首次加载后会缓存'
      : '精细模型约 20MB，桌面端识别更稳；首次加载后会缓存';
  }

  async function ensureWorker(onLog) {
    if (state.worker) return state.worker;
    if (state.workerPromise) return state.workerPromise;
    const model = state.workerModel || pickModel();
    state.workerModel = model;
    const baseUrl = new URL('.', location.href).href;
    const workerPath = new URL('vendor/tesseract/worker.min.js', baseUrl).href;
    const corePath = new URL('vendor/tesseract/tesseract-core-simd-lstm.wasm.js', baseUrl).href;
    const langPath = new URL(`vendor/tessdata-${model}/`, baseUrl).href.replace(/\/$/, '');
    const statusMap = {
      'loading tesseract core': '正在加载 OCR 内核…',
      'initializing tesseract': '正在初始化识别引擎…',
      'loading language traineddata': '正在加载中文识别模型…',
      'initializing api': '正在准备识别…',
      'recognizing text': '正在读取文字…',
    };
    state.workerPromise = (async () => {
      const worker = await window.Tesseract.createWorker('chi_sim', 1, {
        workerPath,
        corePath,
        langPath,
        logger: (m) => {
          if (!m) return;
          const msg = statusMap[m.status] || (m.status ? m.status : '');
          if (msg) onLog(msg, typeof m.progress === 'number' ? Math.round(m.progress * 100) : null);
        },
      });
      await worker.setParameters({ tessedit_pageseg_mode: '11' });
      state.worker = worker;
      return worker;
    })().catch((e) => {
      state.workerPromise = null;
      throw new Error('OCR 引擎加载失败：' + (e && e.message ? e.message : '浏览器不支持'));
    });
    return state.workerPromise;
  }

  function buildMask(data, w, h, kind) {
    const ink = new Uint8Array(w * h);
    for (let y = 0, p = 0; y < h; y++) {
      for (let x = 0; x < w; x++, p++) {
        const i = p * 4;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        let isInk = false;
        if (kind === 0) {
          isInk = r > 198 && g > 198 && b > 198;
        } else if (kind === 1) {
          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          const sat = max ? (max - min) / max : 0;
          isInk = max > 192 && sat < 0.3;
        } else {
          isInk = 0.299 * r + 0.587 * g + 0.114 * b > 178;
        }
        if (isInk) ink[p] = 1;
      }
    }
    return ink;
  }

  async function ocrOneVariant(worker, imageData, w, h, kind) {
    const ink = buildMask(imageData.data, w, h, kind);
    const pad = 16;
    const small = document.createElement('canvas');
    small.width = w + pad * 2;
    small.height = h + pad * 2;
    const sctx = small.getContext('2d');
    const id = sctx.createImageData(small.width, small.height);
    const d = id.data;
    for (let i = 0; i < d.length; i += 4) {
      d[i] = d[i + 1] = d[i + 2] = 255;
      d[i + 3] = 255;
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (ink[y * w + x]) {
          const p = ((y + pad) * small.width + (x + pad)) * 4;
          d[p] = d[p + 1] = d[p + 2] = 0;
        }
      }
    }
    sctx.putImageData(id, 0, 0);
    const big = document.createElement('canvas');
    big.width = small.width * 2;
    big.height = small.height * 2;
    const g = big.getContext('2d');
    g.imageSmoothingEnabled = false;
    g.drawImage(small, 0, 0, big.width, big.height);
    small.width = small.height = 0;

    let data;
    try {
      const res = await worker.recognize(big, {}, { blocks: true, text: false });
      data = res.data;
    } finally {
      big.width = big.height = 0;
    }
    const lines = [];
    for (const block of data.blocks || []) {
      for (const para of block.paragraphs || []) {
        for (const line of para.lines || []) {
          const text = String(line.text || '').replace(/\s+/g, '');
          const n = norm(text);
          if (!n || n.length < 2 || n.length > 14) continue;
          if (!/[\u4e00-\u9fa5]/.test(n)) continue;
          const bbox = line.bbox || {};
          const x0 = bbox.x0 / 2 - 16;
          const y0 = bbox.y0 / 2 - 16;
          const x1 = bbox.x1 / 2 - 16;
          const y1 = bbox.y1 / 2 - 16;
          if (x1 - x0 < 5 || y1 - y0 < 5) continue;
          if (x0 < -10 || y0 < -10 || x1 > w + 10 || y1 > h + 10) continue;
          lines.push({
            text,
            norm: n,
            conf: Number(line.confidence) || 0,
            bbox: { x0, y0, x1, y1 },
            cx: (x0 + x1) / 2,
            cy: (y0 + y1) / 2,
            variant: kind,
          });
        }
      }
    }
    return lines;
  }

  function mergeLines(lines) {
    const out = [];
    for (const line of lines) {
      if (line.conf < 18) continue;
      let dup = null;
      for (const o of out) {
        if (o.norm === line.norm && Math.hypot(o.cx - line.cx, o.cy - line.cy) < 28) {
          dup = o;
          break;
        }
      }
      if (dup) {
        if (line.conf > dup.conf) Object.assign(dup, line);
        continue;
      }
      out.push({ ...line });
    }
    return out;
  }

  /* ---------------- arrow ---------------- */

  function detectArrow(data, w, h) {
    const mask = new Uint8Array(w * h);
    const satMap = new Uint8Array(w * h);
    for (let p = 0; p < w * h; p++) {
      const i = p * 4;
      const r = data[i] / 255;
      const g = data[i + 1] / 255;
      const b = data[i + 2] / 255;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const d = max - min;
      if (d < 0.12 || max < 0.55) continue;
      let hue = 0;
      if (max === r) hue = ((g - b) / d) % 6;
      else if (max === g) hue = (b - r) / d + 2;
      else hue = (r - g) / d + 4;
      hue *= 60;
      if (hue < 0) hue += 360;
      const sat = d / max;
      if (hue >= 160 && hue <= 210 && sat >= 0.4) {
        mask[p] = 1;
        satMap[p] = Math.round(sat * 255);
      }
    }

    const label = new Int32Array(w * h);
    const stack = new Int32Array(w * h);
    let best = null;
    let nextLabel = 1;
    for (let start = 0; start < w * h; start++) {
      if (!mask[start] || label[start]) continue;
      const id = nextLabel++;
      let sp = 0;
      stack[sp++] = start;
      label[start] = id;
      let count = 0;
      let minX = w;
      let minY = h;
      let maxX = 0;
      let maxY = 0;
      let sumX = 0;
      let sumY = 0;
      let satSum = 0;
      let hiSat = 0;
      while (sp > 0) {
        const p = stack[--sp];
        const x = p % w;
        const y = (p - x) / w;
        count++;
        sumX += x;
        sumY += y;
        satSum += satMap[p];
        if (satMap[p] >= 184) hiSat++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (x > 0 && mask[p - 1] && !label[p - 1]) {
          label[p - 1] = id;
          stack[sp++] = p - 1;
        }
        if (x < w - 1 && mask[p + 1] && !label[p + 1]) {
          label[p + 1] = id;
          stack[sp++] = p + 1;
        }
        if (y > 0 && mask[p - w] && !label[p - w]) {
          label[p - w] = id;
          stack[sp++] = p - w;
        }
        if (y < h - 1 && mask[p + w] && !label[p + w]) {
          label[p + w] = id;
          stack[sp++] = p + w;
        }
      }
      if (count < 120) continue;
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (bw < w * 0.012 || bh < h * 0.012 || bw > w * 0.08 || bh > h * 0.08) continue;
      const fill = count / (bw * bh);
      const aspect = bw / bh;
      if (fill < 0.28 || aspect < 0.35 || aspect > 2.4) continue;
      const meanSat = satSum / count / 255;
      const hiFrac = hiSat / count;
      if (meanSat < 0.62 || hiFrac < 0.45) continue;
      const cx = sumX / count;
      const cy = sumY / count;
      const centerDist = Math.hypot((cx - w / 2) / w, (cy - h / 2) / h);
      const score = count * (0.6 + hiFrac) * (1.2 - Math.min(1, centerDist * 2) * 0.35);
      if (!best || score > best.score) {
        best = { x: cx, y: cy, area: count, bbox: { x0: minX, y0: minY, x1: maxX, y1: maxY }, fill, aspect, score };
      }
    }
    return best;
  }

  /* ---------------- minimap icons (需求2) ---------------- */

  const MM = { crop: 320, center: 160, radius: 126, maxIconDist: 150 };

  function detectMinimapGate(img) {
    const W = img.naturalWidth;
    const H = img.naturalHeight;
    if (!W || !H || H < 240) return null;
    const cx0 = 0.085 * W;
    const cy0 = 0.12 * H;
    const R = 0.0984 * H;
    const pad = Math.round(0.22 * H);
    const x0 = Math.max(0, Math.round(cx0) - pad);
    const y0 = Math.max(0, Math.round(cy0) - pad);
    const w = Math.min(W - x0, pad * 2);
    const h = Math.min(H - y0, pad * 2);
    if (w < 40 || h < 40) return null;

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, x0, y0, w, h, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    canvas.width = canvas.height = 0;

    const mask = new Uint8Array(w * h);
    for (let p = 0, i = 0; p < w * h; p++, i += 4) {
      const r = data[i] / 255;
      const g = data[i + 1] / 255;
      const b = data[i + 2] / 255;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const d = max - min;
      if (d < 0.001 || max < 0.55) continue;
      let hue = 0;
      if (max === r) hue = ((g - b) / d) % 6;
      else if (max === g) hue = (b - r) / d + 2;
      else hue = (r - g) / d + 4;
      hue *= 60;
      if (hue < 0) hue += 360;
      const sat = d / max;
      if (hue >= 160 && hue <= 215 && sat >= 0.45) mask[p] = 1;
    }

    const comps = labelComponents(mask, w, h, 16);
    const maxDist = 0.03 * H;
    const cands = [];
    const minArea = 0.00004 * H * H;
    const maxArea = 0.0024 * H * H;
    for (const c of comps) {
      const bw = c.x1 - c.x0 + 1;
      const bh = c.y1 - c.y0 + 1;
      if (c.area < minArea || c.area > maxArea) continue;
      if (bw < 0.006 * H || bw > 0.06 * H || bh < 0.006 * H || bh > 0.06 * H) continue;
      const fill = c.area / (bw * bh);
      const aspect = bw / bh;
      if (fill < 0.3 || fill > 0.88 || aspect < 0.45 || aspect > 2.0) continue;
      const gx = x0 + c.cx;
      const gy = y0 + c.cy;
      const dist = Math.hypot(gx - cx0, gy - cy0);
      if (dist > maxDist) continue;
      const ring = ringSignature(data, w, h, c.cx, c.cy, R);
      if (!ring || ring.std > 0.14 || ring.mean > 0.44) continue;
      cands.push({ c, gx, gy, dist, ring, score: c.area * (1 - dist / maxDist) });
    }
    if (!cands.length) return null;
    cands.sort((a, b) => b.score - a.score);
    const best = cands[0];
    return {
      W,
      H,
      cx: best.gx,
      cy: best.gy,
      R,
      arrow: { area: best.c.area, x: best.gx, y: best.gy, ringStd: best.ring.std, ringMean: best.ring.mean },
    };
  }

  function ringSignature(data, w, h, cx, cy, R) {
    let best = null;
    for (let k = 0.92; k <= 1.081; k += 0.02) {
      const r = 0.95 * R * k;
      let sum = 0;
      let sumSq = 0;
      let n = 0;
      for (let deg = 0; deg < 360; deg += 2) {
        const th = (deg * Math.PI) / 180;
        const x = Math.round(cx + r * Math.cos(th));
        const y = Math.round(cy + r * Math.sin(th));
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const i = (y * w + x) * 4;
        const lum = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) / 255;
        sum += lum;
        sumSq += lum * lum;
        n++;
      }
      if (n < 120) continue;
      const mean = sum / n;
      const std = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
      if (!best || std < best.std) best = { std, mean, r, n };
    }
    return best;
  }

  function labelComponents(mask, w, h, minArea) {
    const label = new Int32Array(w * h);
    const stack = new Int32Array(w * h);
    const out = [];
    let next = 0;
    for (let start = 0; start < w * h; start++) {
      if (!mask[start] || label[start]) continue;
      const id = ++next;
      let sp = 0;
      stack[sp++] = start;
      label[start] = id;
      let area = 0;
      let sumX = 0;
      let sumY = 0;
      let minX = w;
      let minY = h;
      let maxX = -1;
      let maxY = -1;
      let pixels = [];
      while (sp > 0) {
        const p = stack[--sp];
        const x = p % w;
        const y = (p - x) / w;
        area++;
        sumX += x;
        sumY += y;
        pixels.push(p);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (x > 0 && mask[p - 1] && !label[p - 1]) {
          label[p - 1] = id;
          stack[sp++] = p - 1;
        }
        if (x < w - 1 && mask[p + 1] && !label[p + 1]) {
          label[p + 1] = id;
          stack[sp++] = p + 1;
        }
        if (y > 0 && mask[p - w] && !label[p - w]) {
          label[p - w] = id;
          stack[sp++] = p - w;
        }
        if (y < h - 1 && mask[p + w] && !label[p + w]) {
          label[p + w] = id;
          stack[sp++] = p + w;
        }
      }
      if (area < minArea) continue;
      out.push({ id, area, cx: sumX / area, cy: sumY / area, x0: minX, y0: minY, x1: maxX, y1: maxY, pixels });
    }
    return out;
  }

  function hsvMaps(data, w, h) {
    const n = w * h;
    const hue = new Float32Array(n);
    const sat = new Float32Array(n);
    const val = new Float32Array(n);
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      const r = data[i] / 255;
      const g = data[i + 1] / 255;
      const b = data[i + 2] / 255;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const d = max - min;
      val[p] = max;
      sat[p] = max ? d / max : 0;
      if (d < 0.001) continue;
      let hh = 0;
      if (max === r) hh = ((g - b) / d) % 6;
      else if (max === g) hh = (b - r) / d + 2;
      else hh = (r - g) / d + 4;
      hh *= 60;
      if (hh < 0) hh += 360;
      hue[p] = hh;
    }
    return { hue, sat, val };
  }

  function cropMinimap(img, gate) {
    const side = 2 * gate.R * 1.27;
    const sx = gate.cx - side / 2;
    const sy = gate.cy - side / 2;
    const clipX0 = Math.max(0, sx);
    const clipY0 = Math.max(0, sy);
    const clipX1 = Math.min(img.naturalWidth, sx + side);
    const clipY1 = Math.min(img.naturalHeight, sy + side);
    const k = MM.crop / side;
    const dx = (clipX0 - sx) * k;
    const dy = (clipY0 - sy) * k;
    const dw = (clipX1 - clipX0) * k;
    const dh = (clipY1 - clipY0) * k;

    const canvas = document.createElement('canvas');
    canvas.width = MM.crop;
    canvas.height = MM.crop;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#0d151a';
    ctx.fillRect(0, 0, MM.crop, MM.crop);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (dw > 0 && dh > 0) ctx.drawImage(img, clipX0, clipY0, clipX1 - clipX0, clipY1 - clipY0, dx, dy, dw, dh);
    const data = ctx.getImageData(0, 0, MM.crop, MM.crop).data;
    const url = canvas.toDataURL('image/jpeg', 0.86);
    canvas.width = canvas.height = 0;
    return { data, url };
  }

  function findNearbyQuest(x, y) {
    const list = (state.questData && state.questData.quests) || [];
    let best = null;
    for (const q of list) {
      const qx = Number(q.x);
      const qy = Number(q.y);
      if (!Number.isFinite(qx) || !Number.isFinite(qy)) continue;
      const dist = Math.hypot(qx - x, qy - y);
      if (!best || dist < best.dist) best = { name: q.n, region: q.r, dist };
    }
    if (!best || best.dist > 300) return null;
    return best;
  }

  function detectQuestMarker(img, gate) {
    const size = 260;
    const half = 130;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(img, gate.cx - half, gate.cy - half, size, size, 0, 0, size, size);
    const data = ctx.getImageData(0, 0, size, size).data;
    canvas.width = canvas.height = 0;
    const { hue, sat, val } = hsvMaps(data, size, size);
    const gold = new Uint8Array(size * size);
    for (let p = 0; p < size * size; p++) {
      if (hue[p] >= 30 && hue[p] <= 60 && sat[p] > 0.55 && val[p] > 0.7) gold[p] = 1;
    }
    const comps = labelComponents(gold, size, size, 90);
    let best = null;
    for (const c of comps) {
      const bw = c.x1 - c.x0 + 1;
      const bh = c.y1 - c.y0 + 1;
      if (c.area < 90 || c.area > 500) continue;
      if (bw < 18 || bw > 46 || bh < 18 || bh > 46) continue;
      const aspect = bw / bh;
      if (aspect < 0.65 || aspect > 1.55) continue;
      if (Math.hypot(c.cx - half, c.cy - half) > 124) continue;
      if (!best || c.area > best.area) best = c;
    }
    if (!best) return null;
    return { x: gate.cx + (best.cx - half), y: gate.cy + (best.cy - half) };
  }

  function analyzeMinimap(img, gate, t0) {
    const crop = cropMinimap(img, gate);
    const icons = detectMinimapIcons(crop.data);
    const decision = decideFromIcons(icons);
    const scaleOrig = (2 * gate.R * 1.27) / MM.crop;
    let coord = solveWorldPosition(icons, gate);
    if (!coord || coord.rms > 10) {
      const t = terrainLocate(icons, scaleOrig, img, gate);
      if (t) coord = t;
    }
    const mk = coord ? detectQuestMarker(img, gate) : null;
    const target = mk ? {
      x: coord.x + 1.2 * (mk.x - gate.cx),
      y: coord.y + 1.2 * (mk.y - gate.cy),
      dist: Math.hypot(mk.x - gate.cx, mk.y - gate.cy) * 1.2,
    } : null;
    const nearQuest = coord ? findNearbyQuest(coord.x, coord.y) : null;
    const evidence = [];
    evidence.push(`小地图：识别到 ${icons.length} 个图标`);
    for (const ic of icons) {
      evidence.push(`${ic.label}（${bearingText(ic.cx, ic.cy)}）${ic.mappingText ? ' → ' + ic.mappingText : ''}`);
    }
    if (decision.type === 'group') {
      evidence.push(`可唯一定位：${decision.vote.icons.map((ic) => ic.label).join('、')} → ${decision.vote.landmark.region}`);
    }
    if (decision.type === 'conflict') {
      evidence.push(`冲突：${decision.regions.join(' / ')}`);
    }

    let notice = '';
    if (decision.type === 'group') {
      const others = icons.filter((ic) => !decision.vote.icons.includes(ic));
      if (icons.length <= 1) {
        notice = `只识别到 1 个图标，按规则只给「这附近」的区域（${decision.vote.landmark.region}），不冒充精确坐标。`;
      } else {
        const otherText = others.length ? `其余「${others.map((ic) => ic.label).join('」「')}」在全图有多处或未收录，只作旁证。` : '';
        notice = `识别到 ${icons.length} 个图标，其中「${decision.vote.icons.map((ic) => ic.label).join('」「')}」能唯一定位。${otherText}`;
      }
    } else if (decision.type === 'conflict') {
      notice = `有 ${decision.regions.length} 个图标分别指向不同区域（${decision.regions.join('、')}），按规则不猜。`;
    } else if (decision.type === 'region') {
      notice = `认出了「${decision.landmark.name}」，位置在蒙德·${decision.landmark.region}；但攻略视频没有覆盖这个区域的风神瞳。`;
    } else if (!icons.length) {
      notice = '小地图的圆形范围内没有认出可定位的图标；按规则不猜。';
    } else {
      notice = `只认出「${icons.map((ic) => ic.label).join('」「')}」这类不能唯一定位的图标，按规则不猜。`;
    }

    let basis = '';
    if (decision.type === 'group') {
      const land = decision.vote.landmark;
      basis = `判断依据：${decision.vote.icons.map((ic) => `「${ic.label}」${ic.basis}`).join('；')} → ${land.nation ? land.nation + '·' : ''}${land.region}。地点对照：${land.basis}`;
    } else if (decision.type === 'conflict') {
      basis = `判断依据：可唯一定位的图标分别指向 ${decision.regions.join(' / ')}，互相矛盾，因此不下结论。`;
    } else if (decision.type === 'region') {
      basis = `判断依据：${decision.landmark.basis}；攻略分P里没有这个区域。`;
    } else if (!icons.length) {
      basis = '判断依据：逐项检查小地图圆形区域内的紫色 Boss 图标、白色传送锚点、白色秘境图标，没有找到可唯一定位的图标。';
    } else {
      basis = `判断依据：${icons.map((ic) => `「${ic.label}」${ic.basis}`).join('；')}；这些图标在全图有多处，无法唯一定位。`;
    }

    return {
      mode: 'minimap',
      gate,
      icons,
      cropUrl: crop.url,
      decision,
      coord,
      target,
      nearQuest,
      evidence,
      notice,
      basis,
      ms: Math.round(performance.now() - t0),
    };
  }

  function detectMinimapIcons(data) {
    const w = MM.crop;
    const h = MM.crop;
    const { hue, sat, val } = hsvMaps(data, w, h);
    const purple = new Uint8Array(w * h);
    const white = new Uint8Array(w * h);
    const cyan = new Uint8Array(w * h);
    const dark = new Uint8Array(w * h);
    for (let p = 0; p < w * h; p++) {
      const hh = hue[p];
      const ss = sat[p];
      const vv = val[p];
      if (hh >= 235 && hh <= 285 && ss >= 0.25 && ss <= 0.8 && vv >= 0.25 && vv <= 0.8) purple[p] = 1;
      if (ss <= 0.22 && vv >= 0.72) white[p] = 1;
      if (hh >= 160 && hh <= 210 && ss >= 0.5 && vv >= 0.6) cyan[p] = 1;
      if (ss <= 0.6 && vv <= 0.32) dark[p] = 1;
    }
    const purples = labelComponents(purple, w, h, 60);
    const whites = labelComponents(white, w, h, 30);
    const cyans = labelComponents(cyan, w, h, 20);
    const darks = labelComponents(dark, w, h, 20);
    const inside = (c) => Math.hypot(c.cx - MM.center, c.cy - MM.center) <= MM.maxIconDist;
    const icons = [];

    for (const p of purples) {
      if (!inside(p)) continue;
      const bw = p.x1 - p.x0 + 1;
      const bh = p.y1 - p.y0 + 1;
      const fill = p.area / (bw * bh);
      if (p.area < 300 || p.area > 1600 || bw < 22 || bw > 45 || bh < 22 || bh > 45) continue;
      if (fill < 0.5 || fill > 0.85) continue;
      if (Math.abs(bw - bh) > 0.35 * Math.max(bw, bh)) continue;
      const mean = meanColor(p, hue, sat, val);
      if (mean.s < 0.28 || mean.s > 0.75 || mean.v < 0.32 || mean.v > 0.72) continue;
      const ring = findWhiteRing(p, whites);
      if (!ring) continue;
      const symbol = extractSymbol(p, hue, sat, val, w, h);
      let bestMatch = null;
      if (symbol) {
        for (const tpl of state.iconTemplates) {
          if (!tpl.type || tpl.type.kind !== 'boss') continue;
          const m = matchTemplate(symbol.grid, tpl.grid);
          const cfg = (state.iconData && state.iconData.matching) || {};
          const minCov = Number(cfg.minTemplateCoverage || 0.85);
          const minIou = Number(cfg.minTemplateIou || 0.35);
          if (m.cov >= minCov && m.iou >= minIou && (!bestMatch || m.cov > bestMatch.m.cov)) {
            bestMatch = { tpl, m };
          }
        }
      }
      const ringW = ring.x1 - ring.x0 + 1;
      const ringH = ring.y1 - ring.y0 + 1;
      const base = `深紫圆盘 h${Math.round(mean.h)}° S${mean.s.toFixed(2)} V${mean.v.toFixed(2)} · 白环 ${ringW}×${ringH}`;
      if (bestMatch) {
        icons.push({
          kind: 'boss',
          iconType: bestMatch.tpl.id,
          label: bestMatch.tpl.type.label,
          cx: p.cx,
          cy: p.cy,
          bw,
          bh,
          hue: mean.h,
          sat: mean.s,
          val: mean.v,
          basis: `${base} · 雷元素符号模板覆盖 ${Math.round(bestMatch.m.cov * 100)}%`,
          match: bestMatch.m,
        });
      } else {
        icons.push({
          kind: 'boss',
          iconType: null,
          label: '未收录的 Boss 图标',
          cx: p.cx,
          cy: p.cy,
          bw,
          bh,
          hue: mean.h,
          sat: mean.s,
          val: mean.v,
          basis: `${base} · 内部符号与已收录模板不符${symbol ? `（覆盖 ${Math.round((symbol.matchCov || 0) * 100)}%）` : ''}`,
        });
      }
    }

    const cyanWaypointHosts = new Set();
    for (const c of cyans) {
      if (!inside(c)) continue;
      const cw = c.x1 - c.x0 + 1;
      const ch = c.y1 - c.y0 + 1;
      if (c.area < 20 || c.area > 260 || cw < 5 || cw > 18 || ch < 5 || ch > 18) continue;
      const host = whites.find((wc) => {
        if (!inside(wc)) return false;
        const bw = wc.x1 - wc.x0 + 1;
        const bh = wc.y1 - wc.y0 + 1;
        const fill = wc.area / (bw * bh);
        const aspect = bw / bh;
        if (!(wc.area >= 90 && wc.area <= 500 && bw >= 12 && bw <= 36 && bh >= 18 && bh <= 46)) return false;
        if (!(fill >= 0.25 && fill <= 0.55 && aspect >= 0.45 && aspect <= 0.95)) return false;
        return c.cx >= wc.x0 - 2 && c.cx <= wc.x1 + 2 && c.cy >= wc.y0 - 2 && c.cy <= wc.y1 + 2;
      });
      if (host) {
        cyanWaypointHosts.add(host);
        icons.push({
          kind: 'waypoint',
          iconType: 'teleport_waypoint',
          label: '传送锚点',
          cx: host.cx,
          cy: host.cy,
          bw: host.x1 - host.x0 + 1,
          bh: host.y1 - host.y0 + 1,
          hue,
          sat: 0,
          val: 0,
          basis: `白底泪滴 ${host.x1 - host.x0 + 1}×${host.y1 - host.y0 + 1} + 青色菱形 ${cw}×${ch}`,
        });
        icons[icons.length - 1].hue = 188;
        icons[icons.length - 1].sat = 0.7;
        icons[icons.length - 1].val = 0.8;
        continue;
      }
      const domainHost = whites.find((wc) => {
        if (!inside(wc)) return false;
        const bw = wc.x1 - wc.x0 + 1;
        const bh = wc.y1 - wc.y0 + 1;
        const fill = wc.area / (bw * bh);
        const aspect = bw / bh;
        if (!(wc.area >= 60 && wc.area <= 420 && bw >= 20 && bw <= 42 && bh >= 20 && bh <= 42)) return false;
        if (!(fill >= 0.1 && fill <= 0.3 && aspect >= 0.7 && aspect <= 1.4)) return false;
        return Math.abs(c.cx - wc.cx) <= 5 && Math.abs(c.cy - wc.cy) <= 5;
      });
      if (domainHost) {
        icons.push({
          kind: 'domain',
          iconType: 'domain_artifact',
          label: '秘境入口',
          cx: domainHost.cx,
          cy: domainHost.cy,
          bw: domainHost.x1 - domainHost.x0 + 1,
          bh: domainHost.y1 - domainHost.y0 + 1,
          hue: 181,
          sat: 0.65,
          val: 0.8,
          basis: `白色菱形框 ${domainHost.x1 - domainHost.x0 + 1}×${domainHost.y1 - domainHost.y0 + 1} + 青色圆点 ${cw}×${ch}`,
        });
      }
    }

    for (const wc of whites) {
      if (!inside(wc)) continue;
      if (cyanWaypointHosts.has(wc)) continue;
      const bw = wc.x1 - wc.x0 + 1;
      const bh = wc.y1 - wc.y0 + 1;
      if (!(wc.area >= 90 && wc.area <= 500 && bw >= 12 && bw <= 36 && bh >= 12 && bh <= 46)) continue;
      const fill = wc.area / (bw * bh);
      const aspect = bw / bh;
      if (!(fill >= 0.25 && fill <= 0.55 && aspect >= 0.45 && aspect <= 1.15)) continue;
      const core = darks.find((dc) => {
        if (!inside(dc)) return false;
        const dw = dc.x1 - dc.x0 + 1;
        const dh = dc.y1 - dc.y0 + 1;
        if (!(dc.area >= 20 && dc.area <= 300 && dw >= 4 && dw <= 20 && dh >= 4 && dh <= 20)) return false;
        return dc.cx >= wc.x0 - 3 && dc.cx <= wc.x1 + 3 && dc.cy >= wc.y0 - 3 && dc.cy <= wc.y1 + 3;
      });
      if (!core) continue;
      const dw = core.x1 - core.x0 + 1;
      const dh = core.y1 - core.y0 + 1;
      const dm = meanColor(core, hue, sat, val);
      icons.push({
        kind: 'waypoint',
        iconType: 'teleport_waypoint',
        label: '传送锚点',
        cx: wc.cx,
        cy: wc.cy,
        bw,
        bh,
        hue: dm.h,
        sat: dm.s,
        val: dm.v,
        basis: `白底泪滴 ${bw}×${bh} + 暗色芯 ${dw}×${dh}（未激活）`,
      });
    }

    for (const d of darks) {
      if (!inside(d)) continue;
      const bw = d.x1 - d.x0 + 1;
      const bh = d.y1 - d.y0 + 1;
      if (!(d.area >= 80 && d.area <= 600 && bw >= 12 && bw <= 34 && bh >= 12 && bh <= 34)) continue;
      const aspect = bw / bh;
      if (aspect < 0.80 || aspect > 1.30) continue;
      const half = Math.max(bw, bh) * 0.85;
      const x0 = Math.max(0, Math.floor(d.cx - half));
      const x1 = Math.min(w - 1, Math.ceil(d.cx + half));
      const y0 = Math.max(0, Math.floor(d.cy - half));
      const y1 = Math.min(h - 1, Math.ceil(d.cy + half));
      let total = 0;
      let gold = 0;
      let looseWhite = 0;
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const p = y * w + x;
          total++;
          const hh = hue[p];
          const ss = sat[p];
          const vv = val[p];
          if (hh >= 30 && hh <= 62 && ss >= 0.55 && vv >= 0.6) gold++;
          if (ss <= 0.35 && vv >= 0.55) looseWhite++;
        }
      }
      if (!total) continue;
      const goldFrac = gold / total;
      const whiteFrac = looseWhite / total;
      if (!(goldFrac < 0.08 && whiteFrac >= 0.06 && whiteFrac <= 0.20)) continue;
      const dmean = meanColor(d, hue, sat, val);
      const cbw = Math.max(2, Math.floor(bw * 0.4)), cbh = Math.max(2, Math.floor(bh * 0.4));
      let cSum = 0, cN = 0;
      for (let yy = Math.floor(d.cy - cbh / 2); yy <= Math.ceil(d.cy + cbh / 2); yy++) {
        for (let xx = Math.floor(d.cx - cbw / 2); xx <= Math.ceil(d.cx + cbw / 2); xx++) {
          const pp = yy * w + xx;
          cSum += val[pp]; cN++;
        }
      }
      if (!(cSum / Math.max(1, cN) - dmean.v >= 0.05)) continue;
      if (icons.some((ic) => ic.kind === 'domain' && Math.hypot(ic.cx - d.cx, ic.cy - d.cy) <= 24)) continue;
      const dm = meanColor(d, hue, sat, val);
      icons.push({
        kind: 'domain',
        iconType: 'domain_artifact',
        label: '秘境(灰芯)',
        cx: d.cx,
        cy: d.cy,
        bw,
        bh,
        hue: dm.h,
        sat: dm.s,
        val: dm.v,
        basis: `深色圆盘 ${bw}×${bh} · 灰白芯 ${Math.round(whiteFrac * 100)}% · 金色 ${Math.round(goldFrac * 100)}%`,
      });
    }

    for (const d of darks) {
      if (!inside(d)) continue;
      const bw = d.x1 - d.x0 + 1;
      const bh = d.y1 - d.y0 + 1;
      if (!(d.area >= 80 && d.area <= 600 && bw >= 12 && bw <= 34 && bh >= 12 && bh <= 34)) continue;
      if (!(bw / bh < 0.80)) continue;
      const half = Math.max(bw, bh) * 0.85;
      const x0 = Math.max(0, Math.floor(d.cx - half));
      const x1 = Math.min(w - 1, Math.ceil(d.cx + half));
      const y0 = Math.max(0, Math.floor(d.cy - half));
      const y1 = Math.min(h - 1, Math.ceil(d.cy + half));
      let total = 0, gold = 0, looseWhite = 0;
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const p = y * w + x;
          total++;
          const hh = hue[p], ss = sat[p], vv = val[p];
          if (hh >= 30 && hh <= 62 && ss >= 0.55 && vv >= 0.6) gold++;
          if (ss <= 0.35 && vv >= 0.55) looseWhite++;
        }
      }
      if (!total) continue;
      const goldFrac = gold / total;
      const whiteFrac = looseWhite / total;
      if (!(goldFrac < 0.08 && whiteFrac >= 0.08 && whiteFrac <= 0.25)) continue;
      const host = whites.find((wc) => inside(wc) && wc.area >= 90 && wc.area <= 500
        && Math.hypot(wc.cx - d.cx, wc.cy - d.cy) <= 15);
      if (!host) continue;
      const hbw = host.x1 - host.x0 + 1, hbh = host.y1 - host.y0 + 1;
      icons.push({
        kind: 'waypoint',
        iconType: 'teleport_waypoint',
        label: '传送锚点',
        cx: host.cx,
        cy: host.cy,
        bw: hbw,
        bh: hbh,
        hue: 188, sat: 0.7, val: 0.8,
        basis: `白底泪滴 ${hbw}×${hbh} + 暗色芯 ${bw}×${bh}（未激活）`,
      });
    }
    const priority = { boss: 0, waypoint: 1, domain: 2 };
    const kept = [];
    for (const ic of icons) {
      const dup = kept.find((k) => Math.hypot(k.cx - ic.cx, k.cy - ic.cy) < 12);
      if (!dup) kept.push(ic);
      else if ((priority[ic.kind] || 9) < (priority[dup.kind] || 9)) kept[kept.indexOf(dup)] = ic;
    }
    kept.sort((a, b) => (priority[a.kind] || 9) - (priority[b.kind] || 9) || a.cy - b.cy);
    return kept;
  }

  function meanColor(comp, hue, sat, val) {
    let hs = 0;
    let ss = 0;
    let vs = 0;
    for (const p of comp.pixels) {
      hs += hue[p];
      ss += sat[p];
      vs += val[p];
    }
    return { h: hs / comp.area, s: ss / comp.area, v: vs / comp.area };
  }

  function findWhiteRing(p, whites) {
    let best = null;
    for (const w of whites) {
      if (w.area < 70 || w.area > 500) continue;
      if (!(w.x0 <= p.x0 + 6 && w.x1 >= p.x1 - 6 && w.y0 <= p.y0 + 6 && w.y1 >= p.y1 - 6)) continue;
      if (!(w.x0 >= p.x0 - 8 && w.x1 <= p.x1 + 8 && w.y0 >= p.y0 - 8 && w.y1 <= p.y1 + 8)) continue;
      if (Math.abs(w.cx - p.cx) > 5 || Math.abs(w.cy - p.cy) > 5) continue;
      const bw = w.x1 - w.x0 + 1;
      const bh = w.y1 - w.y0 + 1;
      if (w.area / (bw * bh) > 0.35) continue;
      if (!best || w.area > best.area) best = w;
    }
    return best;
  }

  function extractSymbol(p, hue, sat, val, w, h) {
    const bw = p.x1 - p.x0 + 1;
    const bh = p.y1 - p.y0 + 1;
    const maxR = 0.34 * Math.max(bw, bh);
    const sx = Math.max(0, Math.floor(p.cx - maxR));
    const ex = Math.min(w - 1, Math.ceil(p.cx + maxR));
    const sy = Math.max(0, Math.floor(p.cy - maxR));
    const ey = Math.min(h - 1, Math.ceil(p.cy + maxR));
    const mask = new Uint8Array(w * h);
    for (let y = sy; y <= ey; y++) {
      for (let x = sx; x <= ex; x++) {
        const dx = x - p.cx;
        const dy = y - p.cy;
        if (dx * dx + dy * dy > maxR * maxR) continue;
        const idx = y * w + x;
        if (val[idx] < 0.7 || sat[idx] > 0.5) continue;
        const hh = hue[idx];
        if (hh < 235 || hh > 290) continue;
        mask[idx] = 1;
      }
    }
    const comps = labelComponents(mask, w, h, 40).filter((c) => {
      const cw = c.x1 - c.x0 + 1;
      const ch = c.y1 - c.y0 + 1;
      return cw >= 8 && cw <= 30 && ch >= 8 && ch <= 30;
    });
    if (!comps.length) return null;
    comps.sort((a, b) => b.area - a.area);
    return { comp: comps[0], grid: normalizeGrid(comps[0], w) };
  }

  function normalizeGrid(comp, w) {
    const bw = comp.x1 - comp.x0;
    const bh = comp.y1 - comp.y0;
    const side = Math.max(bw, bh) + 2;
    const ox = (side - bw) / 2;
    const oy = (side - bh) / 2;
    const grid = new Uint8Array(576);
    for (const p of comp.pixels) {
      const x = p % w;
      const y = (p - x) / w;
      const u = Math.floor(((x - comp.x0 + 0.5 + ox) / side) * 24);
      const v = Math.floor(((y - comp.y0 + 0.5 + oy) / side) * 24);
      if (u >= 0 && u < 24 && v >= 0 && v < 24) grid[v * 24 + u] = 1;
    }
    return grid;
  }

  function dilate24(grid) {
    const out = new Uint8Array(576);
    for (let y = 0; y < 24; y++) {
      for (let x = 0; x < 24; x++) {
        if (!grid[y * 24 + x]) continue;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const ny = y + dy;
            const nx = x + dx;
            if (ny >= 0 && ny < 24 && nx >= 0 && nx < 24) out[ny * 24 + nx] = 1;
          }
        }
      }
    }
    return out;
  }

  function matchTemplate(a, b) {
    let inter = 0;
    let union = 0;
    let as = 0;
    let bs = 0;
    for (let i = 0; i < 576; i++) {
      const av = a[i];
      const bv = b[i];
      if (av) as++;
      if (bv) bs++;
      if (av && bv) inter++;
      if (av || bv) union++;
    }
    const da = dilate24(a);
    const db = dilate24(b);
    let ca = 0;
    let cb = 0;
    for (let i = 0; i < 576; i++) {
      if (a[i] && db[i]) ca++;
      if (b[i] && da[i]) cb++;
    }
    return { iou: union ? inter / union : 0, cov: (ca + cb) / Math.max(1, as + bs) };
  }

  function decideFromIcons(icons) {
    for (const ic of icons) {
      if (!ic.iconType) {
        ic.mappingText = '未收录，仅作旁证';
        continue;
      }
      const land = state.landmarkByIcon.get(ic.iconType);
      if (!land) {
        ic.mappingText = '未收录地点对照';
        continue;
      }
      ic.landmark = land;
      if (land.unique && land.region) {
        ic.mappingText = `${land.nation ? land.nation + '·' : ''}${land.region}${land.guideGroups && land.guideGroups.length ? '' : '（攻略无对应分P）'}`;
      } else if (land.candidates && land.candidates.length) {
        ic.mappingText = `${land.candidates.map((c) => c.region).join(' / ')}（图标相同，不能唯一确定）`;
      } else {
        ic.mappingText = '全图多处，不能唯一定位';
      }
    }

    const votes = new Map();
    for (const ic of icons) {
      const land = ic.landmark;
      if (!land || !land.unique || !land.region) continue;
      if (!votes.has(land.region)) votes.set(land.region, { landmark: land, icons: [] });
      votes.get(land.region).icons.push(ic);
    }
    if (votes.size > 1) {
      return { type: 'conflict', regions: Array.from(votes.keys()), votes: Array.from(votes.values()) };
    }
    if (votes.size === 0) return { type: 'none' };
    const vote = Array.from(votes.values())[0];
    const groups = Array.isArray(vote.landmark.guideGroups) ? vote.landmark.guideGroups : [];
    if (groups.length === 1) {
      const group = state.groupByName.get(groups[0]);
      if (group) return { type: 'group', group, vote, region: vote.landmark.region };
    }
    return { type: 'region', landmark: vote.landmark, vote, region: vote.landmark.region };
  }

  function solveWorldPosition(icons, gate) {
    if (!gate || !icons || icons.length < 2) return null;
    const s = state.pointScale > 0 ? state.pointScale : 1.2;
    if (!(s > 0)) return null;
    const scaleOrig = (2 * gate.R * 1.27) / MM.crop;
    const list = [];
    for (const ic of icons) {
      const pool = state.pointsByKind[ic.kind];
      if (!pool || !pool.length) continue;
      list.push({
        kind: ic.kind,
        label: ic.label,
        x: gate.cx + (ic.cx - MM.center) * scaleOrig,
        y: gate.cy + (ic.cy - MM.center) * scaleOrig,
      });
    }
    if (list.length < 2) return null;

    const results = [];
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const A = list[i];
        const B = list[j];
        if (Math.hypot(A.x - B.x, A.y - B.y) < 4) continue;
        const poolA = state.pointsByKind[A.kind];
        const poolB = state.pointsByKind[B.kind];
        for (const Wa of poolA) {
          for (const Wb of poolB) {
            if (Wa === Wb) continue;
            const px = Wa.x + s * (gate.cx - A.x);
            const py = Wa.y + s * (gate.cy - A.y);
            const fx = px + s * (B.x - gate.cx);
            const fy = py + s * (B.y - gate.cy);
            results.push({ rms: Math.hypot(fx - Wb.x, fy - Wb.y), x: px, y: py, pair: `${A.label} + ${B.label}` });
          }
        }
      }
    }
    if (!results.length) return null;
    results.sort((a, b) => a.rms - b.rms);
    const first = results[0];
    let second = null;
    for (let i = 1; i < results.length; i++) {
      if (Math.hypot(results[i].x - first.x, results[i].y - first.y) / s > 5) {
        second = results[i];
        break;
      }
    }
    const gap = second ? (first.rms > 0 ? second.rms / first.rms : Infinity) : Infinity;
    if (first.rms > 50 || gap < 1.3) return null;
    return { x: first.x, y: first.y, rms: first.rms, gap, pair: first.pair };
  }

  const TERRAIN_S = 1.2;
  const TERRAIN_OX = 1490;
  const TERRAIN_OY = 2182.25;
  const TERRAIN_G5 = (() => {
    const sigma = 1.5;
    const k = [];
    let sum = 0;
    for (let i = -2; i <= 2; i++) {
      const v = Math.exp(-(i * i) / (2 * sigma * sigma));
      k.push(v);
      sum += v;
    }
    return k.map((v) => v / sum);
  })();

  function preloadTerrain() {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        state.terrain.w = canvas.width;
        state.terrain.h = canvas.height;
        state.terrain.data = imageData.data;
        state.terrain.ready = true;
        canvas.width = canvas.height = 0;
      } catch (err) {
        state.terrain.ready = false;
        console.warn('地形底图读取失败，单图标地形匹配跳过', err);
      }
    };
    img.onerror = () => {
      state.terrain.ready = false;
      console.warn('地形底图加载失败，单图标地形匹配跳过');
    };
    img.src = 'assets/mondstadt_terrain.jpg';
  }

  function edge(rgba, w, h) {
    const n = w * h;
    const gray = new Float32Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      gray[i] = (0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2]) / 255;
    }
    const tmp = new Float32Array(n);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const xm = x > 0 ? x - 1 : 0;
        const xp = x < w - 1 ? x + 1 : w - 1;
        tmp[row + x] = (gray[row + xm] + 2 * gray[row + x] + gray[row + xp]) * 0.25;
      }
    }
    const blur = new Float32Array(n);
    for (let y = 0; y < h; y++) {
      const ym = y > 0 ? y - 1 : 0;
      const yp = y < h - 1 ? y + 1 : h - 1;
      const r0 = ym * w;
      const r1 = y * w;
      const r2 = yp * w;
      for (let x = 0; x < w; x++) {
        blur[r1 + x] = (tmp[r0 + x] + 2 * tmp[r1 + x] + tmp[r2 + x]) * 0.25;
      }
    }
    const mag = new Float32Array(n);
    for (let y = 0; y < h; y++) {
      const ym = y > 0 ? y - 1 : 0;
      const yp = y < h - 1 ? y + 1 : h - 1;
      const r0 = ym * w;
      const r1 = y * w;
      const r2 = yp * w;
      for (let x = 0; x < w; x++) {
        const xm = x > 0 ? x - 1 : 0;
        const xp = x < w - 1 ? x + 1 : w - 1;
        const tl = blur[r0 + xm];
        const tc = blur[r0 + x];
        const tr = blur[r0 + xp];
        const ml = blur[r1 + xm];
        const mr = blur[r1 + xp];
        const bl = blur[r2 + xm];
        const bc = blur[r2 + x];
        const br = blur[r2 + xp];
        const gx = tr + 2 * mr + br - (tl + 2 * ml + bl);
        const gy = bl + 2 * bc + br - (tl + 2 * tc + tr);
        mag[r1 + x] = Math.sqrt(gx * gx + gy * gy);
      }
    }
    const tmp2 = new Float32Array(n);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const x0 = x > 1 ? x - 2 : 0;
        const x1 = x > 0 ? x - 1 : 0;
        const x3 = x < w - 1 ? x + 1 : w - 1;
        const x4 = x < w - 2 ? x + 2 : w - 1;
        tmp2[row + x] =
          TERRAIN_G5[0] * mag[row + x0] +
          TERRAIN_G5[1] * mag[row + x1] +
          TERRAIN_G5[2] * mag[row + x] +
          TERRAIN_G5[3] * mag[row + x3] +
          TERRAIN_G5[4] * mag[row + x4];
      }
    }
    const out = new Float32Array(n);
    for (let y = 0; y < h; y++) {
      const y0 = y > 1 ? y - 2 : 0;
      const y1 = y > 0 ? y - 1 : 0;
      const y3 = y < h - 1 ? y + 1 : h - 1;
      const y4 = y < h - 2 ? y + 2 : h - 1;
      const r0 = y0 * w;
      const r1 = y1 * w;
      const r2 = y * w;
      const r3 = y3 * w;
      const r4 = y4 * w;
      for (let x = 0; x < w; x++) {
        out[r2 + x] =
          TERRAIN_G5[0] * tmp2[r0 + x] +
          TERRAIN_G5[1] * tmp2[r1 + x] +
          TERRAIN_G5[2] * tmp2[r2 + x] +
          TERRAIN_G5[3] * tmp2[r3 + x] +
          TERRAIN_G5[4] * tmp2[r4 + x];
      }
    }
    return out;
  }

  function terrainTemplateStats(tpl, step) {
    const size = 190;
    let n = 0;
    let s = 0;
    let s2 = 0;
    for (let y = 0; y < size; y += step) {
      for (let x = 0; x < size; x += step) {
        const v = tpl[y * size + x];
        n++;
        s += v;
        s2 += v * v;
      }
    }
    return { n, s, s2, variance: s2 - (s * s) / n };
  }

  function buildTerrainTemplate(cropData) {
    const size = 190;
    const rgba = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const si = ((65 + y) * MM.crop + 65 + x) * 4;
        const di = (y * size + x) * 4;
        rgba[di] = cropData[si];
        rgba[di + 1] = cropData[si + 1];
        rgba[di + 2] = cropData[si + 2];
        rgba[di + 3] = cropData[si + 3];
      }
    }
    const tpl = edge(rgba, size, size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = x - 95;
        const dy = y - 95;
        if (dx * dx + dy * dy > 91 * 91) tpl[y * size + x] = 0;
      }
    }
    return { tpl, stat4: terrainTemplateStats(tpl, 4), stat1: terrainTemplateStats(tpl, 1) };
  }

  function terrainNcc(patch, tpl, ox, oy, step, stat) {
    if (stat.variance < 1e-6) return -9;
    const size = 190;
    const base = 60;
    let n = 0;
    let sP = 0;
    let sP2 = 0;
    let sPT = 0;
    for (let y = 0; y < size; y += step) {
      const pi = (base + oy + y) * 310 + base + ox;
      const ti = y * size;
      for (let x = 0; x < size; x += step) {
        const pv = patch[pi + x];
        const tv = tpl[ti + x];
        n++;
        sP += pv;
        sP2 += pv * pv;
        sPT += pv * tv;
      }
    }
    if (!n) return -9;
    const varP = sP2 - (sP * sP) / n;
    if (varP <= 1e-12) return -9;
    const cov = sPT - (sP * stat.s) / n;
    return cov / Math.sqrt(varP * stat.variance);
  }

  function terrainScore(tpl, playerX, playerY) {
    const miss = { corr: -9, ox: 0, oy: 0 };
    if (!state.terrain.ready || !state.terrain.data) return miss;
    const W = state.terrain.w;
    const H = state.terrain.h;
    const mx = (playerX + TERRAIN_OX) / TERRAIN_S;
    const my = (playerY + TERRAIN_OY) / TERRAIN_S;
    const size = 310;
    const half = 155;
    const x0 = Math.round(mx) - half;
    const y0 = Math.round(my) - half;
    if (x0 < 0 || y0 < 0 || x0 + size > W || y0 + size > H) return miss;
    const rgba = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++) {
      const si = ((y0 + y) * W + x0) * 4;
      rgba.set(state.terrain.data.subarray(si, si + size * 4), y * size * 4);
    }
    const patch = edge(rgba, size, size);
    let best = { corr: -9, ox: 0, oy: 0 };
    for (let oy = -50; oy <= 50; oy += 4) {
      for (let ox = -50; ox <= 50; ox += 4) {
        const corr = terrainNcc(patch, tpl.tpl, ox, oy, 4, tpl.stat4);
        if (corr > best.corr) best = { corr, ox, oy };
      }
    }
    if (best.corr <= -8.5) return best;
    let refined = best;
    const cy = best.oy;
    const cx = best.ox;
    for (let oy = Math.max(-50, cy - 3); oy <= Math.min(50, cy + 3); oy++) {
      for (let ox = Math.max(-50, cx - 3); ox <= Math.min(50, cx + 3); ox++) {
        const corr = terrainNcc(patch, tpl.tpl, ox, oy, 1, tpl.stat1);
        if (corr > refined.corr) refined = { corr, ox, oy };
      }
    }
    return refined;
  }

  function buildTerrainTemplateImage(img, gate) {
    const size = 190;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(img, gate.cx - 95, gate.cy - 95, size, size, 0, 0, size, size);
    const data = ctx.getImageData(0, 0, size, size).data;
    canvas.width = canvas.height = 0;
    const tpl = edge(data, size, size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = x - 95;
        const dy = y - 95;
        if (dx * dx + dy * dy > 91 * 91) tpl[y * size + x] = 0;
      }
    }
    return { tpl, stat4: terrainTemplateStats(tpl, 4), stat1: terrainTemplateStats(tpl, 1) };
  }
  function terrainLocate(icons, scaleOrig, img, gate) {
    if (!state.terrain.ready || !icons || !icons.length) return null;
    const order = { boss: 0, statue: 1, domain: 2, waypoint: 3 };
    const list = icons
      .filter((ic) => state.pointsByKind[ic.kind] && state.pointsByKind[ic.kind].length)
      .slice()
      .sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9));
    if (!list.length) return null;
    const tpl = buildTerrainTemplateImage(img, gate);
    if (tpl.stat1.variance < 1e-6) return null;
    const passes = [];
    for (const ic of list) {
      const scored = [];
      for (const pt of state.pointsByKind[ic.kind]) {
        const px = pt.x + TERRAIN_S * (MM.center - ic.cx) * scaleOrig;
        const py = pt.y + TERRAIN_S * (MM.center - ic.cy) * scaleOrig;
        const sc = terrainScore(tpl, px, py);
        if (!(sc.corr > -8.5)) continue;
        const px2 = px + sc.ox * TERRAIN_S;
        const py2 = py + sc.oy * TERRAIN_S;
        const sc2 = terrainScore(tpl, px2, py2);
        if (!(sc2.corr > -8.5)) continue;
        scored.push({ px: px2, py: py2, corr: sc2.corr, ox: sc2.ox, oy: sc2.oy });
      }
      if (!scored.length) continue;
      scored.sort((a, b) => b.corr - a.corr);
      const first = scored[0];
      let second = null;
      for (let i = 1; i < scored.length; i++) {
        if (Math.hypot(scored[i].px - first.px, scored[i].py - first.py) / TERRAIN_S > 5) {
          second = scored[i];
          break;
        }
      }
      const c1 = second ? second.corr : -Infinity;
      const gap = c1 <= 0 ? Infinity : first.corr / c1;
      if (Math.abs(first.ox) > 10 || Math.abs(first.oy) > 10) continue;
      if (gap < 1.5) continue;
      passes.push({ x: first.px + first.ox * TERRAIN_S, y: first.py + first.oy * TERRAIN_S, gap, icon: ic.label });
    }
    if (!passes.length) return null;
    passes.sort((a, b) => b.gap - a.gap);
    const best = passes[0];
    return { x: best.x, y: best.y, err: 6.0, gap: best.gap, method: '地形', icon: best.icon };
  }

  function bearingText(cx, cy) {
    const ang = ((Math.atan2(cy - MM.center, cx - MM.center) * 180) / Math.PI + 360) % 360;
    const names = ['右', '右下', '下', '左下', '左', '左上', '上', '右上'];
    const idx = Math.round(ang / 45) % 8;
    return `${names[idx]} ${Math.round(ang)}°`;
  }

  function swatchColor(h, s, v) {
    const hue = Math.round(h || 0);
    const sat = Math.round(Math.min(0.9, Math.max(0.35, s || 0.5)) * 100);
    const light = Math.round(Math.min(0.62, Math.max(0.3, (v || 0.5) * 0.8)) * 100);
    return `hsl(${hue} ${sat}% ${light}%)`;
  }

  function renderMinimapResult(analysis) {
    const panel = buildIconPanel(analysis);
    const coord = analysis.coord;
    let coordLine = '';
    if (coord) {
      const err = coord.rms != null ? coord.rms : coord.err;
      const base = `坐标 (${Math.round(coord.x)}, ${Math.round(coord.y)}) ±${err.toFixed(1)} 米（领先 ${coord.gap === Infinity ? '∞' : coord.gap.toFixed(2)}×）`;
      if (err > 12) {
        coordLine = `<p class="mm-coord"><b>没给坐标</b><span>误差 ±${err.toFixed(1)} 米，太大；只给区域，不给点</span></p>`;
      } else if (err > 10) {
        coordLine = `<p class="mm-coord"><b>精确定位</b><span>${base} —— 好像出错了，仅供参考</span></p>`;
      } else {
        coordLine = `<p class="mm-coord"><b>精确定位</b><span>${base}</span></p>`;
      }
    }
    const terrErr = coord ? (coord.rms != null ? coord.rms : coord.err) : Infinity;
    if (analysis.target && terrErr <= 12) {
      coordLine += `<p class="mm-coord"><b>任务目标</b><span>坐标 (${Math.round(analysis.target.x)}, ${Math.round(analysis.target.y)}) · 距你 ${Math.round(analysis.target.dist)} 米</span></p>`;
    }
    if (analysis.nearQuest && terrErr <= 12) {
      coordLine += `<p class="mm-coord"><b>最近任务</b><span>${escapeHtml(analysis.nearQuest.name)}（${escapeHtml(analysis.nearQuest.region)}） · 距离 ${Math.round(analysis.nearQuest.dist)} 米</span></p>`;
    }
    const d = analysis.decision;
    if (d.type === 'group') {
      renderGroup(d.group.name, {
        evidence: analysis.evidence,
        iconPanel: panel,
        coordLine,
        eyebrow: '小地图图标识别',
        notice: analysis.notice,
      });
      return;
    }
    let title = '小地图里没有可定位的图标';
    let message = '只认圆形小地图内的图标，不认地形；没认出可唯一定位的图标就拒答。也可以换大地图截图读地名，或直接从下面选区域。';
    if (d.type === 'conflict') {
      title = '图标之间互相矛盾';
      message = `可唯一定位的图标分别指向 ${d.regions.join('、')}，按规则不猜。请确认截图没有被拼接或修改，或直接选区域。`;
    } else if (d.type === 'region') {
      title = '认出了地点，但攻略没有这一段';
      message = `认出了「${d.landmark.name}」，位置在蒙德·${d.landmark.region}；攻略视频没有覆盖这个区域的风神瞳。按规则不猜，下面可以自己选区域。`;
    } else if (analysis.icons.length) {
      title = '只认出多处图标，不能唯一定位';
      message = `认出了 ${analysis.icons.map((ic) => `「${ic.label}」`).join('、')}，但这些图标在全图有多处（或未收录），无法确定是哪一个。按规则不猜。`;
    }
    renderCandidates({
      title,
      message,
      notes: analysis.evidence,
      extraHtml: panel,
      coordLine,
      eyebrow: '小地图 · 不能确定',
    });
  }

  function wireQuestEvents() {
    if (!els.questBtn || !els.questInput) return;
    els.questBtn.addEventListener('click', searchQuests);
    els.questInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        searchQuests();
      }
    });
  }

  function searchQuests() {
    if (!els.questInput || !els.questResult) return;
    const raw = els.questInput.value.trim();
    if (!raw) {
      els.questResult.innerHTML = '<p class="mm-empty">输入任务名的一部分，例如「剑冢」。</p>';
      return;
    }
    const data = state.questData;
    if (!data) {
      els.questResult.innerHTML = '<p class="mm-empty">任务数据还没加载好，稍后再试。</p>';
      return;
    }
    const key = norm(raw);
    const quests = data.quests.filter((q) => norm(q.n).includes(key)).slice(0, 6);
    if (!quests.length) {
      els.questResult.innerHTML = `<p class="mm-empty">没找到包含「${escapeHtml(raw)}」的任务。</p>`;
      return;
    }
    const stepsByName = new Map();
    for (const s of data.steps) {
      if (!stepsByName.has(s.n)) stepsByName.set(s.n, []);
      stepsByName.get(s.n).push(s);
    }
    const blocks = quests.map((q) => {
      const videos = stepsByName.get(q.n) || [];
      const videoBlocks = videos
        .map((v) => {
          const pts = (v.p || []).slice().sort((a, b) => a[0] - b[0]);
          const rows = pts
            .map(
              ([t, x, y, text], i) => `<div class="hit">
                <div class="hit-rank">${i + 1}</div>
                <div>
                  <strong>${fmtTime(t)} · (${Math.round(x)}, ${Math.round(y)})</strong>
                  <small>${escapeHtml(text || '')}</small>
                </div>
                <a class="btn small" href="https://www.bilibili.com/video/${encodeURIComponent(v.b)}?t=${Math.max(0, Math.round(t))}" target="_blank" rel="noopener noreferrer">看这一段 ↗</a>
              </div>`
            )
            .join('');
          return `<p class="quest-video">视频 <a href="https://www.bilibili.com/video/${encodeURIComponent(v.b)}" target="_blank" rel="noopener noreferrer">${escapeHtml(v.b)}</a> · ${pts.length} 个时间点</p>
            <div class="hit-list">${rows}</div>`;
        })
        .join('');
      return `<div class="quest-block">
        <div class="quest-summary">
          <strong>${escapeHtml(q.n)}</strong>
          <span>${escapeHtml(q.r || '')} · 坐标 (${Math.round(q.x)}, ${Math.round(q.y)}) · 最近实测 ${Number.isFinite(Number(q.d)) ? Number(q.d).toFixed(1) : '—'} 米 · ${q.np || 0} 个定位点</span>
        </div>
        ${videoBlocks || '<p class="mm-empty">这个任务还没有步骤表。</p>'}
      </div>`;
    });
    els.questResult.innerHTML = blocks.join('');
  }

  function buildIconPanel(analysis) {
    const icons = analysis.icons || [];
    const marks = icons
      .map((ic, i) => {
        const cls =
          ic.landmark && ic.landmark.unique ? 'is-unique' : ic.iconType ? 'is-ambig' : 'is-unknown';
        const left = (ic.cx / MM.crop) * 100;
        const top = (ic.cy / MM.crop) * 100;
        const bw = Math.max(7.5, (ic.bw / MM.crop) * 100);
        const bh = Math.max(7.5, (ic.bh / MM.crop) * 100);
        return `<span class="mm-mark ${cls}" style="left:${left.toFixed(2)}%;top:${top.toFixed(2)}%;width:${bw.toFixed(2)}%;height:${bh.toFixed(2)}%"><b>${i + 1}</b></span>`;
      })
      .join('');
    const chips = icons
      .map((ic, i) => {
        const cls =
          ic.landmark && ic.landmark.unique ? 'is-unique' : ic.iconType ? 'is-ambig' : 'is-unknown';
        return `<div class="mm-chip ${cls}">
          <span class="mm-swatch" style="background:${swatchColor(ic.hue, ic.sat, ic.val)}"></span>
          <div class="mm-chip-body">
            <strong><i>${i + 1}</i>${escapeHtml(ic.label)}</strong>
            <small>${escapeHtml(ic.basis)} · 方位 ${escapeHtml(bearingText(ic.cx, ic.cy))}</small>
            <em>${escapeHtml(ic.mappingText || '仅作旁证，不参与定位')}</em>
          </div>
        </div>`;
      })
      .join('');
    return `<div class="mm-panel">
      <div class="mm-fig">
        <img src="${analysis.cropUrl}" alt="上传截图左上角小地图的放大裁剪" />
        <span class="mm-circle" aria-hidden="true"></span>
        ${marks}
      </div>
      <div class="mm-side">
        <div class="mm-side-head">小地图图标 <b>${icons.length}</b> 个<span>只认图标，不认地形</span></div>
        <div class="mm-chips">${chips || '<p class="mm-empty">圆形范围内没有识别到已收录的图标。</p>'}</div>
        <p class="mm-basis">${escapeHtml(analysis.basis || '')}</p>
        <p class="mm-note">任务、活动、地脉图标会随进度变化，按规则不参与定位；未知图标只作旁证。</p>
      </div>
    </div>`;
  }

  /* ---------------- decide ---------------- */

  function decideFromLines(lines, arrow, meta) {
    const matches = [];
    const others = [];
    for (const line of lines) {
      const n = line.norm;
      if (!n || n.length < 2) continue;
      if (!/[\u4e00-\u9fa5]/.test(n)) continue;
      let otherHit = null;
      for (const name of OTHER_LABELS) {
        const sc = sim(n, name);
        if (sc >= 0.66) {
          otherHit = { name, score: sc, line };
          break;
        }
      }
      for (const group of state.data.groups) {
        if (!group.matchable) continue;
        let bestScore = 0;
        let alias = '';
        for (const a of group.ocrAliases) {
          const sc = sim(n, a);
          if (sc > bestScore) {
            bestScore = sc;
            alias = a;
          }
        }
        if (bestScore >= 0.6) {
          matches.push({
            group,
            score: bestScore,
            alias,
            text: line.text,
            conf: line.conf,
            bbox: line.bbox,
            cx: line.cx,
            cy: line.cy,
            dist: arrow ? Math.hypot(line.cx - arrow.x, line.cy - arrow.y) : null,
          });
        }
      }
      if (otherHit) {
        const covered = matches.some((m) => m.group.name === otherHit.name);
        if (!covered) {
          others.push({
            name: otherHit.name,
            text: otherHit.line.text,
            cx: otherHit.line.cx,
            cy: otherHit.line.cy,
            dist: arrow ? Math.hypot(otherHit.line.cx - arrow.x, otherHit.line.cy - arrow.y) : null,
          });
        }
      }
    }

    if (others.length > 1) {
      const byName = new Map();
      for (const o of others) {
        const prev = byName.get(o.name);
        if (!prev || (o.dist != null && (prev.dist == null || o.dist < prev.dist))) byName.set(o.name, o);
      }
      others.length = 0;
      others.push(...byName.values());
    }

    const grouped = new Map();
    for (const m of matches) {
      const prev = grouped.get(m.group.name);
      if (!prev) {
        grouped.set(m.group.name, { ...m, all: [m] });
        continue;
      }
      prev.all.push(m);
      if (arrow) {
        if (m.dist < prev.dist) Object.assign(prev, m);
      } else if (m.score > prev.score || (m.score === prev.score && m.conf > prev.conf)) {
        Object.assign(prev, m);
      }
    }
    let list = Array.from(grouped.values()).sort((a, b) => b.score - a.score);

    const evidence = [];
    if (arrow) evidence.push(`找到玩家箭头 (${Math.round(arrow.x)}, ${Math.round(arrow.y)})`);
    if (list.length) evidence.push(`读到地名：${list.map((m) => `「${m.text}」`).join('、')}`);
    if (meta && meta.ms) evidence.push(`用时 ${(meta.ms / 1000).toFixed(1)} 秒 · ${meta.model === 'fast' ? '轻量模型' : '精细模型'}`);

    if (!list.length) {
      const readOthers = others.length ? `识别到 ${others.map((o) => `「${o.name}」`).join('、')}，但这些地点没有对应的风神瞳攻略段。` : '';
      return {
        type: 'candidates',
        title: '没有读出可匹配的区域',
        message:
          (arrow ? '找到了玩家箭头，但箭头附近没有读到攻略覆盖的地名。如果你上传的是裁切过的小地图，请改为上传完整截图。' : '既没有读到攻略覆盖的地名，也没有找到玩家箭头。') +
          (readOthers ? readOthers : '') +
          ' 按规则不猜：请换一张更清晰的截图，或直接选区域。',
        hint: '',
        evidence,
      };
    }

    // 如果更靠近未覆盖地名，直接拒答，避免把“蒙德城”误判为风起地
    if (arrow && others.length) {
      const coveredNearest = list.reduce((best, m) => (m.dist != null && (!best || m.dist < best.dist) ? m : best), null);
      const otherNearest = others.reduce((best, o) => (o.dist != null && (!best || o.dist < best.dist) ? o : best), null);
      if (coveredNearest && otherNearest && otherNearest.dist + 25 < coveredNearest.dist) {
        evidence.push(`更靠近「${otherNearest.name}」`);
        return {
          type: 'candidates',
          title: '你更像在未覆盖的地点',
          message: `箭头离「${otherNearest.name}」比离「${coveredNearest.group.name}」更近；这个地点不在 66 个风神瞳的攻略分段里。不替你猜，请自己确认。`,
          hint: '',
          evidence,
        };
      }
    }

    if (list.length === 1) {
      const m = list[0];
      if (m.score >= 0.68 && m.conf >= 22) {
        evidence.push(arrow && m.dist != null ? `箭头距「${m.text}」约 ${Math.round(m.dist)}px` : '只读到一个覆盖地名');
        return { type: 'group', group: m.group, evidence };
      }
      return {
        type: 'candidates',
        title: '读到了地名，但还不够确定',
        message: `识别到可能是「${m.text}」，可信度不够高。按规则不猜，请直接从候选里选。`,
        hint: m.group.name,
        evidence,
      };
    }

    if (arrow) {
      const byDist = list.filter((m) => m.dist != null).sort((a, b) => a.dist - b.dist);
      if (byDist.length >= 2) {
        const a = byDist[0];
        const b = byDist[1];
        const margin = b.dist - a.dist;
        if (a.score >= 0.62 && (margin > Math.max(40, meta.w * 0.1) || b.score < 0.58)) {
          evidence.push(`箭头离「${a.text}」最近（约 ${Math.round(a.dist)}px）`);
          return { type: 'group', group: a.group, evidence };
        }
        return {
          type: 'candidates',
          title: '附近不止一个地名',
          message: `同时读到 ${list.map((m) => `「${m.text}」`).join('、')}，箭头离「${a.text}」最近，但差距不够大。按规则不猜。`,
          hint: a.group.name,
          evidence,
        };
      }
      if (byDist.length === 1 && byDist[0].score >= 0.68) {
        evidence.push(`箭头离「${byDist[0].text}」最近`);
        return { type: 'group', group: byDist[0].group, evidence };
      }
    }

    return {
      type: 'candidates',
      title: '同时读到多个地名',
      message: `读到 ${list.map((m) => `「${m.text}」`).join('、')}，但没有找到玩家箭头，无法判断哪个离你最近。按规则不猜。`,
      hint: list[0].group.name,
      evidence,
    };
  }
})();

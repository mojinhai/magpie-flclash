(async () => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  let S = {};
  let pending = 0;
  let curGroup = '';
  let nodeSort = 'default';
  let nodeSortDir = 'asc';
  let lastGroupSig = '';
  let lastProfilesSig = '';
  try {
    const savedSort = localStorage.getItem('fc_node_sort');
    if (savedSort === 'default' || savedSort === 'delay' || savedSort === 'name') nodeSort = savedSort;
    nodeSortDir = localStorage.getItem('fc_node_sort_dir') === 'desc' ? 'desc' : 'asc';
  } catch (e) {}

  const THEME_MODES = ['auto', 'light', 'dark'];
  function applyTheme(mode) {
    const m = THEME_MODES.includes(mode) ? mode : 'auto';
    if (m === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', m);
    try { localStorage.setItem('fc_theme', m); } catch (e) {}
    const sel = $('themeSelect');
    if (sel) sel.value = m;
  }

  function activeTab() {
    const b = document.querySelector('.fc-tab.active');
    return b ? b.dataset.tab : 'overview';
  }
  function partsForTab(tab) {
    if (tab === 'nodes') return 'nodes';
    if (tab === 'profiles') return 'profiles';
    if (tab === 'providers') return 'providers';
    if (tab === 'logs') return 'logs';
    return 'overview';
  }
  async function loadParts(parts) {
    const res = await fetch('api/state?part=' + encodeURIComponent(parts || 'overview'), { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  }
  function mergeState(patch) {
    if (!patch) return;
    for (const k of Object.keys(patch)) {
      if (k === 'status' && patch.status) S.status = { ...(S.status || {}), ...patch.status };
      else S[k] = patch[k];
    }
  }
  let inflightLoad = null;
  let refreshTimer = null;
  function refreshCurrent() {
    if (inflightLoad) return inflightLoad;
    inflightLoad = loadParts(partsForTab(activeTab()))
      .then((p) => { mergeState(p); render(); return S })
      .catch(() => S)
      .finally(() => { inflightLoad = null; });
    return inflightLoad;
  }
  function scheduleRefresh(delayMs = 120) {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { refreshTimer = null; if (!document.hidden) refreshCurrent(); }, delayMs);
  }

  // 不再用全局 busy 锁死：多个命令可以并发（切换节点不用等测速/其它命令返回）；
  // 只有「正在测速」这种长命令单独由按钮自己的 disabled 管。
  let stickyBanner = '';
  function extractServiceToken(html) {
    const m = String(html || '').match(/window\.__FC_TOKEN__\s*=\s*"([0-9a-f]+)"/);
    return m ? m[1] : '';
  }
  function postCmdRaw(cmd, args, token) {
    return fetch('api/cmd', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-FC-Token': token || '' },
      body: JSON.stringify({ action: cmd, args: args || {} }),
    });
  }
  async function refreshToken(oldToken) {
    try {
      const htmlRes = await fetch('?fc_token_refresh=' + Date.now(), { cache: 'no-store' });
      const fresh = extractServiceToken(await htmlRes.text());
      if (fresh && fresh !== oldToken) { window.__FC_TOKEN__ = fresh; return fresh; }
    } catch (e) {}
    return oldToken || '';
  }
  async function sendCmdWithTokenRefresh(cmd, args) {
    const oldToken = window.__FC_TOKEN__ || '';
    let res = await postCmdRaw(cmd, args, oldToken);
    if (res.status === 403) {
      // 插件刚更新/宿主重启后换了新的 serviceToken，自动拉新令牌重试一次。
      const fresh = await refreshToken(oldToken);
      if (fresh && fresh !== oldToken) res = await postCmdRaw(cmd, args, fresh);
    }
    return res;
  }
  async function send(cmd, args) {
    pending += 1;
    stickyBanner = '';
    banner('');
    try {
      // 直接调本地 HTTP API（沙箱内 Origin: null，带令牌头 + CORS 预检），不经 options.set 重启宿主。
      const res = await sendCmdWithTokenRefresh(cmd, args);
      const out = await res.json().catch(() => null);
      if (out && out.ok === false && out.error && out.error.message) { stickyBanner = '✗ ' + out.error.message; banner(stickyBanner); }
      return out;
    } catch (e) {
      stickyBanner = '✗ 命令发送失败：' + (e.message || String(e));
      banner(stickyBanner);
      return null;
    } finally {
      scheduleRefresh(120);
      pending -= 1;
      render();
    }
  }

  // 点节点立刻把选中态切过去（乐观更新），不等后端/下一次轮询回来；
  // 后端失败时 banner 会报错，下一次 state.js 刷新会把选中态纠正回来。
  function optimisticSelect(groupName, nodeName) {
    const groups = (S.proxies && S.proxies.groups) || [];
    const g = groups.find((x) => x.name === groupName);
    if (!g) return;
    (g.nodes || []).forEach((n) => { n.selected = n.name === nodeName; });
    if (S.status) S.status.currentNode = { name: nodeName, source: 'selected', group: groupName };
  }

  function banner(msg) {
    const el = $('banner');
    if (!msg) { if (stickyBanner) return; el.hidden = true; el.textContent = ''; return; }
    el.hidden = false;
    el.textContent = msg;
  }

  function fmtRate(n) {
    n = Number(n) || 0;
    if (!n) return '0 B/s';
    const u = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
    let i = 0; while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return n.toFixed(i ? 1 : 0) + ' ' + u[i];
  }
  function fmtBytes(n) {
    n = Number(n) || 0;
    if (!n) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0; while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return n.toFixed(i ? 1 : 0) + ' ' + u[i];
  }
  function delayClass(d) {
    if (!Number.isFinite(d) || d < 0) return '';
    return d < 200 ? 'good' : d < 600 ? 'warn' : 'bad';
  }

  function render() {
    const st = S.status || {};
    const running = !!st.running;
    const badge = $('badge');
    badge.textContent = running ? (st.ready === false ? '启动中' : '运行中') : (st.starting ? '启动中' : '已停止');
    badge.className = 'fc-chip ' + (running ? 'on' : 'off');
    const rawBanner = S.error || (st.lastError && running === false ? String(st.lastError) : '') || stickyBanner || '';
    banner(typeof rawBanner === 'string' && rawBanner !== 'true' && rawBanner !== 'false' ? rawBanner : '');

    const tab = activeTab();
    if (tab === 'overview') {
      $('coreState').textContent = running ? (st.coreVersion || '运行中') : '已停止';
      $('coreVersion').textContent = st.coreVersion || (st.platform ? '平台 ' + st.platform : '');
      $('modeValue').textContent = st.mode || '—';
      $('profileValue').textContent = st.activeProfileName || '未选择';
      $('portValue').textContent = running ? `代理端口 ${st.mixedPort || ''} · 控制 ${st.controllerPort || ''}` : '';
      $('trafficValue').textContent = `↑ ${fmtRate(st.up)}  ↓ ${fmtRate(st.down)}`;
      $('totalValue').textContent = `累计 ↑ ${fmtBytes(st.upTotal)}  ↓ ${fmtBytes(st.downTotal)}`;
      $('proxyLine').textContent = 'Magpie 代理：' + (st.magpieProxy || '未设置') + (st.takeOverMagpie && running ? '（由本插件接管）' : '');
      $('takeOver').checked = !!st.takeOverMagpie;
      $('autoStart').checked = !!st.autoStart;
      const toggle = $('coreToggle');
      if (toggle) {
        toggle.dataset.cmd = running ? 'core.stop' : 'core.start';
        toggle.textContent = st.starting || (running && st.ready === false) ? '启动中…' : (running ? '停止' : '启动');
        toggle.disabled = pending > 0 || st.starting || (running && st.ready === false) || (!running && !st.activeProfileId);
      }
      document.querySelectorAll('#modeSeg button').forEach((b) => b.classList.toggle('active', b.dataset.mode === st.mode));
      renderRouteNotice();
      renderCurrentNodes();
    } else if (tab === 'profiles') renderProfiles();
    else if (tab === 'nodes') renderNodes();
    else if (tab === 'providers') renderProviders();
    else if (tab === 'logs') {
      const txt = (st.logs || []).join('\n') || '暂无日志';
      const lg = $('logs');
      if (lg.textContent !== txt) lg.textContent = txt;
    }
  }

  // 概览分流提示：告知用户有 N 个供应商正走独立分流端口（不受主模式 direct 影响）。
  function renderRouteNotice() {
    const summary = (S.status && S.status.routeSummary) || [];
    const box = $('routeNotice');
    if (!box) return;
    box.hidden = summary.length === 0;
    if (!summary.length) return;
    const txt = `注意：有 ${summary.length} 个供应商正走独立分流节点（不受「直连」等主模式影响）：` +
      summary.map((r) => `${r.id}→${r.node}`).join('、');
    const t = $('routeNoticeText');
    if (t) t.textContent = txt;
    else box.textContent = txt;
  }

  function renderCurrentNodes() {
    const st = S.status || {};
    const node = st.currentNode;
    const name = $('currentNodeName');
    const src = $('currentNodeSrc');
    if (!node || !node.name || !st.running) {
      name.textContent = st.mode === 'direct' ? '直连（未走代理）' : '—';
      src.textContent = '';
      return;
    }
    if (st.mode === 'direct') {
      // 直连模式下分组里记住的节点不生效；别让「已选择」误导成正在走节点。
      name.textContent = '直连（未走代理）';
      src.textContent = '节点选择已保留，切回规则/全局后生效';
      return;
    }
    name.textContent = node.name;
    src.textContent = node.source === 'active' ? '正在使用' : (node.source === 'selected' ? '已选择' : '');
  }

  function renderProfiles() {
    const list = (S.profiles && S.profiles.profiles) || [];
    const activeId = (S.profiles && S.profiles.activeId) || S.status?.activeProfileId;
    const box = $('pfList');
    const sig = activeId + '|' + list.map((p) => [p.id, p.name, p.proxyCount || 0, p.groupCount || 0, p.type || ''].join('~')).join('|');
    if (sig === lastProfilesSig) return;
    lastProfilesSig = sig;
    box.innerHTML = '';
    if (!list.length) { box.textContent = '还没有配置。添加一个订阅链接或粘贴 YAML 即可开始。'; return; }
    list.forEach((p) => {
      const item = document.createElement('div');
      item.className = 'fc-item' + (p.id === activeId ? ' active' : '');
      const main = document.createElement('div');
      main.className = 'fc-item-main';
      main.innerHTML = `<div class="fc-item-name">${esc(p.name)} ${p.id === activeId ? '· 当前' : ''}</div>` +
        `<div class="fc-item-meta">${p.proxyCount || 0} 节点 · ${p.groupCount || 0} 分组 · ${p.type === 'url' ? '订阅' : 'YAML'}</div>`;
      const actions = document.createElement('div');
      actions.className = 'fc-item-actions';
      actions.appendChild(mkBtn(p.id === activeId ? '使用中' : '启用', () => send('profiles.activate', { id: p.id })));
      actions.appendChild(mkBtn('更新', () => send('profiles.update', { id: p.id })));
      actions.appendChild(mkBtn('删除', () => { if (confirm('删除配置 ' + p.name + '？')) send('profiles.delete', { id: p.id }); }));
      item.appendChild(main); item.appendChild(actions);
      box.appendChild(item);
    });
  }

  function setText(el, txt) { if (el && el.textContent !== txt) el.textContent = txt; }

  function createNodeCard() {
    const row = document.createElement('div');
    row.className = 'fc-node';
    const head = document.createElement('div'); head.className = 'fc-node-head';
    const name = document.createElement('span'); name.className = 'fc-node-name'; head.appendChild(name);
    row.appendChild(head);
    const meta = document.createElement('div'); meta.className = 'fc-node-meta';
    const type = document.createElement('span'); type.className = 'fc-node-type';
    const delay = document.createElement('span'); delay.className = 'fc-delay';
    meta.appendChild(type); meta.appendChild(delay); row.appendChild(meta);
    const foot = document.createElement('div'); foot.className = 'fc-node-foot';
    const check = document.createElement('span'); check.className = 'fc-node-check'; check.setAttribute('role', 'radio');
    const bolt = document.createElement('span'); bolt.className = 'fc-node-bolt'; bolt.textContent = '⚡'; bolt.title = '单独测速';
    foot.appendChild(check); foot.appendChild(bolt); row.appendChild(foot);
    row._els = { name, type, delay, check };
    bolt.addEventListener('click', (e) => {
      e.stopPropagation();
      const info = row._info;
      if (info && !info.testing) send('proxies.test', { name: info.name });
    });
    row.addEventListener('click', () => {
      const info = row._info;
      if (!info) return;
      if (info.isAuto) { banner('这是自动测速分组，由内核自动选最快节点，无法手动指定。请切换到「手动」分组。'); return; }
      if (info.selected && !info.testing) return;
      optimisticSelect(info.groupName, info.name);
      render();
      send('proxies.select', { group: info.groupName, name: info.name });
    });
    return row;
  }

  function patchNodeCard(row, n, ctx) {
    const { byName, isAuto, testing, progNode, groupName } = ctx;
    row._info = { name: n.name, selected: !!n.selected, isAuto, testing, groupName };
    const els = row._els;
    row.className = 'fc-node' + (n.selected ? ' selected' : '') + (testing && progNode === n.name ? ' testing' : '');
    setText(els.name, n.name);
    const sub = n.group ? byName.get(n.name) : null;
    const typeTxt = sub && n.type && n.type !== 'Unknown' ? n.type + (sub.now ? '(' + sub.now + ')' : '') : (n.type && n.type !== 'Unknown' ? n.type : '');
    setText(els.type, typeTxt);
    const hasD = n.delay != null && n.delay !== '' && Number.isFinite(Number(n.delay)) && Number(n.delay) >= 0;
    const val = Number(n.delay);
    if (testing && progNode === n.name) { els.delay.className = 'fc-delay testing'; setText(els.delay, '测速中…'); }
    else if (testing && !hasD) { els.delay.className = 'fc-delay'; setText(els.delay, '待测…'); }
    else {
      els.delay.className = 'fc-delay ' + (hasD ? delayClass(val) : '');
      setText(els.delay, hasD ? val + ' ms' : '未测');
    }
    els.check.className = 'fc-node-check' + (n.selected ? ' checked' : '') + (isAuto ? ' disabled' : '');
    els.check.setAttribute('aria-checked', n.selected ? 'true' : 'false');
  }

  function renderNodes() {
    const px = S.proxies || {};
    const groups = px.groups || [];
    const box = $('nodeList');
    const hint = $('groupHint');
    if (!groups.length) {
      const msg = px.running ? '正在读取节点…' : '核心未启动，先添加配置并启动。';
      if (box.textContent !== msg || box.children.length) box.textContent = msg;
      if (hint) hint.textContent = '';
      return;
    }
    const byName = window.FCKeyed.groupMap(groups);
    if (!curGroup || !byName.has(curGroup)) {
      const manual = groups.find((g) => !autoGroup(g) && g.name !== 'GLOBAL');
      curGroup = (manual || groups[0]).name;
    }
    const sel = $('groupSelect');
    const groupSig = groups.map((g) => g.name + ':' + (g.nodes || []).length + ':' + (autoGroup(g) ? 'a' : 'm')).join('|');
    if (groupSig !== lastGroupSig) {
      lastGroupSig = groupSig;
      sel.textContent = '';
      groups.forEach((g) => {
        const o = document.createElement('option');
        o.value = g.name;
        o.textContent = g.name + ' (' + (g.nodes || []).length + ') · ' + (autoGroup(g) ? '自动' : '手动');
        sel.appendChild(o);
      });
    }
    sel.value = curGroup;
    const group = byName.get(curGroup);
    const isAuto = autoGroup(group);
    if (hint) {
      hint.className = 'fc-group-hint ' + (isAuto ? 'auto' : 'manual');
      setText(hint, isAuto
        ? `「${group.name}」是自动测速分组，会自动选用最快的节点，不能手动指定。想手动控制请切换到标注「手动」的分组。`
        : `「${group.name}」是手动选择分组，点击节点即可切换。`);
    }
    const ordered = (group.nodes || []).slice();
    const delayOf = (n) => (n.delay != null && n.delay !== '' && Number.isFinite(Number(n.delay)) && Number(n.delay) >= 0 ? Number(n.delay) : Infinity);
    const nameCmp = (a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN', { numeric: true, sensitivity: 'base' });
    if (nodeSort === 'delay') {
      ordered.sort((a, b) => {
        const da = delayOf(a), db = delayOf(b);
        if (da === Infinity && db === Infinity) return nameCmp(a, b);
        if (da === Infinity) return 1;
        if (db === Infinity) return -1;
        return nodeSortDir === 'asc' ? da - db : db - da;
      });
    } else if (nodeSort === 'name') {
      ordered.sort((a, b) => nodeSortDir === 'asc' ? nameCmp(a, b) : nameCmp(b, a));
    }
    document.querySelectorAll('#sortSeg button').forEach((b) => {
      const k = b.dataset.sort;
      const on = k === nodeSort;
      b.classList.toggle('active', on);
      const base = k === 'delay' ? '延迟' : k === 'name' ? '名称' : '默认';
      b.textContent = base + (on && k !== 'default' ? (nodeSortDir === 'asc' ? ' ↑' : ' ↓') : '');
    });
    window.FCKeyed.reconcile(box, ordered, {
      key: (n) => n.name,
      create: () => createNodeCard(),
      patch: (row, n) => patchNodeCard(row, n, { byName, isAuto, testing: false, progNode: '', groupName: curGroup }),
    });
  }

  function nodeCandidates() {
    const groups = (S.proxies && S.proxies.groups) || [];
    const manual = groups.find((g) => !autoGroup(g) && g.name !== 'GLOBAL' && (g.nodes || []).some((n) => !n.group));
    const g = manual || groups.find((x) => x.name !== 'GLOBAL' && (x.nodes || []).some((n) => !n.group)) || groups[0];
    if (!g) return [];
    return (g.nodes || []).filter((n) => !n.group && !/剩余流量|套餐到期|流量：|到期：/.test(n.name)).map((n) => n.name);
  }

  function createProviderRow() {
    const row = document.createElement('div');
    row.className = 'fc-item fc-prov-row';
    const main = document.createElement('div'); main.className = 'fc-item-main';
    const title = document.createElement('div'); title.className = 'fc-item-name';
    const meta = document.createElement('div'); meta.className = 'fc-item-meta';
    main.appendChild(title); main.appendChild(meta);
    const sel = document.createElement('select'); sel.className = 'fc-prov-select'; sel.title = '该供应商的出口节点';
    row.appendChild(main); row.appendChild(sel);
    row._els = { title, meta, sel };
    sel.addEventListener('change', async () => {
      if (row._pid) await send('providerRoutes.set', { provider: row._pid, node: sel.value });
    });
    return row;
  }

  function renderProviders() {
    const box = $('providerList');
    if (!box) return;
    const list = (S.providerRoutes && S.providerRoutes.providers) || [];
    if (!list.length) { if (box.textContent !== '没有读到 Magpie 的供应商（providers.json）。') box.textContent = '没有读到 Magpie 的供应商（providers.json）。'; return; }
    const cands = nodeCandidates();
    const candSig = cands.join('\u0001');
    window.FCKeyed.reconcile(box, list, {
      key: (p) => p.id,
      create: () => createProviderRow(),
      patch: (row, p) => {
        row._pid = p.id;
        const { title, meta, sel } = row._els;
        const r = p.route;
        setText(title, p.name + (p.off ? '（已停用）' : '') + (p.id !== p.name ? ' · ' + p.id : ''));
        setText(meta, r ? `节点：${r.node} · 独立端口 127.0.0.1:${r.port}` : ('跟随全局' + (p.proxy ? '（当前 proxy：' + p.proxy + '）' : '')));
        const wantVal = r ? r.node : '';
        if (sel._candSig !== candSig) {
          sel._candSig = candSig;
          sel.textContent = '';
          const opt0 = document.createElement('option'); opt0.value = ''; opt0.textContent = '跟随全局'; sel.appendChild(opt0);
          cands.forEach((n) => { const o = document.createElement('option'); o.value = n; o.textContent = n; sel.appendChild(o); });
        }
        if (r && r.node && !cands.includes(r.node) && !Array.from(sel.children).some((o) => o.value === r.node)) {
          const o = document.createElement('option'); o.value = r.node; o.textContent = r.node + '（当前）'; sel.appendChild(o);
        }
        if (sel.value !== wantVal) sel.value = wantVal;
      },
    });
  }

  function mkBtn(text, fn) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = text;
    b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
    return b;
  }
  function autoGroup(g) { return !!g && ['URLTest', 'Fallback', 'Relay'].includes(g.type); }
  function esc(s) { const d = document.createElement('div'); d.textContent = String(s ?? ''); return d.innerHTML; }

  function applyDelays(delays) {
    if (!delays || !S.proxies || !Array.isArray(S.proxies.groups)) return;
    for (const g of S.proxies.groups) {
      for (const n of (g.nodes || [])) {
        if (Object.prototype.hasOwnProperty.call(delays, n.name)) n.delay = delays[n.name];
      }
    }
  }

  function handleSseEvent(type, data) {
    if (!data) return;
    if (type === 'traffic') {
      if (!S.status) S.status = {};
      Object.assign(S.status, data);
      if (activeTab() === 'overview' && !document.hidden) {
        const st = S.status;
        if ($('trafficValue')) $('trafficValue').textContent = `↑ ${fmtRate(st.up)}  ↓ ${fmtRate(st.down)}`;
        if ($('totalValue')) $('totalValue').textContent = `累计 ↑ ${fmtBytes(st.upTotal)}  ↓ ${fmtBytes(st.downTotal)}`;
      }
      return;
    }
    if (type === 'test') {
      applyDelays(data.delays);
      if (activeTab() === 'nodes' && (data.type === 'group-done' || data.type === 'done' || data.type === 'node')) renderNodes();
      return;
    }
    if (type === 'changed') scheduleRefresh(150);
  }

  let sseAlive = false;
  async function startEvents() {
    for (;;) {
      try {
        const res = await fetch('api/events', { headers: { 'X-FC-Token': window.__FC_TOKEN__ || '' } });
        if (res.status === 403) {
          await refreshToken(window.__FC_TOKEN__ || '');
          await new Promise((r) => setTimeout(r, 800));
          continue;
        }
        if (!res.ok || !res.body) throw new Error('SSE HTTP ' + res.status);
        sseAlive = true;
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n\n')) >= 0) {
            const frame = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            let ev = 'message', dataStr = '';
            for (const line of frame.split('\n')) {
              if (line.startsWith('event:')) ev = line.slice(6).trim();
              else if (line.startsWith('data:')) dataStr += (dataStr ? '\n' : '') + line.slice(5).trim();
            }
            if (dataStr) { try { handleSseEvent(ev, JSON.parse(dataStr)); } catch (e) {} }
          }
        }
      } catch (e) {}
      sseAlive = false;
      await new Promise((r) => setTimeout(r, 3000));
    }
  }

  document.querySelectorAll('[data-cmd]').forEach((b) => b.addEventListener('click', () => send(b.dataset.cmd)));
  document.querySelectorAll('.fc-tab').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.fc-tab').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('.fc-tabpane').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + b.dataset.tab));
    try { history.replaceState(null, '', '#' + b.dataset.tab); } catch (e) {}
    render();
    refreshCurrent();
  }));
  // 地址栏 #nodes / #logs / #profiles / #overview 直接打开对应页签
  const initialTab = String(location.hash || '').replace(/^#/, '');
  if (['overview', 'profiles', 'nodes', 'providers', 'logs'].includes(initialTab)) {
    const tabBtn = document.querySelector('.fc-tab[data-tab="' + initialTab + '"]');
    if (tabBtn) tabBtn.click();
  }
  document.querySelectorAll('#modeSeg button').forEach((b) => b.addEventListener('click', () => send('settings.update', { mode: b.dataset.mode })));
  const clearBtn = $('clearRoutesBtn');
  if (clearBtn) clearBtn.addEventListener('click', () => send('providerRoutes.clear', {}));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshCurrent(); });
  $('takeOver').addEventListener('change', (e) => send('settings.update', { takeOverMagpie: e.target.checked }));
  $('autoStart').addEventListener('change', (e) => send('settings.update', { autoStart: e.target.checked }));
  $('pfAdd').addEventListener('click', () => {
    const url = $('pfUrl').value.trim(), content = $('pfContent').value.trim(), name = $('pfName').value.trim();
    if (!url && !content) { banner('请填写订阅链接或粘贴 YAML'); return; }
    send('profiles.add', { url, content, name }).then(() => { $('pfUrl').value = ''; $('pfContent').value = ''; $('pfName').value = ''; });
  });
  $('groupSelect').addEventListener('change', (e) => { curGroup = e.target.value; renderNodes(); });
  document.querySelectorAll('#sortSeg button').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.sort;
    if (k === 'default') { nodeSort = 'default'; nodeSortDir = 'asc'; }
    else if (nodeSort === k) { nodeSortDir = nodeSortDir === 'asc' ? 'desc' : 'asc'; }
    else { nodeSort = k; nodeSortDir = 'asc'; }
    try { localStorage.setItem('fc_node_sort', nodeSort); localStorage.setItem('fc_node_sort_dir', nodeSortDir); } catch (e) {}
    renderNodes();
  }));
  $('themeSelect').addEventListener('change', (e) => applyTheme(e.target.value));
  try { applyTheme(localStorage.getItem('fc_theme') || 'auto'); } catch (e) { applyTheme('auto'); }
  $('testGroup').addEventListener('click', async () => {
    const btn = $('testGroup');
    if (btn.disabled || btn.classList.contains('testing')) return;
    const label = $('testGroupLabel');
    btn.classList.add('testing');
    btn.disabled = true;
    label.textContent = '测速中…';
    try {
      const out = await send('proxies.testAll', { group: curGroup || undefined });
      // 兜底：SSE 已推过延迟；若 SSE 未连上，RPC 返回里也带整组延迟，直接套用。
      if (out && out.ok && out.value && out.value.delays) applyDelays(out.value.delays);
      renderNodes();
    } finally {
      btn.classList.remove('testing');
      btn.disabled = false;
      label.textContent = '测速当前分组';
    }
  });

  try { S = await loadParts(partsForTab(initialTab || 'overview')); render(); } catch (e) { banner(e.message || String(e)); }
  startEvents();
  setInterval(() => { if (!sseAlive && !document.hidden) refreshCurrent(); }, 4000);
})();

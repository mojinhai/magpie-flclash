// Keyed DOM list reconciliation & O(1) lookup helpers (window.FCKeyed).
// Reuses existing element nodes by data-key and moves/patches them in place
// instead of clearing innerHTML and recreating DOM nodes.
(function () {
  'use strict';

  function reconcile(container, items, opts) {
    const existing = new Map();
    for (const el of Array.from(container.childNodes)) {
      if (el.nodeType === 1 && el.dataset && el.dataset.key != null) existing.set(el.dataset.key, el);
      else container.removeChild(el);
    }
    const used = new Set();
    const stats = { reused: 0, created: 0, removed: 0 };
    items.forEach((item, i) => {
      const k = String(opts.key(item));
      let el = existing.get(k);
      if (el && !used.has(el)) stats.reused++;
      else { el = opts.create(item); el.dataset.key = k; stats.created++; }
      used.add(el);
      opts.patch(el, item);
      if (container.children[i] !== el) container.insertBefore(el, container.children[i] || null);
    });
    for (const el of existing.values()) {
      if (!used.has(el)) { container.removeChild(el); stats.removed++; }
    }
    return stats;
  }

  function groupMap(groups) {
    const m = new Map();
    for (const g of groups || []) if (!m.has(g.name)) m.set(g.name, g);
    return m;
  }

  window.FCKeyed = { reconcile, groupMap };
})();

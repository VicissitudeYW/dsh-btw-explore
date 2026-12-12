const EXPLORE_NODE_STEP = 64;
const EXPLORE_LAYER_STEP = 76;
const EXPLORE_MAP_PADDING = 24;
const EXPLORE_DOT_RADIUS = 9;
const EXPLORE_HOME_RADIUS = 11;
const EXPLORE_MAP_X_MARGIN = 22 + 10; // Hit radius plus the horizontal fade.
const EXPLORE_MAP_Y_MARGIN = 22 + 20;

function exploreNodeLayout(cards) {
  const byId = new Map(cards.map((card) => [card.id, card]));
  const home = { card: null, depth: 0, parent: null };
  const nodes = [home, ...[...byId.values()].map((card) => ({ card, parent: null, depth: 0 }))];
  const nodeById = new Map(nodes.slice(1).map((node) => [node.card.id, node]));
  const resolved = new Set();
  const visiting = new Set();
  function resolve(node) {
    if (resolved.has(node)) return node;
    if (visiting.has(node)) return home;
    visiting.add(node);
    const source = nodeById.get(node.card.parentId);
    node.parent = source ? resolve(source) : home;
    node.depth = node.parent.depth + (node.card.relation === 'branch' && node.parent.card ? 0 : 1);
    visiting.delete(node);
    resolved.add(node);
    return node;
  }
  for (const node of nodes.slice(1)) resolve(node);

  const rows = new Map();
  const branches = new Map();
  for (const node of nodes) {
    if (!rows.has(node.depth)) rows.set(node.depth, []);
    if (node.parent?.depth === node.depth) {
      if (!branches.has(node.parent)) branches.set(node.parent, []);
      branches.get(node.parent).push(node);
    }
  }
  function append(node) {
    for (const branch of branches.get(node) ?? []) append(branch);
    rows.get(node.depth).push(node);
  }
  const depth = Math.max(...rows.keys());
  for (let level = 0; level <= depth; level += 1) {
    const parentOrder = new Map((rows.get(level - 1) ?? []).map((node, index) => [node, index]));
    const starts = nodes.filter((node) => node.depth === level && node.parent?.depth !== level);
    starts.sort((a, b) => (parentOrder.get(a.parent) ?? 0) - (parentOrder.get(b.parent) ?? 0));
    for (const node of starts) append(node);
  }
  const width = EXPLORE_MAP_PADDING * 2 + (Math.max(...[...rows.values()].map((row) => row.length)) - 1) * EXPLORE_NODE_STEP;
  const height = EXPLORE_MAP_PADDING * 2 + depth * EXPLORE_LAYER_STEP;
  for (const [level, row] of rows) {
    row.forEach((node, index) => {
      node.x = (width - (row.length - 1) * EXPLORE_NODE_STEP) / 2 + index * EXPLORE_NODE_STEP;
      node.y = EXPLORE_MAP_PADDING + level * EXPLORE_LAYER_STEP;
    });
  }
  const fitWidth = width + 2 * (EXPLORE_MAP_X_MARGIN - EXPLORE_MAP_PADDING);
  return { nodes, byId, width, height, fitWidth };
}

function exploreLayerRoute(node, lane = (node.parent.y + node.y) / 2) {
  const source = node.parent;
  const radius = source.card ? EXPLORE_DOT_RADIUS : EXPLORE_HOME_RADIUS;
  return `M ${source.x} ${source.y + radius} V ${lane} H ${node.x} V ${node.y - EXPLORE_DOT_RADIUS}`;
}

function exploreEdge(node) {
  const source = node.parent;
  const radius = source.card ? EXPLORE_DOT_RADIUS : EXPLORE_HOME_RADIUS;
  if (node.depth !== source.depth) return exploreLayerRoute(node);
  const direction = Math.sign(node.x - source.x);
  const fromX = source.x + direction * radius;
  const toX = node.x - direction * EXPLORE_DOT_RADIUS;
  const distance = Math.abs(node.x - source.x);
  if (distance > EXPLORE_NODE_STEP) {
    const fromY = source.y - radius;
    const toY = node.y - EXPLORE_DOT_RADIUS;
    const lane = source.y - 28;
    const shoulder = direction * 24;
    return `M ${source.x} ${fromY} C ${source.x} ${lane} ${source.x + shoulder / 2} ${lane} ${source.x + shoulder} ${lane}`
      + ` C ${source.x + shoulder} ${lane} ${node.x - shoulder} ${lane} ${node.x - shoulder} ${lane}`
      + ` C ${node.x - shoulder / 2} ${lane} ${node.x} ${lane} ${node.x} ${toY}`;
  }
  return `M ${fromX} ${source.y} C ${fromX + direction * 6} ${source.y} ${toX - direction * 6} ${node.y} ${toX} ${node.y}`;
}

function ExploreChatNavigation({ sessionId, ownerRef, request, portal }) {
  const [region, setRegion] = React.useState(null);
  const [cards, setCards] = React.useState(EXPLORE_EMPTY_CARDS);
  const graph = React.useMemo(() => exploreNodeLayout(cards), [cards]);

  React.useLayoutEffect(() => {
    // DSH's header slot has a layout-neutral wrapper inside the conversation shell.
    const header = ownerRef.current?.closest('header');
    const shell = (header?.closest('[data-slot="conversation.header"]') ?? header)?.parentElement;
    if (!shell || !sessionId) return;
    let chat;
    function sync() {
      if (chat && shell.contains(chat) && chat.closest('[data-conversation-content]')?.dataset.conversationSession === sessionId) return;
      const body = Array.from(shell.querySelectorAll('[data-conversation-content][data-conversation-session]'))
        .find((candidate) => candidate.dataset.conversationSession === sessionId && !candidate.closest('[data-btw-native-card]'));
      chat = body?.querySelector('[data-chat-flow]');
      setRegion(chat ? body : null);
    }
    const observer = new MutationObserver(sync);
    observer.observe(shell, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-conversation-session'] });
    sync();
    return () => observer.disconnect();
  }, [sessionId, ownerRef]);

  React.useEffect(() => {
    if (!region) return;
    let controller;
    async function refresh() {
      controller?.abort();
      const signal = (controller = new AbortController()).signal;
      try {
        const result = await request(sessionId, { signal });
        if (!signal.aborted) setCards(result.cards);
      } catch {
        // Keep the last tree through temporary connection losses.
      }
    }
    let listeners = exploreChangeListeners.get(sessionId);
    if (!listeners) exploreChangeListeners.set(sessionId, listeners = new Set());
    listeners.add(refresh);
    const onVisible = () => { if (!document.hidden) refresh(); };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisible);
    refresh();
    return () => {
      controller?.abort();
      listeners.delete(refresh);
      if (!listeners.size) exploreChangeListeners.delete(sessionId);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [sessionId, region, request]);

  if (!region) return null;
  return portal(h(ExploreNavigation, { graph, activeId: null, chatRegion: region, returnLabel: '主聊天',
    onNavigate(trail, opener) {
      const target = trail.at(-1);
      if (target) openSavedExplorerPage(sessionId, target.id, opener, 'chat');
    } }), region);
}

function canDismissExplorerSurface(event) {
  // Host menus and attachment previews own Escape while they are open.
  return event.key === 'Escape' && !event.isComposing && !event.defaultPrevented
    && !event.target?.closest?.('[role="menu"], [role="listbox"]')
    && !document.querySelector(':popover-open, dialog[open]');
}

function ExploreNavigation({ graph, activeId, onNavigate, returnLabel, chatRegion }) {
  const { nodes, byId, width, height, fitWidth } = graph;
  const hasCards = nodes.length > 1;
  const map = React.useRef(null);
  const viewport = React.useRef(null);
  const stage = React.useRef(null);
  const buttons = React.useRef(new Map());
  const layout = React.useRef(null);
  const drag = React.useRef(null);
  const suppressClick = React.useRef(false);
  const updateViewport = React.useRef(null);
  // Undefined shows the current title; null dismisses it until the next interaction.
  const [hintKey, setHintKey] = React.useState(undefined);
  const [focused, setFocused] = React.useState(null);
  const [tabKey, setTabKey] = React.useState(null);
  const [dragging, setDragging] = React.useState(false);
  const [view, setView] = React.useState({ left: 0, top: 0, width: 0, height: 0, padX: 0, padY: 0 });
  const hintId = React.useId();
  const keyFor = (node) => node.card?.id ?? 'home';
  const currentNode = activeId === null ? nodes[0] : nodes.find((node) => node.card && node.card.id === activeId);
  const rovingKey = nodes.some((node) => keyFor(node) === tabKey) ? tabKey : keyFor(currentNode ?? nodes[0]);

  React.useEffect(() => {
    const element = map.current;
    if (!element) return;
    const reach = 24;
    // Observe proximity without enlarging the map's hit area over the backdrop.
    function update(event) {
      if (event.pointerType !== 'mouse' || (chatRegion && chatRegion.closest('[inert]'))) { clear(); return; }
      const { clientX: x, clientY: y } = event;
      if (chatRegion) {
        const bounds = chatRegion.getBoundingClientRect();
        const inChat = x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom;
        const nearEdge = inChat && x >= bounds.right - 48;
        const overMap = element.contains(event.target instanceof window.Node ? event.target : null);
        const rect = element.hasAttribute('data-btw-near') && element.getBoundingClientRect();
        const nearMap = rect && x >= rect.left - 12 && x <= rect.right + 12 && y >= rect.top - 12 && y <= rect.bottom + 12;
        element.toggleAttribute('data-btw-near', inChat && (nearEdge || overMap || Boolean(nearMap)));
        return;
      }
      const { left, top, right, bottom } = element.getBoundingClientRect();
      element.toggleAttribute('data-btw-near', x >= left - reach && x <= right + reach
        && y >= top - reach && y <= bottom + reach);
    }
    const clear = () => element.removeAttribute('data-btw-near');
    function dismissHint(event) {
      if (event.key !== 'Escape') return;
      const hint = element.querySelector('[role="tooltip"]');
      if (hint && !hint.hasAttribute('data-btw-passive')
          && window.getComputedStyle(hint).visibility === 'visible' && canDismissExplorerSurface(event)) {
        event.preventDefault();
        setHintKey(null);
      }
    }
    document.addEventListener('keydown', dismissHint);
    window.addEventListener('pointermove', update, { passive: true });
    document.documentElement.addEventListener('pointerleave', clear);
    window.addEventListener('blur', clear);
    return () => {
      document.removeEventListener('keydown', dismissHint);
      window.removeEventListener('pointermove', update);
      document.documentElement.removeEventListener('pointerleave', clear);
      window.removeEventListener('blur', clear);
      clear();
    };
  }, [hasCards, chatRegion]);

  function readScroll() {
    const area = viewport.current;
    if (!area) return;
    const metrics = layout.current?.metrics ?? view;
    const next = { ...metrics, left: area.scrollLeft, top: area.scrollTop };
    if (layout.current) layout.current.metrics = next;
    setView((previous) => Object.keys(next).every((key) => next[key] === previous[key]) ? previous : next);
  }

  function scrollTo(left, top, metrics = layout.current?.metrics) {
    const area = viewport.current;
    if (!area || !metrics) return;
    area.scrollLeft = Math.max(0, Math.min(left, layout.current.width + metrics.padX * 2 - metrics.width));
    area.scrollTop = Math.max(0, Math.min(top, layout.current.height + metrics.padY * 2 - metrics.height));
    readScroll();
  }

  function bringIntoView(node, center = false) {
    const area = viewport.current;
    const metrics = layout.current?.metrics;
    if (!area || !metrics) return;
    const x = node.x + metrics.padX;
    const y = node.y + metrics.padY;
    const moveX = !metrics.fitsX && (center || x - EXPLORE_MAP_X_MARGIN < area.scrollLeft
      || x + EXPLORE_MAP_X_MARGIN > area.scrollLeft + metrics.width);
    const moveY = !metrics.fitsY && (center || y - EXPLORE_MAP_Y_MARGIN < area.scrollTop
      || y + EXPLORE_MAP_Y_MARGIN > area.scrollTop + metrics.height);
    if (moveX || moveY) scrollTo(moveX ? x - metrics.width / 2 : area.scrollLeft,
      moveY ? y - metrics.height / 2 : area.scrollTop);
  }

  function finishDrag(event) {
    const state = drag.current;
    if (!state || (event?.pointerId !== undefined && event.pointerId !== state.id)) return;
    drag.current = null;
    setDragging(false);
    setHintKey(undefined);
    if (state.moved) suppressClick.current = true;
    if (state.capture.hasPointerCapture?.(state.id)) state.capture.releasePointerCapture(state.id);
  }

  updateViewport.current = (forceCenter = false) => {
    const area = viewport.current;
    const surface = stage.current;
    if (!area || !surface) { layout.current = null; return; }
    const previous = layout.current;
    const fitsX = area.clientWidth >= fitWidth;
    const fitsY = area.clientHeight >= height + 2 * (EXPLORE_MAP_Y_MARGIN - EXPLORE_MAP_PADDING);
    const metrics = { width: area.clientWidth, height: area.clientHeight, fitsX, fitsY,
      padX: fitsX ? (area.clientWidth - width) / 2 : Math.max(0, area.clientWidth / 2 - EXPLORE_MAP_PADDING),
      padY: fitsY ? (area.clientHeight - height) / 2 : Math.max(0, area.clientHeight / 2 - EXPLORE_MAP_PADDING),
      left: area.scrollLeft, top: area.scrollTop };
    const leftBoundary = Math.max(0, chatRegion?.getBoundingClientRect().left ?? 0);
    map.current.style.setProperty('--btw-map-hint-max-width',
      `${Math.max(0, map.current.getBoundingClientRect().left - leftBoundary - 16)}px`);
    surface.style.paddingLeft = surface.style.paddingRight = `${metrics.padX}px`;
    surface.style.paddingTop = surface.style.paddingBottom = `${metrics.padY}px`;
    const resized = previous && (metrics.width !== previous.metrics.width || metrics.height !== previous.metrics.height);
    const dataChanged = previous && previous.nodes !== nodes;
    const switched = previous && previous.activeId !== activeId;
    const appeared = currentNode && !previous?.currentNode;
    layout.current = { nodes, currentNode, activeId, metrics, width, height };
    if (!previous || switched || (resized && !dataChanged) || forceCenter || appeared) {
      finishDrag();
      const target = currentNode ?? (!previous ? nodes[0] : null);
      if (target) bringIntoView(target, true);
      if (switched && !area.contains(document.activeElement)) setTabKey(keyFor(currentNode ?? nodes[0]));
    } else if (dataChanged) {
      const focusKey = area.contains(document.activeElement) ? document.activeElement.dataset.btwNodeKey : null;
      const surviving = new Map(nodes.map((node) => [keyFor(node), node]));
      const visible = previous.nodes.filter((node) => {
        const x = node.x + previous.metrics.padX - previous.metrics.left;
        const y = node.y + previous.metrics.padY - previous.metrics.top;
        return surviving.has(keyFor(node)) && x + 18 > 0 && x - 18 < previous.metrics.width
          && y + 18 > 0 && y - 18 < previous.metrics.height;
      });
      const distanceFromCenter = (node) => Math.hypot(
        node.x + previous.metrics.padX - previous.metrics.left - previous.metrics.width / 2,
        node.y + previous.metrics.padY - previous.metrics.top - previous.metrics.height / 2);
      const fullyVisible = (node) => {
        const x = node.x + previous.metrics.padX - previous.metrics.left;
        const y = node.y + previous.metrics.padY - previous.metrics.top;
        return x >= 18 && x <= previous.metrics.width - 18 && y >= 18 && y <= previous.metrics.height - 18;
      };
      const oldAnchor = visible.find((node) => keyFor(node) === focusKey)
        ?? visible.find((node) => node === previous.currentNode)
        ?? visible.sort((a, b) => Number(fullyVisible(b)) - Number(fullyVisible(a)) || distanceFromCenter(a) - distanceFromCenter(b))[0]
        ?? previous.nodes.filter((node) => surviving.has(keyFor(node))).sort((a, b) => distanceFromCenter(a) - distanceFromCenter(b))[0];
      const newAnchor = oldAnchor && surviving.get(keyFor(oldAnchor));
      const paddingX = metrics.padX - previous.metrics.padX;
      const paddingY = metrics.padY - previous.metrics.padY;
      if (newAnchor && (newAnchor.x !== oldAnchor.x || newAnchor.y !== oldAnchor.y || paddingX || paddingY)) {
        finishDrag();
        scrollTo(previous.metrics.left + newAnchor.x - oldAnchor.x + paddingX,
          previous.metrics.top + newAnchor.y - oldAnchor.y + paddingY, metrics);
      }
    }
    if (fitsX && area.scrollLeft !== 0) area.scrollLeft = 0;
    if (fitsY && area.scrollTop !== 0) area.scrollTop = 0;
    readScroll();
    if (focused && !nodes.some((node) => keyFor(node) === focused) && document.activeElement === document.body) {
      let target = previous?.nodes.find((node) => keyFor(node) === focused)?.parent;
      while (target && !nodes.some((node) => keyFor(node) === keyFor(target))) target = target.parent;
      buttons.current.get(keyFor(target ?? currentNode ?? nodes[0]))?.focus({ preventScroll: true });
    }
  };

  React.useLayoutEffect(() => { updateViewport.current(); }, [nodes, activeId]);
  React.useLayoutEffect(() => {
    const area = viewport.current;
    if (!area) return;
    const resize = () => updateViewport.current(true);
    const observer = typeof window.ResizeObserver === 'function' ? new window.ResizeObserver(() => updateViewport.current()) : null;
    observer?.observe(area);
    if (chatRegion) observer?.observe(chatRegion);
    const wheel = (event) => {
      const metrics = layout.current?.metrics;
      if (event.ctrlKey || !metrics || (metrics.fitsX && metrics.fitsY)) return;
      let { deltaX: x, deltaY: y } = event;
      if (event.shiftKey || metrics.fitsY) {
        if (Math.abs(y) > Math.abs(x)) x = y;
        y = 0;
      }
      if ((!x || metrics.fitsX) && (!y || metrics.fitsY)) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : 1;
      const page = event.deltaMode === 2;
      scrollTo(area.scrollLeft + x * (page ? metrics.width : unit), area.scrollTop + y * (page ? metrics.height : unit));
    };
    // React wheel listeners are passive; handle native scrolling once so Shift
    // and vertical wheels share the same two-axis viewport without a double move.
    area.addEventListener('wheel', wheel, { passive: false });
    window.addEventListener('resize', resize);
    window.addEventListener('blur', finishDrag);
    return () => {
      observer?.disconnect();
      area.removeEventListener('wheel', wheel);
      window.removeEventListener('resize', resize);
      window.removeEventListener('blur', finishDrag);
      finishDrag();
    };
  }, [hasCards]);
  if (!hasCards) return null;
  const activePath = new Set();
  for (let node = currentNode; node && !activePath.has(node); node = node.parent) activePath.add(node);
  const connected = nodes.filter((node) => node.parent);
  const branchEdges = connected.filter((node) => node.depth === node.parent.depth);
  const childGroups = new Map();
  for (const node of connected) {
    if (node.depth === node.parent.depth) continue;
    if (!childGroups.has(node.parent)) childGroups.set(node.parent, []);
    childGroups.get(node.parent).push(node);
  }
  const hintNode = hintKey === undefined ? currentNode : nodes.find((node) => keyFor(node) === hintKey);
  const hintX = hintNode ? hintNode.x + view.padX - view.left : 0;
  const hintY = hintNode ? hintNode.y + view.padY - view.top : 0;
  const hintVisible = !dragging && hintNode && hintX >= 0 && hintX <= view.width && hintY >= 0 && hintY <= view.height;
  const previewPath = new Set();
  for (let node = hintVisible ? hintNode : null; node && !activePath.has(node); node = node.parent) previewPath.add(node);
  const hintSource = hintNode?.parent?.card
    ? (hintNode.card.relation === 'branch' ? '分支来自 ' : '来自 ') + exploreTitle(hintNode.parent.card) : '';
  const pannable = view.width > 0 && (!view.fitsX || !view.fitsY);

  function moveFocus(event, node) {
    let target;
    if (event.key === 'Home') target = nodes[0];
    else if (event.key === 'End') target = [...nodes].sort((a, b) => b.depth - a.depth || b.x - a.x)[0];
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const row = nodes.filter((item) => item.depth === node.depth).sort((a, b) => a.x - b.x);
      target = row[row.indexOf(node) + (event.key === 'ArrowLeft' ? -1 : 1)] ?? node;
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      if (event.key === 'ArrowUp') {
        for (let parent = node.parent; parent; parent = parent.parent) {
          if (parent.depth < node.depth) { target = parent; break; }
        }
      }
      const candidates = event.key === 'ArrowDown'
        ? nodes.filter((item) => item.parent === node && item.depth > node.depth) : [];
      const nearby = candidates.length ? candidates : nodes.filter((item) => event.key === 'ArrowDown' ? item.depth > node.depth : item.depth < node.depth);
      target ??= nearby.sort((a, b) => Math.abs(a.depth - node.depth) - Math.abs(b.depth - node.depth)
        || Math.abs(a.x - node.x) - Math.abs(b.x - node.x) || a.x - b.x)[0] ?? node;
    } else return;
    event.preventDefault();
    setHintKey(keyFor(target));
    setTabKey(keyFor(target));
    buttons.current.get(keyFor(target))?.focus({ preventScroll: true });
    bringIntoView(target);
  }

  return h('nav', { ref: map, className: chatRegion ? 'dsh-btw-chat-map' : 'dsh-btw-map', 'aria-label': '探索卡片关系导航',
    onPointerLeave: () => setHintKey((key) => key && !drag.current && buttons.current.get(focused)?.matches(':focus-visible') ? focused : undefined),
    style: { '--btw-map-content-height': `${height + 48}px`, '--btw-map-content-width': `${fitWidth}px`,
      '--btw-map-dot-size': `${2 * EXPLORE_DOT_RADIUS}px`, '--btw-map-home-size': `${2 * EXPLORE_HOME_RADIUS}px` } },
    h('div', { className: 'dsh-btw-map-viewport', ref: viewport, 'data-btw-dragging': dragging || undefined,
      'data-btw-pannable': pannable || undefined, onScroll: readScroll,
      onPointerDown: (event) => {
        if (drag.current || event.isPrimary === false || event.button !== 0) return;
        suppressClick.current = false;
        if (!pannable) return;
        const capture = event.target.closest('.dsh-btw-map-node') ?? event.currentTarget;
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY,
          left: event.currentTarget.scrollLeft, top: event.currentTarget.scrollTop, moved: false, capture };
        capture.setPointerCapture?.(event.pointerId);
      },
      onPointerMove: (event) => {
        const state = drag.current;
        if (!state || state.id !== event.pointerId || !pannable) return;
        const dx = event.clientX - state.x;
        const dy = event.clientY - state.y;
        if (!state.moved) {
          if (Math.hypot(dx, dy) < 5) return;
          state.moved = true;
          setDragging(true);
          setHintKey(null);
        }
        event.preventDefault();
        scrollTo(state.left - dx, state.top - dy);
      },
      onPointerUp: finishDrag, onPointerCancel: finishDrag, onLostPointerCapture: finishDrag,
      onClickCapture: (event) => {
        if (!suppressClick.current || event.detail === 0) return;
        suppressClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      } },
      h('div', { className: 'dsh-btw-map-stage', ref: stage, style: { width } },
        h('div', { className: 'dsh-btw-map-graph', style: { width, height } },
          h('svg', { className: 'dsh-btw-map-lines', width, height, viewBox: `0 0 ${width} ${height}`, 'aria-hidden': true },
            [...childGroups].flatMap(([parent, children]) => {
              const lane = (parent.y + children[0].y) / 2;
              const radius = parent.card ? EXPLORE_DOT_RADIUS : EXPLORE_HOME_RADIUS;
              const minX = Math.min(...children.map((node) => node.x));
              const maxX = Math.max(...children.map((node) => node.x));
              return [
                h('path', { key: `${keyFor(parent)}-trunk`, d: `M ${parent.x} ${parent.y + radius} V ${lane}`,
                  'data-btw-relation': 'main' }),
                children.length > 1 && h('path', { key: `${keyFor(parent)}-rail`, d: `M ${minX} ${lane} H ${maxX}`,
                  'data-btw-relation': 'main' }),
                ...children.map((node) => h('path', { key: `${keyFor(node)}-drop`, d: `M ${node.x} ${lane} V ${node.y - EXPLORE_DOT_RADIUS}`,
                  'data-btw-node-key': keyFor(node), 'data-btw-relation': node.card.relation })),
              ].filter(Boolean);
            }),
            branchEdges.map((node) => h('path', { key: node.card.id, d: exploreEdge(node),
              'data-btw-node-key': keyFor(node), 'data-btw-relation': node.card.relation })),
            connected.filter((node) => activePath.has(node) || previewPath.has(node)).map((node) => h('path', {
              key: `${keyFor(node)}-route`, d: node.depth !== node.parent.depth
                ? exploreLayerRoute(node, (node.parent.y + node.y) / 2) : exploreEdge(node), 'data-btw-node-key': keyFor(node),
              'data-btw-relation': node.card.relation,
              'data-btw-on-path': activePath.has(node) || undefined,
              'data-btw-preview-path': previewPath.has(node) || undefined,
            })),
          ),
          currentNode && h('span', { className: 'dsh-btw-map-current', 'aria-hidden': true,
            style: { transform: `translate(${currentNode.x}px, ${currentNode.y}px)` } }),
          nodes.map((node) => {
            const name = node.card ? exploreTitle(node.card) : returnLabel;
            const key = keyFor(node);
            return h('button', { key, type: 'button', className: 'dsh-btw-map-node', tabIndex: key === rovingKey ? 0 : -1,
              ref: (button) => { if (button) buttons.current.set(key, button); else buttons.current.delete(key); },
              style: { '--btw-x': node.x + 'px', '--btw-y': node.y + 'px' }, 'aria-label': `卡片节点 · ${name}`,
              'aria-describedby': hintVisible && hintNode === node && hintSource ? hintId : undefined,
              'aria-current': node === currentNode ? 'page' : undefined,
              'data-btw-node-key': key, 'data-btw-depth': node.depth,
              'data-btw-relation': node.card?.relation ?? 'home', 'data-btw-on-path': activePath.has(node) || undefined,
              'data-btw-preview-path': previewPath.has(node) || undefined,
              onPointerEnter: (event) => { if (event.pointerType !== 'touch' && !drag.current?.moved) setHintKey(key); },
              onFocus: () => { setHintKey(key); setFocused(key); setTabKey(key); if (!drag.current) bringIntoView(node); },
              onBlur: () => { setFocused(null); setHintKey((current) => current === key ? undefined : current); },
              onKeyDown: (event) => moveFocus(event, node),
              // A touch tap synthesizes mousedown after pointerup. Focusing here can
              // scroll the button away before mouseup. The click below restores focus.
              onMouseDown: (event) => { if (pannable && event.button === 0) event.preventDefault(); },
              onClick: (event) => {
                event.currentTarget.focus({ preventScroll: true });
                onNavigate(exploreTrail(node.card, byId), event.currentTarget);
              },
            }, h('span', { className: 'dsh-btw-map-halo', 'aria-hidden': true }),
            h('span', { className: 'dsh-btw-map-dot', 'aria-hidden': true },
              !node.card && h('svg', { viewBox: '0 0 16 16', width: 12, height: 12, fill: 'none', focusable: false },
                h('path', { d: 'M3 3.5h10v7H7l-3.5 2v-2H3z', stroke: 'currentColor', strokeWidth: 1.4, strokeLinejoin: 'round' }))));
          }),
        ),
      ),
    ),
    hintVisible && h('div', { role: 'tooltip', className: 'dsh-btw-map-hint', 'data-btw-passive': hintKey === undefined || undefined,
      style: { '--btw-map-hint-y': `${hintY}px`, '--btw-map-viewport-height': `${view.height}px` } },
      h('span', { className: 'dsh-btw-map-hint-title' }, hintNode.card ? exploreTitle(hintNode.card) : returnLabel),
      hintSource && h('span', { id: hintId, className: 'dsh-btw-map-hint-source' }, hintSource),
    ),
  );
}

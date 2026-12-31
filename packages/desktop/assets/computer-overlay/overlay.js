// 电脑控制覆盖层：虚拟光标、点击/拖拽/滚动/输入提示、状态条和「停止」按钮。
// 事件来自主进程 computer-overlay.js；坐标已换算成本窗口内的坐标。
(() => {
  const $ = (id) => document.getElementById(id);
  const cursor = $('cursor'), bubble = $('bubble'), effects = $('effects');
  const pill = $('pill'), trail = $('trail'), line = $('trail-line');
  let pos = null;
  let bubbleTimer = null;

  function moveTo(point, instant = false) {
    if (!point) return;
    cursor.classList.toggle('instant', instant || !pos);
    // 光标靠近右边或下边时把气泡翻到另一侧，避免出屏。
    cursor.classList.toggle('flip-x', point.x > window.innerWidth - 240);
    cursor.classList.toggle('flip-y', point.y > window.innerHeight - 90);
    cursor.style.transform = `translate(${point.x}px, ${point.y}px)`;
    pos = point;
    // 目标离状态条太近时，把状态条挪到屏幕上方，免得挡住要点的地方。
    const nearBottom = point.y > window.innerHeight - 120 && Math.abs(point.x - window.innerWidth / 2) < 420;
    const nearTop = point.y < 120 && Math.abs(point.x - window.innerWidth / 2) < 420;
    if (nearBottom) pill.classList.add('top');
    else if (nearTop) pill.classList.remove('top');
  }

  function say(text, holdMs = 1800) {
    bubble.textContent = text || '';
    bubble.classList.toggle('show', Boolean(text));
    clearTimeout(bubbleTimer);
    if (text) bubbleTimer = setTimeout(() => bubble.classList.remove('show'), holdMs);
  }

  function ripple(at, kind) {
    if (!at) return;
    const count = kind === 'double' ? 2 : 1;
    for (let i = 0; i < count; i++) {
      const el = document.createElement('div');
      el.className = `ripple${i ? ' second' : ''}${kind === 'right' ? ' right' : ''}`;
      el.style.left = `${at.x}px`;
      el.style.top = `${at.y}px`;
      effects.appendChild(el);
      setTimeout(() => el.remove(), 900);
    }
  }

  function scrollHint(at, direction) {
    if (!at) return;
    const arrows = { up: ['⌃', 'translateY(-26px)'], down: ['⌄', 'translateY(26px)'], left: ['‹', 'translateX(-26px)'], right: ['›', 'translateX(26px)'] };
    const [glyph, to] = arrows[direction] || arrows.down;
    const el = document.createElement('div');
    el.className = 'scroll';
    el.textContent = glyph;
    el.style.left = `${at.x}px`;
    el.style.top = `${at.y + 26}px`;
    el.style.setProperty('--to', to);
    effects.appendChild(el);
    setTimeout(() => el.remove(), 800);
  }

  function showTrail(from, to) {
    if (!from || !to) { trail.classList.remove('show'); return; }
    line.setAttribute('x1', from.x); line.setAttribute('y1', from.y);
    line.setAttribute('x2', to.x); line.setAttribute('y2', to.y);
    trail.classList.add('show');
  }

  function status(message) {
    if (message.title) $('title').textContent = message.title;
    if (message.label != null) $('label').textContent = message.label;
    if (message.stop) { $('stop-text').textContent = message.stop; pill.dir = /[\u0600-\u06ff]/.test(message.stop) ? 'rtl' : 'ltr'; }
    if (message.shortcut) $('shortcut').textContent = message.shortcut;
  }

  window.coveyOverlay.onEvent((message) => {
    if (message.type === 'reset') { pos = null; moveTo(message.cursor, true); return; }
    if (message.type === 'idle') { document.body.classList.remove('active'); trail.classList.remove('show'); return; }
    if (message.type === 'stopped') {
      document.body.classList.add('active');
      pill.classList.add('stopped');
      $('label').textContent = '';
      $('title').textContent = message.text;
      return;
    }
    document.body.classList.add('active');
    pill.classList.remove('stopped');
    status(message);
    const { action, at } = message;
    if (message.type === 'action') {
      if (action === 'drag') {
        moveTo(at);
        showTrail(at, message.to);
        say(message.label);
      } else if (action === 'click' || action === 'move') {
        moveTo(at);
        say(message.label);
      } else if (action === 'type' || action === 'key') {
        if (!pos) moveTo(at, true);
        say(message.label, 2600);
      } else if (action === 'scroll') {
        if (!pos) moveTo(at, true);
        say(message.label, 1200);
      } else if (!pos && at) {
        moveTo(at, true);
      }
      if (action === 'click') cursor.classList.add('pressing');
      return;
    }
    // done
    cursor.classList.remove('pressing');
    if (!message.ok) return;
    if (action === 'click') ripple(pos || at, message.button === 'right' ? 'right' : message.clickCount > 1 ? 'double' : 'single');
    if (action === 'drag' && message.to) { moveTo(message.to); setTimeout(() => trail.classList.remove('show'), 500); ripple(message.to, 'single'); }
    if (action === 'scroll') scrollHint(pos || at, message.direction);
  });

  // 鼠标在「停止」按钮上时才接收点击，其余时间整个覆盖层都穿透。
  const stop = $('stop');
  stop.addEventListener('mouseenter', () => window.coveyOverlay.setInteractive(true));
  stop.addEventListener('mouseleave', () => window.coveyOverlay.setInteractive(false));
  stop.addEventListener('click', () => { window.coveyOverlay.setInteractive(false); window.coveyOverlay.stop(); });
})();

// 电脑控制权限引导小窗（渲染层）。显示什么全部由主进程决定（computer-permission-guide.js）。
(() => {
  const $ = (id) => document.getElementById(id);
  const bridge = window.coveyGuide;
  const guide = $('guide');
  let helpOpen = false;
  let helpStep = null;
  let last = '';

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };
  const CHECK = '<svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"><path d="M2.5 6.4l2.3 2.3 4.7-5.2"/></svg>';

  function stage(state) {
    const { view, text } = state;
    const node = $('stage-template').content.firstElementChild.cloneNode(true);
    const how = node.querySelector('.how');
    how.hidden = !view.how.length;
    how.classList.toggle('numbered', view.how.length > 1);
    how.append(...view.how.map((line) => el('li', '', line)));

    // 授权对象始终可见；能拖进系统设置的时候整行都可以拖。
    const target = node.querySelector('.target');
    if (state.icon) target.querySelector('img').src = state.icon;
    target.querySelector('strong').textContent = state.app;
    target.querySelector('span').textContent = view.drag ? text.drag : text.target;
    target.querySelector('.grip').toggleAttribute('hidden', !view.drag);
    if (view.drag) {
      target.draggable = true;
      target.classList.add('draggable');
      // 交给主进程发起系统级的文件拖拽（拖的是 Covey Computer Use.app）。
      target.addEventListener('dragstart', (event) => { event.preventDefault(); bridge?.startDrag(); });
    }

    const primary = node.querySelector('.primary');
    primary.hidden = !view.primary;
    if (view.primary) {
      primary.textContent = view.primary.label;
      primary.classList.toggle('secondary', view.busy);
      primary.addEventListener('click', () => act(view.primary.action));
    }
    const note = node.querySelector('.note');
    note.hidden = !view.note;
    note.classList.toggle('warn', view.tone === 'warn');
    if (view.busy) note.append(el('i', 'spinner'));
    if (view.note) note.append(el('span', '', view.note));

    const help = node.querySelector('.help');
    help.hidden = !helpOpen;
    help.querySelector('ul').append(...text.helpItems.map((line) => el('li', '', line)));
    const [copy, reveal] = help.querySelectorAll('.tools button');
    copy.textContent = state.copied ? text.copied : text.copyPath;
    reveal.textContent = text.reveal;
    for (const b of [copy, reveal]) b.addEventListener('click', () => act(b.dataset.act));
    return node;
  }

  function render(state) {
    if (!state) return;
    if (state.current !== helpStep) { helpStep = state.current; helpOpen = false; }
    if (state.view?.help) helpOpen = helpOpen || !render.autoHelped?.has(state.current);
    if (state.view?.help) (render.autoHelped ??= new Set()).add(state.current);
    const key = JSON.stringify([state, helpOpen]);
    if (key === last) return;
    last = key;
    render.state = state;

    const focused = document.activeElement?.dataset?.act || (document.activeElement?.classList?.contains('primary') ? 'primary' : '');
    document.documentElement.lang = state.language || 'zh';
    document.documentElement.dir = /^ar\b/.test(state.language || '') ? 'rtl' : 'ltr';
    document.documentElement.classList.toggle('dark', !!state.dark);
    guide.dataset.done = String(state.done);
    $('title').textContent = state.title;
    $('detail').hidden = !state.detail;
    $('detail').textContent = state.detail || '';
    $('close').setAttribute('aria-label', state.text.close);

    $('steps').replaceChildren(...state.steps.map((step, index) => {
      const on = step.state === 'granted';
      const open = step.id === state.current && state.view;
      const li = el('li', ['step', on ? 'on' : '', open ? 'open' : ''].join(' ').trim());
      li.dataset.step = step.id;
      li.dataset.state = step.state;
      const row = el('div', 'row');
      const mark = el('span', 'mark');
      if (on) mark.innerHTML = CHECK; else mark.textContent = String(index + 1);
      row.append(mark, el('span', 'name', step.title));
      if (on) row.append(el('span', 'state', state.text.on));
      li.append(row);
      if (open) { li.setAttribute('aria-current', 'step'); li.append(stage(state)); }
      return li;
    }));

    $('foot').hidden = state.done;
    $('later').textContent = state.text.later;
    const helpable = !!state.view && state.view.how.length > 0;
    $('help-toggle').hidden = !helpable;
    $('help-toggle').textContent = state.text.help;
    $('help-toggle').setAttribute('aria-expanded', String(helpOpen));
    if (focused === 'primary') guide.querySelector('.primary:not([hidden])')?.focus();
    else if (focused) guide.querySelector(`[data-act="${focused}"]`)?.focus();
    fit();
  }

  const fit = () => bridge?.resize?.(Math.ceil(guide.getBoundingClientRect().height));
  const act = (type) => bridge?.act(type).then((next) => { if (next) render(next); });
  $('later').addEventListener('click', () => act('later'));
  $('close').addEventListener('click', () => act('close'));
  $('help-toggle').addEventListener('click', () => { helpOpen = !helpOpen; render(render.state); });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') act('close'); });
  bridge?.onState(render);
})();

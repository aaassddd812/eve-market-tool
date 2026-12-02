// 将原生窗口输入交给同一局驾驶模拟的操作处理。网页舞台保留布局坐标，
// 引擎渲染窗口发送 DOM 坐标及按钮编号，网页不必拥有系统输入焦点。
const POINTER = 9741;
const PRESS_DISTANCE = 5;
const DOUBLE_MS = 450;
const EDITOR = 'textarea, input:not([type]), input:is([type=text],[type=search],[type=number],[type=url],[type=tel],[type=email])';

export function createNativeInput(stage, { onKey, textEvents = false } = {}) {
  const doc = stage.ownerDocument, win = doc.defaultView;
  const presses = new Map();
  let hit = null, capture = null, drag = null, lastClick = null, editor = null, selectMenu = null;
  let point = { x: 0, y: 0, button: 0, buttons: 0 };

  function dispatch(target, event) {
    if (!target?.isConnected || !stage.contains(target)) return true;
    // 合成 PointerEvent 不会在浏览器里注册为活动指针，因此用本地捕获记录。
    // 仅在同步分发期间截取本桥接指针的操作，真实指针仍使用浏览器实现。
    const proto = win.Element.prototype;
    const set = proto.setPointerCapture, release = proto.releasePointerCapture, has = proto.hasPointerCapture;
    if (!(event instanceof win.PointerEvent) || event.pointerId !== POINTER) return target.dispatchEvent(event);
    try {
      proto.setPointerCapture = function (id) {
        if (id === POINTER && stage.contains(this)) capture = this;
        else set.call(this, id);
      };
      proto.releasePointerCapture = function (id) {
        if (id === POINTER && stage.contains(this)) { if (capture === this) capture = null; }
        else release.call(this, id);
      };
      proto.hasPointerCapture = function (id) { return id === POINTER && stage.contains(this) ? capture === this : has.call(this, id); };
      return target.dispatchEvent(event);
    } finally {
      proto.setPointerCapture = set;
      proto.releasePointerCapture = release;
      proto.hasPointerCapture = has;
    }
  }

  function init(p, extra = {}) {
    return {
      bubbles: true, cancelable: true, composed: true, view: win,
      clientX: p.x, clientY: p.y, button: p.button ?? 0, buttons: p.buttons ?? 0,
      ctrlKey: Boolean(p.ctrl), shiftKey: Boolean(p.shift), altKey: Boolean(p.alt), metaKey: Boolean(p.meta),
      ...extra,
    };
  }

  function pointerEvent(target, name, p, extra) {
    return dispatch(target, new win.PointerEvent(name, {
      ...init(p, extra), pointerId: POINTER, pointerType: 'mouse', isPrimary: true,
    }));
  }

  const mouseEvent = (target, name, p, extra) => dispatch(target, new win.MouseEvent(name, init(p, extra)));

  function trackHover(next, p) {
    if (next === hit) return;
    const previous = hit;
    hit = next;
    const leaves = (node, other) => {
      const list = [];
      for (let e = node; e && stage.contains(e) && !e.contains(other); e = e.parentElement) list.push(e);
      return list;
    };
    if (previous) {
      pointerEvent(previous, 'pointerout', p, { relatedTarget: next });
      mouseEvent(previous, 'mouseout', p, { relatedTarget: next });
      for (const e of leaves(previous, next)) pointerEvent(e, 'pointerleave', p, { bubbles: false, relatedTarget: next });
    }
    if (next) {
      pointerEvent(next, 'pointerover', p, { relatedTarget: previous });
      mouseEvent(next, 'mouseover', p, { relatedTarget: previous });
      for (const e of leaves(next, previous).reverse()) pointerEvent(e, 'pointerenter', p, { bubbles: false, relatedTarget: previous });
    }
  }

  function draggable(target) {
    const el = target?.closest('[draggable=true]');
    return stage.contains(el) ? el : null;
  }

  function dragEvent(target, name, p, dataTransfer, extra) {
    return dispatch(target, new win.DragEvent(name, init(p, { dataTransfer, ...extra })));
  }

  function updateDrag(next, p) {
    if (!drag) return;
    if (drag.target !== next) {
      if (drag.target) dragEvent(drag.target, 'dragleave', p, drag.data, { relatedTarget: next });
      if (next) dragEvent(next, 'dragenter', p, drag.data, { relatedTarget: drag.target });
      drag.target = next;
    }
    drag.allowed = Boolean(next && !dragEvent(next, 'dragover', p, drag.data));
  }

  function finishDrag(p, accept) {
    if (!drag) return;
    const { source, target, data, allowed } = drag;
    drag = null;
    if (accept && target && allowed) {
      if (data.dropEffect === 'none') data.dropEffect = data.effectAllowed === 'move' ? 'move' : 'copy';
      dragEvent(target, 'drop', p, data);
    } else data.dropEffect = 'none';
    dragEvent(source, 'dragend', p, data);
  }

  function setEditor(next) {
    if (editor?.el === next) return;
    if (editor) {
      const { el, value } = editor;
      editor = null;
      if (el.value !== value) dispatch(el, new win.Event('change', { bubbles: true }));
      el.blur();
    }
    if (next) {
      editor = { el: next, value: next.value };
      next.focus({ preventScroll: true });
    }
  }

  function editTarget(target) {
    const el = target?.closest(`${EDITOR}, select`);
    return stage.contains(el) && !el.disabled ? el : null;
  }

  function closeSelect() {
    selectMenu?.node.remove();
    selectMenu = null;
  }

  function optionAvailable(option) {
    return option && !option.disabled && !option.hidden && !option.parentElement?.disabled && !option.parentElement?.hidden;
  }

  function chooseOption(el, index) {
    if (!optionAvailable(el.options[index])) return;
    closeSelect();
    if (index === el.selectedIndex) return;
    el.selectedIndex = index;
    if (editor?.el === el) editor.value = el.value;
    dispatch(el, new win.Event('input', { bubbles: true }));
    dispatch(el, new win.Event('change', { bubbles: true }));
  }

  function showSelect(el) {
    if (selectMenu?.select === el) { closeSelect(); return; }
    closeSelect();
    const node = doc.createElement('div');
    node.className = 'pl-native-select';
    node.setAttribute('role', 'listbox');
    const buttons = new Map();
    let group = null;
    [...el.options].forEach((option, i) => {
      const parent = option.parentElement;
      if (option.hidden || parent?.hidden) return;
      if (parent !== group && parent?.tagName === 'OPTGROUP' && parent.label) {
        const title = doc.createElement('div');
        title.className = 'pl-native-select-group';
        title.textContent = parent.label;
        node.append(title);
      }
      group = parent;
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'pl-native-select-option';
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', String(i === el.selectedIndex));
      button.classList.toggle('on', i === el.selectedIndex);
      button.disabled = !optionAvailable(option);
      button.textContent = option.label || option.text;
      button.addEventListener('click', () => chooseOption(el, i));
      buttons.set(i, button);
      node.append(button);
    });
    const bounds = stage.getBoundingClientRect(), anchor = el.getBoundingClientRect();
    const width = Math.min(bounds.width, Math.max(150, anchor.width));
    Object.assign(node.style, { position: 'absolute', overflowY: 'auto', width: `${width}px`,
      left: `${Math.max(0, Math.min(bounds.width - width, anchor.left - bounds.left))}px` });
    stage.append(node);
    const below = bounds.bottom - anchor.bottom, above = anchor.top - bounds.top;
    const flip = node.scrollHeight > below && above > below;
    const height = Math.min(node.scrollHeight, Math.max(0, flip ? above : below), 320);
    node.style.maxHeight = `${height}px`;
    node.style.top = `${flip ? above - height : anchor.bottom - bounds.top}px`;
    selectMenu = { node, select: el, buttons, index: null };
    markOption(el.selectedIndex);
  }

  function markOption(index) {
    const { buttons } = selectMenu;
    buttons.get(selectMenu.index)?.classList.remove('focus');
    selectMenu.index = index;
    const item = buttons.get(index);
    if (item) {
      item.classList.add('focus');
      item.scrollIntoView({ block: 'nearest' });
    }
  }

  function placeRange(el, x) {
    if (!el?.isConnected) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    let fraction = Math.max(0, Math.min(1, (x - rect.left) / rect.width));
    if (win.getComputedStyle(el).direction === 'rtl') fraction = 1 - fraction;
    const min = el.min === '' ? 0 : Number(el.min), max = el.max === '' ? 100 : Number(el.max);
    const before = el.value;
    el.value = String(min + (max - min) * fraction);
    if (el.value !== before) dispatch(el, new win.Event('input', { bubbles: true }));
  }

  function handleWheel(target, p) {
    if (!target || !Number.isFinite(p.delta)) return;
    const event = new win.WheelEvent('wheel', init(p, { deltaY: p.delta, deltaMode: 0 }));
    if (!dispatch(target, event)) return;
    for (let el = target; el && stage.contains(el); el = el.parentElement) {
      if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(win.getComputedStyle(el).overflowY)) {
        el.scrollTop += p.delta;
        return;
      }
    }
  }

  function pointer(p) {
    if (!stage.isConnected || !p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
    point = p;
    if (selectMenu && !selectMenu.select.isConnected) closeSelect();
    const under = doc.elementFromPoint(p.x, p.y);
    const target = stage.contains(under) ? under : null;
    const active = capture?.isConnected ? capture : target;
    if (!capture) trackHover(target, p);
    if (p.kind === 'wheel') { handleWheel(target, p); return; }
    if (p.kind === 'down') {
      if (selectMenu && !selectMenu.node.contains(target) && !selectMenu.select.contains(target)) closeSelect();
      if (!target || ![0, 1, 2].includes(p.button)) return;
      const range = target.closest('input[type=range]:not(:disabled)');
      const press = { target, x: p.x, y: p.y, source: p.button === 0 ? draggable(target) : null, moved: false, range, value: range?.value };
      presses.set(p.button, press);
      if (pointerEvent(target, 'pointerdown', p) && mouseEvent(target, 'mousedown', p) && p.button === 0) {
        if (!selectMenu?.node.contains(target)) setEditor(editTarget(target));
        if (range) { range.focus({ preventScroll: true }); placeRange(range, p.x); }
      }
      return;
    }
    if (p.kind === 'move') {
      const press = presses.get(0);
      for (const item of presses.values()) item.moved ||= Math.hypot(p.x - item.x, p.y - item.y) >= PRESS_DISTANCE;
      if (press?.range) placeRange(press.range, p.x);
      if (press?.moved && press.source && !press.dragStarted && typeof win.DataTransfer === 'function') {
        const data = new win.DataTransfer();
        press.dragStarted = true;
        if (dragEvent(press.source, 'dragstart', p, data)) drag = { source: press.source, data, target: null, allowed: false };
      }
      if (drag) { updateDrag(target, p); return; }
      const move = { button: -1 };
      if (pointerEvent(active, 'pointermove', p, move)) mouseEvent(active, 'mousemove', p, move);
      return;
    }
    if (p.kind !== 'up') return;
    const press = presses.get(p.button);
    presses.delete(p.button);
    if (pointerEvent(active, 'pointerup', p)) mouseEvent(active, 'mouseup', p);
    if (!presses.size) { capture = null; trackHover(target, p); }
    if (p.button === 0 && drag) { updateDrag(target, p); finishDrag(p, true); return; }
    if (press?.range && press.range.value !== press.value) dispatch(press.range, new win.Event('change', { bubbles: true }));
    if (!press || !target || press.moved || !press.target.isConnected) return;
    const common = [...ancestors(target)].find((el) => el.contains(press.target));
    if (!common) return;
    if (p.button === 2) { mouseEvent(common, 'contextmenu', p); return; }
    if (p.button === 1) { mouseEvent(common, 'auxclick', p); return; }
    const select = common.closest('select:not(:disabled):not([multiple])');
    if (select && select.size <= 1) { setEditor(select); showSelect(select); return; }
    const now = win.performance.now();
    const double = lastClick?.target === common && now - lastClick.time <= DOUBLE_MS && Math.hypot(p.x - lastClick.x, p.y - lastClick.y) < PRESS_DISTANCE;
    mouseEvent(common, 'click', p, { detail: double ? 2 : 1 });
    if (double) mouseEvent(common, 'dblclick', p, { detail: 2 });
    lastClick = double ? null : { target: common, x: p.x, y: p.y, time: now };
  }

  function* ancestors(el) {
    for (let e = el; e && stage.contains(e); e = e.parentElement) yield e;
  }

  function insertText(el, text, inputType = 'insertText', from = el.selectionStart, to = el.selectionEnd) {
    if (el.readOnly || el.disabled) return;
    const event = { bubbles: true, inputType, data: text || null };
    if (!dispatch(el, new win.InputEvent('beforeinput', { ...event, cancelable: true }))) return;
    const a = from ?? el.value.length, b = to ?? a;
    const before = el.value;
    if (from == null || typeof el.setRangeText !== 'function') el.value = before.slice(0, a) + text + before.slice(b);
    else el.setRangeText(text, a, b, 'end');
    if (el.value !== before) dispatch(el, new win.InputEvent('input', event));
  }

  function selectStep(el, k) {
    const values = [...el.options].map((o, i) => optionAvailable(o) ? i : -1).filter((i) => i >= 0);
    const menu = selectMenu?.select === el ? selectMenu : null;
    const current = menu?.index ?? el.selectedIndex;
    const down = k === 'ArrowDown' || k === 'ArrowRight';
    const next = k === 'Home' ? values[0] : k === 'End' ? values.at(-1)
      : down ? values.find((i) => i > current) : values.findLast((i) => i < current);
    if (next == null) return;
    if (menu) markOption(next);
    else chooseOption(el, next);
  }

  function key(event) {
    const el = editTarget(doc.activeElement) || (editor?.el.isConnected && editor.el);
    if (event.type === 'insertText') {
      if (el?.matches(EDITOR) && typeof event.text === 'string') insertText(el, event.text);
      return;
    }
    if (!el) { onKey?.(event); return; }
    const { type, key: k, code, ctrlKey, altKey, shiftKey, metaKey, repeat } = event;
    const allowed = dispatch(el, new win.KeyboardEvent(type, { key: k, code, ctrlKey, altKey, shiftKey, metaKey, repeat, bubbles: true, cancelable: true }));
    if (!allowed || type !== 'keydown' || !el.isConnected) return;
    if (el.matches('select')) {
      if (['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(k)) selectStep(el, k);
      else if ((k === 'Enter' || k === ' ') && !el.multiple && el.size <= 1) {
        if (selectMenu?.select === el) chooseOption(el, selectMenu.index);
        else showSelect(el);
      } else if (k === 'Escape' || k === 'Tab') {
        closeSelect();
        if (k === 'Tab') setEditor(null);
      }
      return;
    }
    if (k === 'Escape' || k === 'Tab' || (k === 'Enter' && !el.matches('textarea'))) { setEditor(null); return; }
    if ((ctrlKey || metaKey) && k?.toLowerCase() === 'a') { el.select(); return; }
    if (ctrlKey || altKey || metaKey) return;
    const a = el.selectionStart ?? el.value.length, b = el.selectionEnd ?? a;
    const left = (x) => x - (Array.from(el.value.slice(0, x)).at(-1)?.length || 0);
    const right = (x) => x + (Array.from(el.value.slice(x))[0]?.length || 0);
    if (k === 'Backspace') insertText(el, '', 'deleteContentBackward', a === b ? left(a) : a, b);
    else if (k === 'Delete') insertText(el, '', 'deleteContentForward', a, a === b ? right(b) : b);
    else if (el.selectionStart != null && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(k)) {
      const forward = el.selectionDirection !== 'backward', anchor = forward ? a : b, end = forward ? b : a;
      const x = k === 'Home' ? 0 : k === 'End' ? el.value.length : k === 'ArrowLeft' ? (!shiftKey && a !== b ? a : left(end)) : (!shiftKey && a !== b ? b : right(end));
      if (shiftKey) el.setSelectionRange(Math.min(anchor, x), Math.max(anchor, x), x < anchor ? 'backward' : 'forward');
      else el.setSelectionRange(x, x);
    } else if (k === 'Enter') insertText(el, '\n', 'insertLineBreak');
    else if (!textEvents && k && Array.from(k).length === 1) insertText(el, shiftKey && /^[a-z]$/.test(k) ? k.toUpperCase() : k);
  }

  function reset() {
    const p = { ...point, buttons: 0, button: -1 };
    const target = capture || presses.values().next().value?.target;
    if (target) pointerEvent(target, 'pointercancel', p);
    finishDrag(p, false);
    presses.clear();
    capture = lastClick = null;
    trackHover(null, p);
    closeSelect();
    setEditor(null);
  }

  return { pointer, key, reset };
}

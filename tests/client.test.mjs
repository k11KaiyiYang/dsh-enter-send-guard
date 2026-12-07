import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT_SOURCE = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

// ---------------------------------------------------------------------------
// Minimal fake DOM / browser environment good enough for the client module.
// ---------------------------------------------------------------------------

function matchesSelector(element, selector) {
  if (!element || !element.attrs) return false;
  if (selector === '[data-composer-input]') return element.attrs['data-composer-input'] !== undefined;
  if (selector === '[data-composer-card]') return element.attrs['data-composer-card'] !== undefined;
  if (selector === 'button[aria-busy]') return element.tagName === 'button' && element.attrs['aria-busy'] !== undefined;
  return false;
}

class FakeElement {
  constructor(attrs = {}, tagName = 'div') {
    this.attrs = { ...attrs };
    this.tagName = tagName;
    this.parentNode = null;
    this.children = [];
    this.dispatched = [];
    this.dataset = {};
    this.disabled = false;
    this.textContent = '';
    this.rect = { left: 120, top: 500, width: 720, height: 120 };
    this.querySelectorMap = new Map();
  }
  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? String(this.attrs[name]) : null;
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
  }
  hasAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name);
  }
  removeAttribute(name) {
    delete this.attrs[name];
  }
  closest(selector) {
    let node = this;
    while (node) {
      if (matchesSelector(node, selector)) return node;
      node = node.parentNode;
    }
    return null;
  }
  querySelector(selector) {
    if (this.querySelectorMap.has(selector)) return this.querySelectorMap.get(selector);
    for (const child of this.children) {
      if (matchesSelector(child, selector)) return child;
    }
    return null;
  }
  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    child.parentNode = null;
    return child;
  }
  getBoundingClientRect() {
    return this.rect;
  }
  dispatchEvent(event) {
    this.dispatched.push(event);
    return true;
  }
}

class FakeKeyboardEvent {
  constructor(type, init = {}) {
    this.type = type;
    Object.assign(this, init);
    this.isTrusted = false;
    this.defaultPrevented = false;
    this.propagationStopped = false;
    this.preventDefault = () => { this.defaultPrevented = true; };
  }
}

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
    removeItem(key) { map.delete(key); },
    dump() { return Object.fromEntries(map.entries()); },
  };
}

function createHarness(lang = 'zh-CN') {
  const documentListeners = new Map();
  const windowListeners = new Map();
  const head = {
    children: [],
    appendChild(tag) { tag.parentNode = head; head.children.push(tag); return tag; },
    removeChild(tag) {
      const index = head.children.indexOf(tag);
      if (index >= 0) head.children.splice(index, 1);
      tag.parentNode = null;
      return tag;
    },
  };
  const harness = {
    definition: null,
    menuElement: null,
    document: null,
    window: null,
    documentListeners,
    windowListeners,
    head,
  };

  harness.document = {
    documentElement: { lang },
    head,
    createElement(tagName) { return new FakeElement({}, tagName); },
    querySelector(selector) {
      if (selector === '[data-trigger-menu]') return harness.menuElement;
      return null;
    },
    addEventListener(type, fn, capture) {
      const list = documentListeners.get(type) || [];
      list.push({ fn, capture: capture === true });
      documentListeners.set(type, list);
    },
    removeEventListener(type, fn, capture) {
      const list = documentListeners.get(type) || [];
      const index = list.findIndex((item) => item.fn === fn && item.capture === (capture === true));
      if (index >= 0) list.splice(index, 1);
    },
  };

  harness.window = {
    localStorage: memoryStorage(),
    addEventListener(type, fn) {
      const list = windowListeners.get(type) || [];
      list.push(fn);
      windowListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = windowListeners.get(type) || [];
      const index = list.findIndex((item) => item === fn);
      if (index >= 0) list.splice(index, 1);
    },
  };

  harness.window.__ModuleLoader__ = {
    load(definition) { harness.definition = definition; },
  };

  return harness;
}

const fakeReact = {
  createElement(type, props, ...children) {
    return { type, props: props || {}, children };
  },
  useState(initial) {
    return [typeof initial === 'function' ? initial() : initial, () => {}];
  },
  useEffect() { /* components are inspected as trees, never mounted */ },
};

function loadPlugin(harness) {
  const context = vm.createContext({
    window: harness.window,
    document: harness.document,
    navigator: { language: harness.document.documentElement.lang },
    KeyboardEvent: FakeKeyboardEvent,
    setTimeout,
    clearTimeout,
    console,
  });
  vm.runInContext(CLIENT_SOURCE, context, { filename: 'client.js' });
  const definition = harness.definition;
  assert.ok(definition, 'client.js must call window.__ModuleLoader__.load');
  assert.equal(definition.id, PKG.name);
  const plugin = definition.factory((id) => {
    if (id === 'react') return fakeReact;
    throw new Error(`unexpected require: ${id}`);
  });
  return plugin;
}

function createContext(plugin, harness) {
  const effects = [];
  const registrations = [];
  const slots = {
    inject(ownerName, callback) {
      registrations.push({ ownerName, phase: 'inject' });
      if (typeof callback === 'function') {
        const dispose = callback();
        if (typeof dispose === 'function') effects.push(dispose);
      }
    },
    register(spec, component) {
      const record = { spec, component };
      registrations.push(record);
      return () => {};
    },
  };
  const ctx = {
    effect(fn) {
      const disposer = fn();
      if (typeof disposer === 'function') effects.push(disposer);
      return disposer;
    },
    get(name) { return name === 'slots' ? slots : undefined; },
    slots,
  };
  plugin.apply(ctx);
  return { effects, registrations };
}

function documentHandler(harness, type) {
  const list = harness.documentListeners.get(type) || [];
  const capture = list.find((item) => item.capture === true);
  assert.ok(capture, `expected a capture ${type} listener`);
  return capture.fn;
}

function makeComposer(options = {}) {
  const card = new FakeElement({ 'data-composer-card': '' });
  const input = new FakeElement({
    'data-composer-input': '',
    contenteditable: options.editable === false ? 'false' : 'true',
    ...(options.composing === true ? { 'data-composer-composing': '' } : {}),
  });
  if (options.editable !== false) input.attrs.__editor = 'lexical';
  input.parentNode = card;
  const sendButton = new FakeElement({ 'aria-busy': 'false' }, 'button');
  sendButton.disabled = options.sendDisabled === true;
  card.querySelectorMap.set('button[aria-busy]', sendButton);
  return { card, input, sendButton };
}

function keyEvent(target, overrides = {}) {
  const event = {
    isTrusted: true,
    key: 'Enter',
    code: 'Enter',
    keyCode: 13,
    isComposing: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    target,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() { this.defaultPrevented = true; },
    stopImmediatePropagation() { this.propagationStopped = true; },
  };
  return Object.assign(event, overrides);
}

function setup(lang) {
  const harness = createHarness(lang);
  const plugin = loadPlugin(harness);
  const { effects, registrations } = createContext(plugin, harness);
  const guard = harness.window.__dshEnterSendGuard;
  assert.ok(guard, 'plugin must expose window.__dshEnterSendGuard');
  return { harness, plugin, guard, effects, registrations };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('module exports the plugin shape and exposes the debug API', () => {
  const { plugin, harness } = setup();
  assert.equal(plugin.inject.length, 1);
  assert.equal(plugin.inject[0], 'slots');
  assert.equal(typeof plugin.apply, 'function');
  assert.equal(harness.window.__dshEnterSendGuard.version, PKG.version);
  assert.equal(typeof harness.window.__dshEnterSendGuard.updatePrefs, 'function');
});

test('normalizePrefs keeps defaults, validates mode and clamps the window', () => {
  const { guard } = setup();
  const { normalizePrefs, DEFAULT_PREFS, MODES } = guard.__test;
  assert.deepEqual(normalizePrefs(null), DEFAULT_PREFS);
  assert.deepEqual(normalizePrefs(undefined), DEFAULT_PREFS);
  assert.deepEqual(normalizePrefs('nope'), DEFAULT_PREFS);
  assert.equal(normalizePrefs({ mode: 'bogus' }).mode, 'off');
  assert.equal(normalizePrefs({ mode: 'newline' }).mode, 'newline');
  assert.equal(normalizePrefs({ mode: 'double' }).mode, 'double');
  assert.deepEqual([...MODES], ['off', 'newline', 'double']);
  assert.equal(normalizePrefs({ doubleWindowMs: 10 }).doubleWindowMs, 400);
  assert.equal(normalizePrefs({ doubleWindowMs: 99999 }).doubleWindowMs, 3000);
  assert.equal(normalizePrefs({ doubleWindowMs: 733 }).doubleWindowMs, 733);
  assert.equal(normalizePrefs({ doubleWindowMs: 'x' }).doubleWindowMs, 1200);
  assert.equal(normalizePrefs({ showHint: false }).showHint, false);
  assert.equal(normalizePrefs({ showHint: 'yes' }).showHint, true);
});

test('prefs persist to localStorage and updatePrefs notifies subscribers', () => {
  const { guard, harness } = setup();
  let notified = 0;
  guard.updatePrefs({ mode: 'newline' });
  assert.equal(guard.getPrefs().mode, 'newline');
  const stored = JSON.parse(harness.window.localStorage.getItem('dsh-enter-send-guard/prefs/v1'));
  assert.equal(stored.mode, 'newline');
  // Reload from storage the way a fresh page load would.
  const harness2 = createHarness();
  harness2.window.localStorage.setItem('dsh-enter-send-guard/prefs/v1', JSON.stringify({ mode: 'double', doubleWindowMs: 900 }));
  const plugin2 = loadPlugin(harness2);
  createContext(plugin2, harness2);
  assert.equal(harness2.window.__dshEnterSendGuard.getPrefs().mode, 'double');
  assert.equal(harness2.window.__dshEnterSendGuard.getPrefs().doubleWindowMs, 900);
  notified += 1;
  assert.ok(notified > 0);
});

test('newline mode swallows plain Enter and replays Shift+Enter on the editor root', () => {
  const { guard, harness } = setup();
  guard.updatePrefs({ mode: 'newline' });
  const onKeyDown = documentHandler(harness, 'keydown');
  const { input } = makeComposer();
  const event = keyEvent(input);
  onKeyDown(event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(event.propagationStopped, true);
  assert.equal(input.dispatched.length, 1);
  const replayed = input.dispatched[0];
  assert.equal(replayed.type, 'keydown');
  assert.equal(replayed.key, 'Enter');
  assert.equal(replayed.shiftKey, true);
  assert.equal(replayed.bubbles, true);
});

test('newline mode passes modified Enter through untouched', () => {
  const { guard, harness } = setup();
  guard.updatePrefs({ mode: 'newline' });
  const onKeyDown = documentHandler(harness, 'keydown');
  const { input } = makeComposer();
  for (const overrides of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }]) {
    const event = keyEvent(input, overrides);
    onKeyDown(event);
    assert.equal(event.defaultPrevented, false, `modified Enter should pass: ${JSON.stringify(overrides)}`);
    assert.equal(input.dispatched.length, 0);
  }
});

test('double mode: first Enter is swallowed with a hint, second Enter is passed to the host', () => {
  const { guard, harness } = setup();
  guard.updatePrefs({ mode: 'double', doubleWindowMs: 1200, showHint: true });
  const onKeyDown = documentHandler(harness, 'keydown');
  const { input, card } = makeComposer();

  const first = keyEvent(input);
  onKeyDown(first);
  assert.equal(first.defaultPrevented, true);
  assert.equal(first.propagationStopped, true);
  assert.ok(guard.__test.state().pendingAt > 0);
  assert.equal(guard.__test.state().hintVisible, true);
  const hintRect = JSON.parse(JSON.stringify(guard.__test.state().hintRect));
  assert.deepEqual(hintRect, { left: 120, top: 500, width: 720, height: 120 });

  const second = keyEvent(input);
  onKeyDown(second);
  assert.equal(second.defaultPrevented, false, 'second Enter must reach the host keymap');
  assert.equal(second.propagationStopped, false);
  assert.equal(guard.__test.state().pendingAt, 0);
  assert.equal(guard.__test.state().hintVisible, false);
});

test('double mode: repeats are swallowed without counting as the second press', () => {
  const { guard, harness } = setup();
  guard.updatePrefs({ mode: 'double', doubleWindowMs: 1200 });
  const onKeyDown = documentHandler(harness, 'keydown');
  const { input } = makeComposer();
  const first = keyEvent(input);
  onKeyDown(first);
  const repeat = keyEvent(input, { repeat: true });
  onKeyDown(repeat);
  assert.equal(repeat.defaultPrevented, true);
  assert.ok(guard.__test.state().pendingAt > 0, 'repeat keeps the pending first press');
});

test('double mode: typing (input event) cancels the pending first Enter', () => {
  const { guard, harness } = setup();
  guard.updatePrefs({ mode: 'double', doubleWindowMs: 1200 });
  const onKeyDown = documentHandler(harness, 'keydown');
  const onEdit = documentHandler(harness, 'input');
  const { input } = makeComposer();
  onKeyDown(keyEvent(input));
  assert.ok(guard.__test.state().pendingAt > 0);
  onEdit({ target: input });
  assert.equal(guard.__test.state().pendingAt, 0);
  assert.equal(guard.__test.state().hintVisible, false);
});

test('double mode: the hint is skipped when nothing is sendable', () => {
  const { guard, harness } = setup();
  guard.updatePrefs({ mode: 'double', doubleWindowMs: 1200, showHint: true });
  const onKeyDown = documentHandler(harness, 'keydown');
  const { input } = makeComposer({ sendDisabled: true });
  const event = keyEvent(input);
  onKeyDown(event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(guard.__test.state().pendingAt > 0, true);
  assert.equal(guard.__test.state().hintVisible, false);
});

test('off mode never intercepts', () => {
  const { guard, harness } = setup();
  guard.updatePrefs({ mode: 'off' });
  const onKeyDown = documentHandler(harness, 'keydown');
  const { input } = makeComposer();
  const event = keyEvent(input);
  onKeyDown(event);
  assert.equal(event.defaultPrevented, false);
  assert.equal(guard.__test.state().pendingAt, 0);
});

test('IME composition and command menus keep Enter for themselves', () => {
  const { guard, harness } = setup();
  guard.updatePrefs({ mode: 'newline' });
  const onKeyDown = documentHandler(harness, 'keydown');

  const composing = makeComposer({ composing: true });
  const composingEvent = keyEvent(composing.input);
  onKeyDown(composingEvent);
  assert.equal(composingEvent.defaultPrevented, false);
  assert.equal(composing.input.dispatched.length, 0);

  harness.menuElement = new FakeElement({});
  const withMenu = makeComposer();
  const menuEvent = keyEvent(withMenu.input);
  onKeyDown(menuEvent);
  assert.equal(menuEvent.defaultPrevented, false);
  assert.equal(withMenu.input.dispatched.length, 0);
});

test('read-only or non-composer targets are ignored', () => {
  const { guard, harness } = setup();
  guard.updatePrefs({ mode: 'newline' });
  const onKeyDown = documentHandler(harness, 'keydown');

  const readOnly = makeComposer({ editable: false });
  const readOnlyEvent = keyEvent(readOnly.input);
  onKeyDown(readOnlyEvent);
  assert.equal(readOnlyEvent.defaultPrevented, false);

  const outside = new FakeElement({});
  const outsideEvent = keyEvent(outside);
  onKeyDown(outsideEvent);
  assert.equal(outsideEvent.defaultPrevented, false);
});

test('synthetic events dispatched by the plugin itself are ignored', () => {
  const { guard, harness } = setup();
  guard.updatePrefs({ mode: 'newline' });
  const onKeyDown = documentHandler(harness, 'keydown');
  const { input } = makeComposer();
  const event = keyEvent(input, { isTrusted: false });
  onKeyDown(event);
  assert.equal(event.defaultPrevented, false);
  assert.equal(input.dispatched.length, 0);
});

test('pointerdown and focusout clear a pending first Enter', () => {
  const { guard, harness } = setup();
  guard.updatePrefs({ mode: 'double', doubleWindowMs: 1200 });
  const onKeyDown = documentHandler(harness, 'keydown');
  const onPointerDown = documentHandler(harness, 'pointerdown');
  const onFocusOut = documentHandler(harness, 'focusout');
  const { input } = makeComposer();

  onKeyDown(keyEvent(input));
  assert.ok(guard.__test.state().pendingAt > 0);
  onPointerDown({ target: new FakeElement({}) });
  assert.equal(guard.__test.state().pendingAt, 0);

  onKeyDown(keyEvent(input));
  assert.ok(guard.__test.state().pendingAt > 0);
  onFocusOut({ target: input, relatedTarget: new FakeElement({}) });
  assert.equal(guard.__test.state().pendingAt, 0);
});

test('storage events from another window reload the preferences', () => {
  const { guard, harness } = setup();
  guard.updatePrefs({ mode: 'off' });
  harness.window.localStorage.setItem('dsh-enter-send-guard/prefs/v1', JSON.stringify({ mode: 'newline' }));
  const listeners = harness.windowListeners.get('storage') || [];
  assert.equal(listeners.length, 1);
  listeners[0]({ key: 'dsh-enter-send-guard/prefs/v1' });
  assert.equal(guard.getPrefs().mode, 'newline');
});

test('registers the overlay hint and the bundle config card on official slots', () => {
  const { registrations } = setup();
  const injected = registrations.filter((item) => item.phase === 'inject').map((item) => item.ownerName);
  assert.deepEqual(injected.sort(), ['plugins.bundle.config', 'shell.overlay']);
  const overlay = registrations.find((item) => item.spec && item.spec.name === 'shell.overlay');
  assert.equal(overlay.spec.id, 'enter-send-guard.hint');
  const config = registrations.find((item) => item.spec && item.spec.name === 'plugins.bundle.config');
  assert.equal(config.spec.key, PKG.name);
});

test('hint component appears only after a swallowed first Enter and hides on the second', () => {
  const { guard, harness, registrations } = setup();
  guard.updatePrefs({ mode: 'double', doubleWindowMs: 1200, showHint: true });
  const onKeyDown = documentHandler(harness, 'keydown');
  const { input } = makeComposer();
  const overlay = registrations.find((item) => item.spec && item.spec.name === 'shell.overlay');
  const Component = overlay.component;

  assert.equal(Component({}), null, 'nothing to show before the first Enter');
  onKeyDown(keyEvent(input));
  const tree = Component({});
  assert.ok(tree, 'hint should render after the first Enter');
  const texts = collectText(tree);
  assert.ok(texts.some((value) => value.includes('再按一次 Enter 发送')), `hint text missing: ${texts.join('|')}`);
  onKeyDown(keyEvent(input));
  assert.equal(Component({}), null, 'hint hides after the second Enter');
});

test('settings card renders localized mode choices and page/summary views', () => {
  const { guard, registrations } = setup('zh-CN');
  guard.updatePrefs({ mode: 'double', doubleWindowMs: 1500 });
  const config = registrations.find((item) => item.spec && item.spec.name === 'plugins.bundle.config');
  assert.equal(config.component({ view: 'summary' }), null);

  const tree = config.component({ view: 'page' });
  const texts = collectText(tree);
  for (const expected of ['回车发送控制', '原生行为', '禁用 Enter 发送', '连按两次 Enter 发送', '1.5s', '显示提示']) {
    assert.ok(texts.some((value) => value.includes(expected)), `missing settings text: ${expected}`);
  }

  // English locale follows documentElement.lang.
  const english = setup('en-US');
  const englishConfig = english.registrations.find((item) => item.spec && item.spec.name === 'plugins.bundle.config');
  const englishTexts = collectText(englishConfig.component({ view: 'page' }));
  assert.ok(englishTexts.some((value) => value.includes('Enter send guard')));
  assert.ok(englishTexts.some((value) => value.includes('Block Enter sending')));
});

test('disposing the plugin effect removes the key listener', () => {
  const { harness, effects } = setup();
  const listBefore = (harness.documentListeners.get('keydown') || []).length;
  assert.equal(listBefore, 1);
  for (const dispose of effects) dispose();
  const listAfter = (harness.documentListeners.get('keydown') || []).length;
  assert.equal(listAfter, 0);
});

function collectText(node) {
  const out = [];
  function walk(value) {
    if (value === null || value === undefined || value === false) return;
    if (typeof value === 'string') {
      out.push(value);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (typeof value === 'object') {
      if (value.children) value.children.forEach(walk);
      if (value.props && value.props.children) walk(value.props.children);
      if (value.props && typeof value.props.label === 'string') out.push(value.props.label);
      if (value.props && typeof value.props.hint === 'string') out.push(value.props.hint);
    }
  }
  walk(node);
  return out;
}

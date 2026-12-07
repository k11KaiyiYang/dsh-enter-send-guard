// dsh-enter-send-guard — browser client half.
//
// Controls what a plain Enter key does inside the DSH composer:
//   * off     — native behavior (Enter sends).
//   * newline — Enter never sends; it inserts a line break (like Shift+Enter).
//   * double  — the first Enter is swallowed with a hint, a second Enter inside
//               the configured window lets the host send the message.
//
// The composer is a shell-owned Lexical contenteditable div marked with
// `data-composer-input`; the host keymap turns a plain Enter into "submit" and
// Shift+Enter into "insert line break". This plugin intercepts plain Enter in
// the document capture phase, so the host keymap never sees it, and for the
// newline mode re-dispatches a synthetic Shift+Enter to the editor root, which
// runs the host's own newline path (Lexical core reads key/shiftKey from the
// event, not its trust flag).
//
// Settings are stored in localStorage; the configuration card is registered in
// `plugins.bundle.config` and the transient hint in `shell.overlay`.
window.__ModuleLoader__.load({
  id: 'dsh-enter-send-guard',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    var React = require('react');
    var h = React.createElement;

    var PKG_NAME = 'dsh-enter-send-guard';
    var VERSION = '0.1.0';
    var STORAGE_KEY = 'dsh-enter-send-guard/prefs/v1';

    var MODES = ['off', 'newline', 'double'];
    var DEFAULT_PREFS = { mode: 'off', doubleWindowMs: 1200, showHint: true };
    var WINDOW_MIN = 400;
    var WINDOW_MAX = 3000;

    var COMPOSER_INPUT = '[data-composer-input]';
    var COMPOSER_CARD = '[data-composer-card]';
    var TRIGGER_MENU = '[data-trigger-menu]';

    // ---- i18n ------------------------------------------------------------
    var MESSAGES = {
      zh: {
        'mode.off': '原生行为',
        'mode.offDesc': 'Enter 直接发送',
        'mode.newline': '禁用 Enter 发送',
        'mode.newlineDesc': 'Enter 换行，不发送；Shift+Enter 同样换行',
        'mode.double': '连按两次 Enter 发送',
        'mode.doubleDesc': '第一次 Enter 只提示，短时间内再按一次才发送',
        'hint.double': '再按一次 Enter 发送',
        'settings.title': '回车发送控制',
        'settings.desc': '只改变输入框里 Enter 键的行为，发送按钮不受影响。',
        'settings.mode': 'Enter 键行为',
        'settings.modeHint': '快捷键提示：Ctrl+Enter（macOS 为 Cmd+Enter）始终直接发送，Shift+Enter 始终换行。',
        'settings.window': '连按两次的时限',
        'settings.windowHint': '两次 Enter 之间允许的最长间隔，超过后重新计数。',
        'settings.hint': '显示提示',
        'settings.hintHint': '第一次 Enter 后在输入框上方提示「再按一次 Enter 发送」。',
        'settings.note': '命令或 @ 提及菜单打开时，Enter 仍交给菜单选择。设置保存在本机浏览器中，立即生效。',
      },
      en: {
        'mode.off': 'Native behavior',
        'mode.offDesc': 'Enter sends immediately',
        'mode.newline': 'Block Enter sending',
        'mode.newlineDesc': 'Enter inserts a newline instead of sending; Shift+Enter keeps doing the same',
        'mode.double': 'Press Enter twice to send',
        'mode.doubleDesc': 'The first Enter only shows a hint; press again soon to send',
        'hint.double': 'Press Enter again to send',
        'settings.title': 'Enter send guard',
        'settings.desc': 'Changes what Enter does in the composer only; the send button is untouched.',
        'settings.mode': 'Enter key behavior',
        'settings.modeHint': 'Ctrl+Enter (Cmd+Enter on macOS) always sends directly; Shift+Enter always inserts a newline.',
        'settings.window': 'Double-press window',
        'settings.windowHint': 'Longest allowed gap between the two Enter presses; the count restarts afterwards.',
        'settings.hint': 'Show hint',
        'settings.hintHint': 'After the first Enter, show “Press Enter again to send” above the composer.',
        'settings.note': 'While a command or @-mention menu is open, Enter still picks the highlighted item. Settings are stored in this browser and apply immediately.',
      },
    };

    function detectLang() {
      try {
        var docLang = document && document.documentElement && document.documentElement.lang;
        if (typeof docLang === 'string' && docLang !== '') {
          return docLang.toLowerCase().indexOf('zh') === 0 ? 'zh' : 'en';
        }
      } catch (error) { /* keep falling back */ }
      try {
        var nav = (typeof navigator !== 'undefined' && (navigator.language || (navigator.languages && navigator.languages[0]))) || '';
        return String(nav).toLowerCase().indexOf('zh') === 0 ? 'zh' : 'en';
      } catch (error) {
        return 'en';
      }
    }

    function t(key) {
      var table = MESSAGES[detectLang()] || MESSAGES.en;
      var value = table[key];
      return typeof value === 'string' ? value : (MESSAGES.en[key] || key);
    }

    // ---- prefs (localStorage is the single source of truth) --------------
    var prefs = null;
    var prefsListeners = new Set();

    function isObj(value) {
      return value !== null && typeof value === 'object' && !Array.isArray(value);
    }
    function clampInt(value, min, max, fallback) {
      if (typeof value !== 'number' || !isFinite(value)) return fallback;
      return Math.min(max, Math.max(min, Math.round(value)));
    }
    function normalizePrefs(raw) {
      var out = { mode: DEFAULT_PREFS.mode, doubleWindowMs: DEFAULT_PREFS.doubleWindowMs, showHint: DEFAULT_PREFS.showHint };
      if (!isObj(raw)) return out;
      if (MODES.indexOf(raw.mode) >= 0) out.mode = raw.mode;
      out.doubleWindowMs = clampInt(raw.doubleWindowMs, WINDOW_MIN, WINDOW_MAX, out.doubleWindowMs);
      if (typeof raw.showHint === 'boolean') out.showHint = raw.showHint;
      return out;
    }
    function storage() {
      try {
        return window.localStorage || null;
      } catch (error) {
        return null;
      }
    }
    function readPrefs() {
      var store = storage();
      if (store === null) return normalizePrefs(null);
      var raw = null;
      try { raw = JSON.parse(store.getItem(STORAGE_KEY) || 'null'); } catch (error) { raw = null; }
      return normalizePrefs(raw);
    }
    function getPrefs() {
      if (prefs === null) prefs = readPrefs();
      return prefs;
    }
    function emitPrefs() {
      prefsListeners.forEach(function (fn) {
        try { fn(); } catch (error) { /* component already gone */ }
      });
    }
    function subscribePrefs(fn) {
      prefsListeners.add(fn);
      return function () { prefsListeners.delete(fn); };
    }
    function persistPrefs(next) {
      var store = storage();
      if (store === null) return;
      try { store.setItem(STORAGE_KEY, JSON.stringify(next)); } catch (error) { /* quota / privacy mode */ }
    }
    function updatePrefs(patch) {
      var next = normalizePrefs(Object.assign({}, getPrefs(), isObj(patch) ? patch : {}));
      prefs = next;
      persistPrefs(next);
      emitPrefs();
      if (next.mode !== 'double') clearPending();
      return next;
    }
    function reloadPrefs() {
      prefs = readPrefs();
      emitPrefs();
      if (prefs.mode !== 'double') clearPending();
    }

    // ---- hint store ------------------------------------------------------
    var hint = { visible: false, rect: null, windowMs: 0 };
    var hintListeners = new Set();

    function emitHint() {
      hintListeners.forEach(function (fn) {
        try { fn(); } catch (error) { /* component already gone */ }
      });
    }
    function subscribeHint(fn) {
      hintListeners.add(fn);
      return function () { hintListeners.delete(fn); };
    }
    function hideHint() {
      if (!hint.visible) return;
      hint = { visible: false, rect: null, windowMs: 0 };
      emitHint();
    }
    function showHint(card, windowMs) {
      var rect = null;
      try {
        rect = card && typeof card.getBoundingClientRect === 'function' ? card.getBoundingClientRect() : null;
      } catch (error) {
        rect = null;
      }
      hint = {
        visible: true,
        windowMs: windowMs,
        rect: rect === null ? null : { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      };
      emitHint();
    }

    // ---- pending double-Enter state -------------------------------------
    var pendingAt = 0;
    var pendingTimer = null;

    function clearPendingTimer() {
      if (pendingTimer !== null) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
      }
    }
    function clearPending() {
      pendingAt = 0;
      clearPendingTimer();
      hideHint();
    }
    function armPendingTimeout(windowMs) {
      clearPendingTimer();
      pendingTimer = setTimeout(function () {
        pendingTimer = null;
        pendingAt = 0;
        hideHint();
      }, windowMs);
    }

    // ---- composer DOM helpers -------------------------------------------
    function isEditableInput(input) {
      try {
        return input.getAttribute('contenteditable') === 'true';
      } catch (error) {
        return false;
      }
    }
    function composerFor(target) {
      if (!target || typeof target.closest !== 'function') return null;
      var input = null;
      try { input = target.closest(COMPOSER_INPUT); } catch (error) { input = null; }
      if (!input) return null;
      if (!isEditableInput(input)) return null;
      // Never act during IME composition: Enter there commits the candidate.
      if (input.hasAttribute('data-composer-composing')) return null;
      var card = null;
      try { card = input.closest(COMPOSER_CARD); } catch (error) { card = null; }
      return { input: input, card: card };
    }
    function triggerMenuOpen() {
      try {
        return typeof document !== 'undefined' && document.querySelector !== undefined && document.querySelector(TRIGGER_MENU) !== null;
      } catch (error) {
        return false;
      }
    }
    function isPlainEnter(event) {
      return event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
    }
    function isComposingKey(event) {
      return event.isComposing === true || event.keyCode === 229;
    }
    function isModifierKey(event) {
      return event.key === 'Shift' || event.key === 'Control' || event.key === 'Alt' || event.key === 'Meta';
    }
    function sendButtonReady(card) {
      if (!card || typeof card.querySelector !== 'function') return true;
      try {
        var button = card.querySelector('button[aria-busy]');
        if (button) return button.disabled !== true;
      } catch (error) { /* fall through */ }
      return true;
    }

    // Insert a line break by replaying the host's own Shift+Enter gesture on the
    // editor root. Lexical's keydown handler reads `key`/`shiftKey` and runs the
    // same INSERT_LINE_BREAK command as a real Shift+Enter.
    function insertLineBreak(input) {
      var event = null;
      try {
        event = new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
          composed: true,
        });
      } catch (error) {
        event = null;
      }
      if (event === null) {
        try {
          event = document.createEvent('KeyboardEvent');
          event.initKeyboardEvent !== undefined
            ? event.initKeyboardEvent('keydown', true, true, window, 'Enter', 0, '', false, 'Enter')
            : event.initEvent('keydown', true, true);
          Object.defineProperty(event, 'shiftKey', { value: true });
        } catch (error) {
          return false;
        }
      }
      try {
        input.dispatchEvent(event);
        return true;
      } catch (error) {
        return false;
      }
    }

    // ---- keydown handling ------------------------------------------------
    function onKeyDown(event) {
      if (!event) return;
      // Synthetic events (including the Shift+Enter we dispatch ourselves) are
      // not user input and must never be intercepted again.
      if (event.isTrusted === false) return;
      if (event.defaultPrevented === true) return;

      var settings = getPrefs();
      var composer = composerFor(event.target);

      if (composer === null) {
        if (pendingAt !== 0) clearPending();
        return;
      }
      if (!isPlainEnter(event)) {
        // Any other key (modifier-only excluded) cancels a pending first Enter.
        if (!isModifierKey(event)) clearPending();
        return;
      }
      if (settings.mode === 'off') {
        if (pendingAt !== 0) clearPending();
        return;
      }
      if (isComposingKey(event)) return;
      if (triggerMenuOpen()) return;

      if (settings.mode === 'newline') {
        event.preventDefault();
        event.stopImmediatePropagation();
        insertLineBreak(composer.input);
        return;
      }

      // mode === 'double'
      var now = Date.now();
      if (pendingAt !== 0 && now - pendingAt <= settings.doubleWindowMs && event.repeat !== true) {
        clearPending();
        // Fall through: let the host keymap see this Enter and send the message.
        return;
      }
      if (event.repeat === true) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      pendingAt = now;
      armPendingTimeout(settings.doubleWindowMs);
      if (settings.showHint && sendButtonReady(composer.card)) showHint(composer.card, settings.doubleWindowMs);
      event.preventDefault();
      event.stopImmediatePropagation();
    }

    function onDocumentPointerDown() {
      if (pendingAt !== 0) clearPending();
    }
    function onDocumentFocusOut(event) {
      if (pendingAt === 0) return;
      var composer = composerFor(event.target);
      if (composer === null) return;
      var next = event.relatedTarget;
      if (next && typeof next.closest === 'function') {
        try {
          if (next.closest(COMPOSER_INPUT) !== null) return;
        } catch (error) { /* fall through and clear */ }
      }
      clearPending();
    }
    function onDocumentEdit() {
      if (pendingAt !== 0) clearPending();
    }
    function onWindowBlur() {
      if (pendingAt !== 0) clearPending();
    }
    function onWindowResize() {
      hideHint();
    }
    function onStorageEvent(event) {
      if (event && event.key !== null && event.key !== STORAGE_KEY) return;
      reloadPrefs();
    }

    // ---- React helpers ---------------------------------------------------
    function useSubscribe(subscribe) {
      var state = React.useState(0);
      var bump = state[1];
      React.useEffect(function () {
        var off = subscribe(function () { bump(function (value) { return value + 1; }); });
        return function () { off(); };
      }, []);
      return state[0];
    }

    // ---- hint component (shell.overlay) ----------------------------------
    function EnterSendHint() {
      useSubscribe(subscribeHint);
      useSubscribe(subscribePrefs);
      var settings = getPrefs();
      if (!hint.visible || settings.mode !== 'double' || !settings.showHint) return null;
      var style = { position: 'fixed', zIndex: 1400, pointerEvents: 'none' };
      if (hint.rect !== null) {
        style.left = (hint.rect.left + hint.rect.width / 2) + 'px';
        style.top = Math.max(8, hint.rect.top - 10) + 'px';
        style.transform = 'translate(-50%, -100%)';
      } else {
        style.left = '50%';
        style.bottom = '160px';
        style.transform = 'translateX(-50%)';
      }
      return h('div', { className: 'esg-hint', style: style, role: 'status', 'aria-live': 'polite' },
        h('span', { className: 'esg-hint-keys', 'aria-hidden': 'true' },
          h('kbd', { className: 'esg-kbd' }, 'Enter'),
          h('span', { className: 'esg-hint-plus' }, '+'),
          h('kbd', { className: 'esg-kbd' }, 'Enter')),
        h('span', { className: 'esg-hint-text' }, t('hint.double')),
        h('span', { className: 'esg-hint-bar', style: { animationDuration: (hint.windowMs || DEFAULT_PREFS.doubleWindowMs) + 'ms' } }));
    }

    // ---- settings components (plugins.bundle.config) --------------------
    function Field(props) {
      return h('div', { className: 'esg-field' },
        h('div', { className: 'esg-field-head' },
          h('span', { className: 'esg-field-label' }, props.label),
          props.children),
        props.hint ? h('p', { className: 'esg-field-hint' }, props.hint) : null);
    }

    function ModeRow(props) {
      var active = props.active === true;
      return h('button', {
        type: 'button',
        role: 'radio',
        'aria-checked': active ? 'true' : 'false',
        className: 'esg-mode' + (active ? ' esg-mode-on' : ''),
        onClick: props.onSelect,
      },
      h('span', { className: 'esg-mode-radio', 'aria-hidden': 'true' }),
      h('span', { className: 'esg-mode-body' },
        h('span', { className: 'esg-mode-label' }, props.label),
        h('span', { className: 'esg-mode-desc' }, props.desc)));
    }

    function SettingsCard(ownerProps) {
      if (ownerProps && ownerProps.view === 'summary') return null;
      useSubscribe(subscribePrefs);
      var settings = getPrefs();
      var seconds = (settings.doubleWindowMs / 1000).toFixed(1) + 's';
      function selectMode(mode) {
        updatePrefs({ mode: mode });
      }
      return h('div', { className: 'esg-card' },
        h('div', { className: 'esg-card-head' },
          h('div', { className: 'esg-card-title' }, t('settings.title')),
          h('div', { className: 'esg-card-desc' }, t('settings.desc'))),
        h('div', { className: 'esg-card-body' },
          h(Field, { label: t('settings.mode'), hint: t('settings.modeHint') },
            h('div', { className: 'esg-modes', role: 'radiogroup', 'aria-label': t('settings.mode') },
              h(ModeRow, {
                active: settings.mode === 'off',
                label: t('mode.off'),
                desc: t('mode.offDesc'),
                onSelect: function () { selectMode('off'); },
              }),
              h(ModeRow, {
                active: settings.mode === 'newline',
                label: t('mode.newline'),
                desc: t('mode.newlineDesc'),
                onSelect: function () { selectMode('newline'); },
              }),
              h(ModeRow, {
                active: settings.mode === 'double',
                label: t('mode.double'),
                desc: t('mode.doubleDesc'),
                onSelect: function () { selectMode('double'); },
              }))),
          settings.mode === 'double' ? h(Field, {
            label: t('settings.window'),
            hint: t('settings.windowHint'),
          }, h('div', { className: 'esg-range-row' },
            h('input', {
              type: 'range',
              min: String(WINDOW_MIN),
              max: String(WINDOW_MAX),
              step: '100',
              value: String(settings.doubleWindowMs),
              'aria-label': t('settings.window'),
              onChange: function (event) { updatePrefs({ doubleWindowMs: Number(event.target.value) }); },
            }),
            h('span', { className: 'esg-range-val' }, seconds))) : null,
          settings.mode === 'double' ? h(Field, {
            label: t('settings.hint'),
            hint: t('settings.hintHint'),
          }, h('button', {
            type: 'button',
            role: 'switch',
            'aria-checked': settings.showHint ? 'true' : 'false',
            'aria-label': t('settings.hint'),
            className: 'esg-switch' + (settings.showHint ? ' esg-switch-on' : ''),
            onClick: function () { updatePrefs({ showHint: !settings.showHint }); },
          }, h('span', { className: 'esg-switch-knob', 'aria-hidden': 'true' }))) : null,
          h('p', { className: 'esg-note' }, t('settings.note'))));
    }

    // ---- styles ----------------------------------------------------------
    var STYLES = [
      '.esg-hint{display:flex;align-items:center;gap:8px;max-width:min(420px,80vw);padding:7px 12px 9px;border-radius:14px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);font-size:12px;line-height:1.4;box-shadow:0 10px 28px rgba(0,0,0,.22);overflow:hidden;animation:esg-fade-in .12s ease-out}',
      '.esg-hint-keys{display:inline-flex;align-items:center;gap:3px;flex:none}',
      '.esg-kbd{display:inline-block;padding:1px 5px;border-radius:5px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:11px;font-weight:600;line-height:1.5;white-space:nowrap}',
      '.esg-hint-plus{color:var(--dsw-alias-label-tertiary);font-size:11px}',
      '.esg-hint-text{color:var(--dsw-alias-label-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.esg-hint-bar{position:absolute;left:0;right:0;bottom:0;height:2px;transform-origin:left center;background:var(--dsw-alias-brand-primary);opacity:.75;animation-name:esg-countdown;animation-timing-function:linear;animation-fill-mode:forwards}',
      '@keyframes esg-countdown{from{transform:scaleX(1)}to{transform:scaleX(0)}}',
      '@keyframes esg-fade-in{from{opacity:0;transform:translateY(3px)}to{opacity:1}}',
      '.esg-card{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-3);border-radius:12px;padding:4px 16px 12px}',
      '.esg-card-head{padding:12px 0 4px}',
      '.esg-card-title{color:var(--dsw-alias-label-primary);font-size:15px;font-weight:600;line-height:1.4}',
      '.esg-card-desc{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:1.5;margin-top:2px}',
      '.esg-card-body{display:flex;flex-direction:column}',
      '.esg-field{padding:12px 0;border-top:1px solid var(--dsw-alias-border-l2);display:flex;flex-direction:column;gap:6px}',
      '.esg-field-head{display:flex;align-items:center;gap:10px;min-width:0}',
      '.esg-field-label{flex:1;min-width:0;color:var(--dsw-alias-label-primary);font-size:13px;font-weight:500;line-height:1.5}',
      '.esg-field-hint{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:1.5}',
      '.esg-modes{display:flex;flex-direction:column;gap:6px;padding-top:2px}',
      '.esg-mode{appearance:none;display:flex;align-items:flex-start;gap:9px;width:100%;text-align:left;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;padding:8px 10px;background:transparent;color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:12px;line-height:1.5;cursor:pointer}',
      '.esg-mode:hover{border-color:var(--dsw-alias-label-dimmed);color:var(--dsw-alias-label-primary)}',
      '.esg-mode-on{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary)}',
      '.esg-mode-radio{flex:none;width:13px;height:13px;margin-top:2px;border-radius:50%;border:1px solid var(--dsw-alias-border-l2);box-sizing:border-box}',
      '.esg-mode-on .esg-mode-radio{border:4px solid var(--dsw-alias-brand-primary)}',
      '.esg-mode-body{display:flex;flex-direction:column;min-width:0}',
      '.esg-mode-label{color:inherit;font-weight:600}',
      '.esg-mode-desc{color:var(--dsw-alias-label-tertiary);font-size:11px}',
      '.esg-range-row{display:flex;align-items:center;gap:10px}',
      '.esg-range-row input{flex:1;margin:0}',
      '.esg-range-val{min-width:36px;text-align:right;color:var(--dsw-alias-label-primary);font-size:12px;font-variant-numeric:tabular-nums}',
      '.esg-switch{position:relative;appearance:none;flex:none;width:36px;height:20px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-module-platform);cursor:pointer;transition:background .15s,border-color .15s;padding:0}',
      '.esg-switch-on{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}',
      '.esg-switch-knob{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;transition:transform .15s;display:block}',
      '.esg-switch-on .esg-switch-knob{transform:translateX(16px)}',
      '.esg-note{margin:10px 0 0;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:1.5}',
    ].join('\n');

    var styleTag = null;
    function installStyles() {
      if (typeof document === 'undefined' || document.head === undefined) return null;
      if (styleTag !== null) return styleTag;
      styleTag = document.createElement('style');
      styleTag.dataset.plugin = PKG_NAME;
      styleTag.textContent = STYLES;
      document.head.appendChild(styleTag);
      return styleTag;
    }

    // ---- plugin entry ----------------------------------------------------
    function apply(ctx) {
      var tag = installStyles();
      if (tag !== null) {
        ctx.effect(function () {
          return function () {
            if (tag.parentNode) tag.parentNode.removeChild(tag);
            if (styleTag === tag) styleTag = null;
          };
        }, PKG_NAME + ': styles');
      }

      ctx.effect(function () {
        document.addEventListener('keydown', onKeyDown, true);
        document.addEventListener('pointerdown', onDocumentPointerDown, true);
        document.addEventListener('focusout', onDocumentFocusOut, true);
        document.addEventListener('beforeinput', onDocumentEdit, true);
        document.addEventListener('input', onDocumentEdit, true);
        window.addEventListener('blur', onWindowBlur);
        window.addEventListener('resize', onWindowResize);
        window.addEventListener('storage', onStorageEvent);
        return function () {
          document.removeEventListener('keydown', onKeyDown, true);
          document.removeEventListener('pointerdown', onDocumentPointerDown, true);
          document.removeEventListener('focusout', onDocumentFocusOut, true);
          document.removeEventListener('beforeinput', onDocumentEdit, true);
          document.removeEventListener('input', onDocumentEdit, true);
          window.removeEventListener('blur', onWindowBlur);
          window.removeEventListener('resize', onWindowResize);
          window.removeEventListener('storage', onStorageEvent);
          clearPending();
        };
      }, PKG_NAME + ': key listeners');

      try {
        window.__dshEnterSendGuard = {
          version: VERSION,
          getPrefs: getPrefs,
          updatePrefs: updatePrefs,
          __test: {
            DEFAULT_PREFS: DEFAULT_PREFS,
            MODES: MODES,
            WINDOW_MIN: WINDOW_MIN,
            WINDOW_MAX: WINDOW_MAX,
            normalizePrefs: normalizePrefs,
            composerFor: composerFor,
            insertLineBreak: insertLineBreak,
            onKeyDown: onKeyDown,
            state: function () {
              return { pendingAt: pendingAt, hintVisible: hint.visible, hintRect: hint.rect };
            },
            clearPending: clearPending,
            hideHint: hideHint,
          },
        };
      } catch (error) { /* non-browser context */ }

      var slots = null;
      try {
        slots = (typeof ctx.get === 'function') ? ctx.get('slots') : null;
      } catch (error) { /* not provided */ }
      if (!slots) slots = ctx.slots;
      if (!slots) return;

      slots.inject('shell.overlay', function () {
        return slots.register({ name: 'shell.overlay', id: 'enter-send-guard.hint', order: 30 }, EnterSendHint);
      });
      slots.inject('plugins.bundle.config', function () {
        return slots.register({ name: 'plugins.bundle.config', key: PKG_NAME }, SettingsCard);
      });
    }

    exports.apply = apply;
    exports.inject = ['slots'];
    return module.exports;
  },
});

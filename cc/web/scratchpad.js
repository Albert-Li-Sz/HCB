// Run the installed Hydro Scratchpad editor and toolbar in an opaque, network-free
// frame. The Hydro site store (including its local draft cache) is never started.
import { createElement as h, Fragment } from 'react'
import { createRoot } from 'react-dom/client'
import { Provider } from 'react-redux'
import { createStore } from 'redux'
import Editor from '@hydrooj/ui-default/components/scratchpad/ScratchpadEditorContainer'
import { post } from './scratchpad-adapter'
import { Pretest } from './pretest'
import './pretest.css'

function start({ problem, languages, lang, code, pending, position, test, result }) {
  window.initialPosition = position
  window.LANGS = Object.fromEntries(languages.map((v) => [v.key, v]))
  window.UiContext = {
    pdoc: { pid: problem, config: { langs: Object.keys(window.LANGS), type: 'default' } },
    canViewRecord: true,
  }
  window.UserContext = { codeFontFamily: 'SFMono-Regular, Consolas, "Liberation Mono", monospace' }
  // Hydro resolves its available language list at module initialization.
  const Toolbar = require('@hydrooj/ui-default/components/scratchpad/ScratchpadToolbarContainer').default
  const initial = {
    editor: { code, lang },
    pretest: { ...test, ...result },
    ui: { settings: { config: {} }, pretest: { visible: test.visible }, records: {}, isPosting: pending },
  }
  const store = createStore((state = initial, { type, payload }) => {
    if (type === 'SCRATCHPAD_EDITOR_UPDATE_CODE')
      return { ...state, editor: { ...state.editor, code: payload } }
    if (type === 'SCRATCHPAD_EDITOR_SET_LANG' && Object.hasOwn(window.LANGS, payload))
      return { ...state, editor: { ...state.editor, lang: payload } }
    if (type === 'SCRATCHPAD_POST_SUBMIT') return { ...state, ui: { ...state.ui, isPosting: true } }
    if (type === 'CC_RESULT' || type === 'CC_INPUT')
      return { ...state, pretest: { ...state.pretest, ...payload } }
    if (type === 'SCRATCHPAD_POST_PRETEST' ||
        (type === 'SCRATCHPAD_UI_TOGGLE_VISIBILITY' && payload.uiElement === 'pretest')) {
      const visible = type === 'SCRATCHPAD_POST_PRETEST' || !state.ui.pretest.visible
      return { ...state, ui: { ...state.ui, pretest: { visible } } }
    }
    return state
  })
  const dispatch = store.dispatch
  store.dispatch = (action) => {
    const result = dispatch(action)
    if (action.type === 'SCRATCHPAD_EDITOR_UPDATE_CODE') post('code', action.payload)
    if (action.type === 'SCRATCHPAD_EDITOR_SET_LANG') post('language', action.payload)
    if (action.type === 'SCRATCHPAD_UI_TOGGLE_VISIBILITY' && action.payload.uiElement === 'records')
      post('history')
    if (action.type === 'CC_INPUT') post('test-input', action.payload)
    if (action.type === 'SCRATCHPAD_UI_TOGGLE_VISIBILITY' || action.type === 'SCRATCHPAD_POST_PRETEST')
      post('test-panel', store.getState().ui.pretest.visible)
    return result
  }
  const root = createRoot(document.getElementById('scratchpad'))
  root.render(h(Provider, { store }, h(Fragment, null, h(Toolbar), h(Editor), h(Pretest))))
  const receive = (e) => {
    if (e.source !== parent || e.data?.generation !== window.ccGeneration) return
    if (e.data?.testResult) dispatch({ type: 'CC_RESULT', payload: e.data.testResult })
    if (typeof e.data?.sampleInput === 'string') {
      dispatch({ type: 'CC_INPUT', payload: { input: e.data.sampleInput } })
      if (!store.getState().ui.pretest.visible)
        store.dispatch({ type: 'SCRATCHPAD_UI_TOGGLE_VISIBILITY', payload: { uiElement: 'pretest' } })
    }
  }
  window.addEventListener('message', receive)
  return () => {
    window.removeEventListener('message', receive)
    // Hydro disposes Monaco, its model, the undo stack and completion providers.
    root.unmount()
    window.editor = undefined
  }
}

function installShortcuts() {
  const shortcuts = { 'alt+r': 'alt+r', 'alt+p': 'alt+p', 'alt+q': 'alt+q' }
  document.addEventListener(
    'keydown',
    (e) => {
      if ((e.ctrlKey || e.metaKey) && ['PageUp', 'PageDown'].includes(e.key)) {
        e.preventDefault()
        e.stopPropagation()
        post('move', e.key === 'PageUp' ? -1 : 1)
        return
      }
      if (e.isComposing || e.ctrlKey || e.metaKey || e.shiftKey) return
      const key = (e.altKey ? 'alt+' : '') + e.code.replace(/^Key/, '').toLowerCase()
      const target =
        key === (window.ccKeys?.run || 'f9')
          ? 'f9'
          : key === (window.ccKeys?.submit || 'f10')
            ? 'f10'
            : Object.hasOwn(shortcuts, key)
              ? shortcuts[key]
              : null
      if (!target) return
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) document.querySelector('[data-global-hotkey="' + target + '"].enabled')?.click()
    },
    true,
  )
  document.addEventListener('click', (e) => {
    if (e.target.closest('[name="problem-sidebar__quit-scratchpad"]')) post('read')
  })
  for (const event of ['drop', 'dragover'])
    document.addEventListener(
      event,
      (e) => {
        e.preventDefault()
        e.stopPropagation()
      },
      true,
    )
}

let closeEditor
function init(e) {
  if (e.source !== parent || !e.data?.editor || !Number.isSafeInteger(e.data.generation) ||
      e.data.generation <= (window.ccGeneration || 0)) return
  closeEditor?.()
  window.ccGeneration = e.data.generation
  closeEditor = start(e.data.editor)
}
installShortcuts()
window.addEventListener('message', init)
window.addEventListener('pagehide', () => closeEditor?.(), { once: true })
post('init')

// No shell bridge or contest credentials in these WebViews. Grant just the selected
// Hydro origin and keep navigation inside the page needed by the current operation.
export type Panel = 'board' | 'approval' | 'capture'
export const panelNames = { board: '比赛榜单', approval: '确认参赛账号', capture: '本机共享' }
export function permittedPaths(base: string, panel: Panel) {
  const path = '/' + base.split('/').slice(3).join('/')
  if (panel === 'board') return [path + '/cc-board']
  if (panel === 'capture') return [path + '/cc-camera']
  return [path + '/cc', path.slice(0, path.lastIndexOf('/contest/')) + '/login', '/login']
}
export const originOf = (url: string) => url.split('/').slice(0, 3).join('/')
export function guardFor(base: string, panel: Panel) {
  const paths = JSON.stringify(permittedPaths(base, panel))
  return `(() => {
    const paths = ${paths};
    const permitted = (raw) => {
      try {
        const url = new URL(raw, location.href);
        return url.origin === location.origin && paths.includes(url.pathname);
      } catch { return false }
    };
    if (!permitted(location.href)) {
      window.stop();
      window.nsh?.postMessage('blocked');
      return;
    }
    window.open = () => null;
    // NSH media grants apply to the application. Remote board and login
    // documents never need device input.
    if (!${panel === 'capture'} && navigator.mediaDevices) {
      for (const name of ['getUserMedia', 'getDisplayMedia', 'enumerateDevices']) {
        Object.defineProperty(navigator.mediaDevices, name, {value: undefined})
      }
    }
    const checkLink = e => {
      const a = e.target.closest?.('a');
      if (!a) return;
      if (!permitted(a.href) || a.target || a.hasAttribute('download') || e.ctrlKey || e.metaKey || e.shiftKey) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    addEventListener('click', checkLink, true);
    addEventListener('auxclick', checkLink, true);
    addEventListener('submit', e => {
      if (!permitted(e.target.action) || e.target.target) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },true);
    addEventListener('dragover', e => e.preventDefault());
    addEventListener('drop', e => e.preventDefault());
    const trim = () => {
      const style=document.createElement('style');
      style.textContent='nav.nav,nav.nav--shadow,.nav--placeholder,.header--mobile,.footer,.slideout-overlay,.outer-loader-container,.loader-container{display:none!important} html,body{padding-top:0!important}';
      document.head?.appendChild(style);
      document.querySelectorAll('nav.nav,nav.nav--shadow,.nav--placeholder,.header--mobile,.footer').forEach(n=>n.remove());
      if (${panel === 'approval'}) {
        for (const a of document.querySelectorAll('a')) {
          if (!permitted(a.href)) a.remove()
        }
      }
    };
    if (document.readyState==='loading') addEventListener('DOMContentLoaded',trim,{once:true});
    else trim();
  })()`
}

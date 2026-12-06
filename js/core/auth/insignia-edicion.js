import { auth } from '../firebase/firebase.js?v=tintin-20261017-domain-cutover-1';
import { subscribeAuthState } from './coordinador-sesion.js?v=tintin-20261022-avatar-inicial-1';
import { SUPER_ADMIN, getUserRole } from './roles.js?v=tintin-20261017-domain-cutover-1';


const BADGE_Z = 1250;
const tracked = new Map();
let authorized = false;
let domObserver = null;
let syncScheduled = false;
let globalListenersBound = false;
let editsInPage = false;

function injectStyles() {
  if (document.getElementById('tt-edit-badge-style')) return;
  const style = document.createElement('style');
  style.id = 'tt-edit-badge-style';
  style.textContent = [
    `.tt-edit-badge{position:fixed;z-index:${BADGE_Z};width:34px;height:34px;`,
    'border-radius:50%;background:#fff;border:1.5px solid #f0b9cf;color:#b84c72;',
    'display:flex;align-items:center;justify-content:center;font-size:15px;line-height:1;',
    'box-shadow:0 4px 14px rgba(184,76,114,.28);cursor:pointer;text-decoration:none;',
    'opacity:0;transform:scale(.85);transition:opacity .18s ease,transform .18s ease,background .18s ease;',
    'pointer-events:none}',
    '.tt-edit-badge[hidden]{display:none}',
    '.tt-edit-badge:hover{background:#fce4ec}',
    '.tt-edit-badge.tt-edit-badge-on,.tt-edit-badge:focus-visible{opacity:1;transform:scale(1);pointer-events:auto}',
    '.tt-edit-badge:focus-visible{outline:2px solid var(--color-text-primary,#222);outline-offset:2px}',
    '@media (hover:none){.tt-edit-badge.tt-edit-badge-in-view{opacity:1;transform:scale(1);pointer-events:auto}}',
    '@media (prefers-reduced-motion:reduce){.tt-edit-badge{transition:none}}'
  ].join('');
  document.head.appendChild(style);
}

function syncPositions() {
  tracked.forEach((badge, element) => {
    if (!element.isConnected) {
      badge.remove();
      tracked.delete(element);
      return;
    }
    const rect = element.getBoundingClientRect();
    badge.hidden = !rect.width || !rect.height;
    const inView = !badge.hidden && rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < window.innerWidth;
    badge.classList.toggle('tt-edit-badge-in-view', inView);
    if (!inView) return;
    badge.style.top = `${Math.max(10, Math.min(window.innerHeight - 44, rect.top + 10))}px`;
    badge.style.left = `${Math.max(10, Math.min(window.innerWidth - 44, rect.right - 44))}px`;
  });
}

function requestSync() {
  if (syncScheduled) return;
  syncScheduled = true;
  requestAnimationFrame(() => {
    syncScheduled = false;
    syncPositions();
  });
}

function createBadge(element) {
  const page = element.dataset.ttEditable;
  const section = element.dataset.ttSection || '';
  if (!page) return null;
  const badge = document.createElement('a');
  badge.className = 'tt-edit-badge';
  // Super Admin edita sobre la página real (modo edición); el resto de roles
  // conserva el acceso previo al panel.
  badge.href = editsInPage
    ? `${location.pathname}?ttEdit=1&ttSection=${encodeURIComponent(section)}`
    : `admin.html?tab=contenido&page=${encodeURIComponent(page)}&section=${encodeURIComponent(section)}`;
  badge.title = editsInPage ? 'Editar esta sección en la página' : 'Editar esta sección en Super Admin';
  badge.setAttribute('aria-label', 'Editar esta sección');
  badge.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 114 4L7.5 20.5 2 22l1.5-5.5z"/></svg>';
  badge.addEventListener('click', event => event.stopPropagation());
  badge.addEventListener('focus', () => {
    if (!badge.matches(':focus-visible') || badge.classList.contains('tt-edit-badge-in-view')) return;
    element.scrollIntoView({ block: 'center', behavior: 'instant' });
    syncPositions();
  });
  element.addEventListener('mouseenter', () => badge.classList.add('tt-edit-badge-on'));
  element.addEventListener('mouseleave', () => badge.classList.remove('tt-edit-badge-on'));
  element.addEventListener('focusin', () => badge.classList.add('tt-edit-badge-on'));
  element.addEventListener('focusout', () => badge.classList.remove('tt-edit-badge-on'));
  document.body.appendChild(badge);
  return badge;
}

function placeBadges() {
  if (!authorized || !document.body) return;
  injectStyles();
  document.querySelectorAll('[data-tt-editable][data-tt-section]').forEach(element => {
    if (tracked.has(element)) return;
    const badge = createBadge(element);
    if (badge) tracked.set(element, badge);
  });
  requestSync();
}

function removeBadges() {
  tracked.forEach(badge => badge.remove());
  tracked.clear();
}

function bindGlobalListeners() {
  if (globalListenersBound) return;
  globalListenersBound = true;
  window.addEventListener('scroll', requestSync, { passive: true });
  window.addEventListener('resize', requestSync, { passive: true });
}

function startDomObserver() {
  if (domObserver || !document.body) return;
  domObserver = new MutationObserver(() => {
    placeBadges();
    requestSync();
  });
  domObserver.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-tt-editable', 'data-tt-section', 'hidden']
  });
}

async function canEditContent(user) {
  if (user.email === SUPER_ADMIN) return true;
  // Los visitantes no descargan la matriz de permisos del editor.
  const { EDITABLE_ROLES, loadRolePermissions, canDo } = await import('./permisos-roles.js?v=tintin-20261108-appcheck-fallo-1');
  const role = await getUserRole(user.uid, user.email);
  if (!EDITABLE_ROLES.includes(role)) return false;
  await loadRolePermissions();
  return (
    canDo(role, 'contenido', 'editarTextos') ||
    canDo(role, 'contenido', 'activarDesactivarSecciones') ||
    canDo(role, 'contenido', 'restaurar')
  );
}

function bootAuthorized() {
  authorized = true;
  bindGlobalListeners();
  startDomObserver();
  placeBadges();
}

let permissionEpoch = 0;
subscribeAuthState(async user => {
  const epoch = ++permissionEpoch;
  authorized = false;
  editsInPage = Boolean(user && !user.isAnonymous && user.email === SUPER_ADMIN);
  removeBadges();
  if (!user || user.isAnonymous) return;
  try {
    if (await canEditContent(user) && epoch === permissionEpoch) bootAuthorized();
  } catch (error) {
    console.warn('[edit-badge] no se pudo comprobar el permiso:', error);
  }
});

// Con ?ttEdit=1 el Super Admin entra al modo edición sobre la página real.
if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('ttEdit') === '1') {
  import('../store/modo-edicion-sitio.js?v=tintin-20261117-editorial-1').catch(error => {
    console.warn('[edit-mode] no se pudo cargar el modo edición:', error);
  });
}

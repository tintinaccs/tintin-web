// Comprueba infraestructura de Auth sin iniciar sesión, enviar credenciales ni
// atribuir a esta sonda una aceptación OAuth de usuario real.
import { setTimeout as delay } from 'node:timers/promises';

export async function inspectFirebaseAuthHelpers({
  authDomain, expectedAuthDomain, fetchImpl = fetch, timeoutMs = 15000, wait = delay,
}) {
  if (!/^[a-z0-9.-]+$/.test(authDomain || '') || authDomain !== expectedAuthDomain) {
    throw new Error('Firebase Auth usa un authDomain distinto al configurado para este host.');
  }
  const results = [];
  for (const helper of ['iframe', 'handler']) {
    const url = `https://${authDomain}/__/auth/${helper}`;
    let response;
    for (const backoff of [2000, 5000, 0]) {
      response = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      if (![502, 503, 504].includes(response.status) || backoff === 0) break;
      await response.body?.cancel();
      await wait(backoff);
    }
    const type = response.headers.get('content-type') || '';
    const body = await response.text();
    const marker = helper === 'iframe' ? 'fireauth.iframe.AuthRelay.initialize' : 'fireauth.oauthhelper.widget.initialize';
    if (response.status !== 200 || !type.includes('text/html') || !body.includes(marker)) {
      throw new Error(`Helper Firebase ${helper} no disponible en el authDomain efectivo (HTTP ${response.status}).`);
    }
    results.push({ helper, url, status: response.status, type });
  }
  return results;
}

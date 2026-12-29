const KEY = 'datapilot.invitation';

/**
 * Takes the token out of the address bar, so it stays in neither history nor a copied address.
 * It is kept for this tab only, to survive a reload while the person signs in.
 */
export function readInvitationToken(): string | null {
  const found = new URLSearchParams(window.location.hash.slice(1)).get('token');
  if (found) {
    sessionStorage.setItem(KEY, found);
    window.history.replaceState(
      window.history.state,
      '',
      window.location.pathname + window.location.search,
    );
  }
  return sessionStorage.getItem(KEY);
}

export const forgetInvitationToken = () => sessionStorage.removeItem(KEY);

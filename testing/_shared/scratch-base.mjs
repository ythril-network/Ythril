/**
 * Whether a script that writes to an instance may point at this base URL: only a loopback scratch instance, and never port 3210, the owner's
 * own instance on this machine, unless `allowed` names this exact base.
 *
 * What it prevents: a bench or a sweep that seeds spaces run by mistake against the owner's real instance, or against a remote one.
 * Answers the reason a base is refused, or null when it may be used.
 */
export const OWNER_INSTANCE_PORT = '3210';

export function unsafeBase(url, allowed) {
  if (allowed && allowed.replace(/\/$/, '') === url.replace(/\/$/, '')) return null;
  let u;
  try { u = new URL(url); } catch { return `${url} is not a URL`; }
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) {
    return `${url} is not loopback: this script writes to the instance, so it runs only against a scratch instance on this machine`;
  }
  if (u.port === OWNER_INSTANCE_PORT) {
    return `${url} is port ${OWNER_INSTANCE_PORT}, the owner's instance: boot a scratch instance, or name this base in the override to mean it`;
  }
  return null;
}

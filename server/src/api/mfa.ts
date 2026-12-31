/**
 * MFA management routes
 *
 * Route prefix: /api/mfa
 *
 * All routes require an admin PAT. When MFA is ALREADY enabled, `setup` (rotate)
 * and `disable` additionally require a current TOTP code (via requireAdminMfa) —
 * otherwise a stolen admin PAT could silently overwrite or remove the second
 * factor it is meant to be protected by. When MFA is not yet enabled,
 * requireAdminMfa is equivalent to requireAdmin (no code needed), so first-time
 * enrolment works without a code. Break-glass recovery when the authenticator is
 * lost is an operator action: remove `totpSecret` from secrets.json on disk.
 *
 * GET  /api/mfa/status          — { enabled: boolean, asked: boolean }
 * POST /api/mfa/setup           — generate & store secret; returns { secret, otpauth }
 * POST /api/mfa/verify          — verify a code without a state-changing side-effect ({ valid }); a wrong code is counted,
 *                                 and the sixth attempt in 15 minutes is 429 MFA_LOCKED (auth/code-attempts.ts)
 * DELETE /api/mfa               — disable MFA (removes secret from secrets.json); `409` when no admin token would be left that asks for none
 *                                 (`auth/instance-admin.ts` says who counts)
 */

import { Router } from 'express';
import { refusalOfParse } from '../util/log.js';
import { requireAdmin, requireAdminMfa } from '../auth/middleware.js';
import { authRateLimit, globalRateLimit, callerKeyOf } from '../rate-limit/middleware.js';
import { callerIsAskedForMfa } from '../auth/mfa-asked.js';
import { turningTheSecondFactorOffLeavesNoAdministrator } from '../auth/instance-admin.js';
import { listTokens } from '../auth/tokens.js';
import { enableMfa, disableMfa, isMfaEnabled } from '../auth/totp.js';
import { tryMfaCode } from '../auth/code-attempts.js';
import { sendMfaLocked } from './mfa-locked-answer.js';
import { getConfig } from '../config/loader.js';
import { z } from 'zod';

export const mfaRouter = Router();

export const VerifyBody = z.object({ code: z.string().min(4).max(8) });

// GET /api/mfa/status — `enabled`: the instance has a second factor; `asked`: THIS token will be asked for a code on an MFA-gated act (its own `mfa`
// setting weighed against the switch, `callerIsAskedForMfa`), which is what a dialog that says "you are asked for a code" must go by.
mfaRouter.get('/status', globalRateLimit, requireAdmin, (req, res) => {
  res.json({ enabled: isMfaEnabled(), asked: callerIsAskedForMfa(req.authToken as Parameters<typeof callerIsAskedForMfa>[0]) });
});

// POST /api/mfa/setup — generate and store a new TOTP secret.
// Rotating an already-enabled secret requires a current TOTP code (requireAdminMfa),
// so a stolen admin PAT cannot silently replace the second factor. Must confirm
// with a valid code from the new secret before it is considered active (handled
// client-side: show QR, ask user to enter code, then hit /verify).
mfaRouter.post('/setup', authRateLimit, requireAdminMfa, (_req, res) => {
  const cfg = getConfig();
  const issuer = 'Ythril';
  const account = cfg.instanceLabel || 'brain';
  const { secret, otpauth } = enableMfa(issuer, account);
  res.status(201).json({ secret, otpauth });
});

// POST /api/mfa/verify — verify a code (confirms enrollment; also usable as a
// health-check / "test your authenticator" call).
mfaRouter.post('/verify', authRateLimit, requireAdmin, (req, res) => {
  const parsed = VerifyBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json(refusalOfParse(parsed.error));
    return;
  }
  if (!isMfaEnabled()) {
    res.status(409).json({ error: 'MFA is not enabled' });
    return;
  }
  // Counted like every door that asks for a code (Q-694): five wrong codes lock the token, and this door answers the lock `429 MFA_LOCKED`.
  // A wrong, a replayed and a stale code all answer `{ valid: false }`.
  const attempt = tryMfaCode(parsed.data.code, { tokenId: callerKeyOf(req), req });
  if (!attempt.ok && attempt.reason === 'locked') {
    sendMfaLocked(res, attempt);
    return;
  }
  res.json({ valid: attempt.ok });
});

// DELETE /api/mfa — disable MFA. Requires a current TOTP code (requireAdminMfa)
// so a stolen admin PAT cannot turn the second factor off. If the authenticator
// is lost, recover by removing `totpSecret` from secrets.json on the host.
mfaRouter.delete('/', authRateLimit, requireAdminMfa, (_req, res) => {
  if (!isMfaEnabled()) {
    res.status(409).json({ error: 'MFA is not enabled' });
    return;
  }
  // Nothing is awaited between this question and the removal of the secret.
  if (turningTheSecondFactorOffLeavesNoAdministrator(listTokens())) {
    res.status(409).json({
      error: 'Cannot turn the second factor off while every admin token asks for one. Let one admin token not ask for it first.',
    });
    return;
  }
  disableMfa();
  res.status(204).end();
});

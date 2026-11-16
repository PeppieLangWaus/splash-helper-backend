import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { User } from '../models/User';
import { SetupLinkJwtPayload } from '../types';
import { requireEnv } from '../config/env';
import { rateLimit } from '../middleware/rateLimit';
import { requireAuth, KEEP_LOGGED_IN_EXPIRY } from '../middleware/auth';
import { EmailVerificationToken } from '../models/EmailVerificationToken';
import { PasswordResetToken } from '../models/PasswordResetToken';
import { generateToken, hashToken } from '../utils/secureToken';
import { sendVerificationEmail, sendEmailChangedNotice, sendPasswordResetEmail, sendPasswordChangedNotice } from '../services/email';
import { getClientIp } from '../utils/clientIp';

const router = Router();
const JWT_SECRET = requireEnv('JWT_SECRET');

/**
 * The setup-link secret is shared with the URL shortener (which verifies setup JWTs before
 * shortening). In production it must be set AND differ from JWT_SECRET — falling back to
 * JWT_SECRET would hand the shortener service the session-JWT signing key, letting it mint
 * arbitrary (including admin) session tokens. Dev keeps the convenient fallback.
 */
function resolveSetupLinkSecret(): string {
  if (process.env.NODE_ENV !== 'production') {
    return process.env.SETUP_LINK_SECRET ?? JWT_SECRET;
  }
  const secret = requireEnv('SETUP_LINK_SECRET');
  if (secret === JWT_SECRET) {
    throw new Error('SETUP_LINK_SECRET must differ from JWT_SECRET in production');
  }
  return secret;
}
const SETUP_LINK_SECRET = resolveSetupLinkSecret();
const SETUP_LINK_EXPIRY = (process.env.SETUP_LINK_EXPIRY ?? '24h') as `${number}${'s'|'m'|'h'|'d'}` | undefined;
const FRONTEND_URL = process.env.FRONTEND_URL ?? 'http://localhost:5173';
// Both optional: if either is unset (e.g. local dev without the shortener running),
// generateSetupLink() just returns the long URL instead of calling out.
const SHORTENER_API_URL = process.env.SHORTENER_API_URL;
const SHORTENER_API_KEY = process.env.SHORTENER_API_KEY;
const SHORTENER_TIMEOUT_MS = 2500;

// Same per-IP budget as resetPasswordTokenLimiter below — login is the other online
// password-guessing surface.
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10 });

/**
 * POST /auth/login
 * Body: { username: string; password: string; keepLoggedIn?: boolean }
 * Returns: { token: string }
 * keepLoggedIn issues a sliding 30-day token (see requireAuth) instead of a fixed 7-day one.
 */
router.post('/login', loginLimiter, async (req: Request, res: Response): Promise<void> => {
  const { username, password, keepLoggedIn } = req.body as { username?: unknown; password?: unknown; keepLoggedIn?: unknown };

  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    res.status(400).json({ error: 'username and password are required' });
    return;
  }

  const user = await User.findOne({ username });
  if (!user) {
    res.status(401).json({ error: 'Invalid credentials' });
    return;
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    res.status(401).json({ error: 'Invalid credentials' });
    return;
  }

  const keep = keepLoggedIn === true;
  const payload = { sub: user.username, isAdmin: user.isAdmin, communityEligible: user.communityEligible, tv: user.tokenVersion, ...(keep && { keep }) };
  const token = jwt.sign(payload, JWT_SECRET, { expiresIn: keep ? KEEP_LOGGED_IN_EXPIRY : '7d' });
  res.json({ token, username: user.username, isAdmin: user.isAdmin, communityEligible: user.communityEligible });
});

const setupTokenLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10 });

/**
 * POST /auth/setup/:setupToken
 * Body: { password: string }
 * Validates the signed setup JWT, sets the user's password, marks the link as used.
 */
router.post('/setup/:setupToken', setupTokenLimiter, async (req: Request, res: Response): Promise<void> => {
  const { setupToken } = req.params;
  const { password } = req.body as { password?: unknown };

  if (typeof password !== 'string' || password.length < 8) {
    res.status(400).json({ error: 'Password must be at least 8 characters' });
    return;
  }

  let payload: SetupLinkJwtPayload;
  try {
    payload = jwt.verify(setupToken, SETUP_LINK_SECRET) as SetupLinkJwtPayload;
  } catch {
    res.status(400).json({ error: 'Setup link is invalid or has expired' });
    return;
  }

  if (payload.purpose !== 'account-setup') {
    res.status(400).json({ error: 'Invalid setup token purpose' });
    return;
  }

  const user = await User.findOne({ username: payload.username });
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  if (user.setupLinkUsed) {
    res.status(400).json({ error: 'Setup link has already been used' });
    return;
  }

  const passwordHash = await bcrypt.hash(password, 12);
  user.passwordHash = passwordHash;
  user.setupLinkUsed = true;
  await user.save();

  const jwtPayload = { sub: user.username, isAdmin: user.isAdmin, communityEligible: user.communityEligible, tv: user.tokenVersion };
  const token = jwt.sign(jwtPayload, JWT_SECRET, { expiresIn: '7d' });
  res.json({ message: 'Account set up successfully', token, username: user.username, isAdmin: user.isAdmin, communityEligible: user.communityEligible });
});

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_VERIFICATION_EXPIRY_MS = 24 * 60 * 60 * 1000;

const emailChangeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  keyFn: (req) => req.user?.sub ?? getClientIp(req),
});

/**
 * POST /auth/email
 * Body: { email: string; currentPassword: string }
 * Attaches or replaces the caller's own email. Requires their current password as a second
 * factor, so a stolen JWT alone can't plant a backdoor recovery address. Always resets
 * emailVerifiedAt — even re-submitting the same address has to be re-verified — and sends a
 * fresh verification link. If a different, already-verified email is being replaced, also
 * notifies the old address, so a hijacker with temporary access can't quietly redirect recovery
 * without the real owner noticing.
 */
router.post('/email', requireAuth, emailChangeLimiter, async (req: Request, res: Response): Promise<void> => {
  const { email, currentPassword } = req.body as { email?: unknown; currentPassword?: unknown };

  if (typeof email !== 'string' || typeof currentPassword !== 'string' || !email || !currentPassword) {
    res.status(400).json({ error: 'email and currentPassword are required' });
    return;
  }

  const normalizedEmail = email.trim().toLowerCase();
  // shortcut: ReDoS guard, EMAIL_RE's two [^\s@]+ groups can both match '.', making worst-case
  // backtracking quadratic — bound the input length so that stays cheap. RFC 5321 max is 254.
  if (normalizedEmail.length > 254 || !EMAIL_RE.test(normalizedEmail)) {
    res.status(400).json({ error: 'Invalid email address' });
    return;
  }

  const user = await User.findOne({ username: req.user!.sub });
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  const valid = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!valid) {
    res.status(401).json({ error: 'Incorrect password' });
    return;
  }

  const previousVerifiedEmail = user.emailVerifiedAt ? user.email : undefined;

  user.email = normalizedEmail;
  user.emailVerifiedAt = undefined;
  try {
    await user.save();
  } catch (err) {
    if (err instanceof Error && 'code' in err && (err as { code?: number }).code === 11000) {
      res.status(409).json({ error: 'That email is already in use on another account' });
      return;
    }
    throw err;
  }

  await EmailVerificationToken.deleteMany({ userId: user._id });
  const { raw, hash } = generateToken();
  await EmailVerificationToken.create({
    userId: user._id,
    tokenHash: hash,
    expiresAt: new Date(Date.now() + EMAIL_VERIFICATION_EXPIRY_MS),
  });

  await sendVerificationEmail(normalizedEmail, `${FRONTEND_URL}/verify-email?token=${raw}`);
  if (previousVerifiedEmail && previousVerifiedEmail !== normalizedEmail) {
    await sendEmailChangedNotice(previousVerifiedEmail);
  }

  res.json({ email: user.email, emailVerifiedAt: null, message: 'Verification email sent.' });
});

const verifyEmailTokenLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10 });

/**
 * GET /auth/verify-email/:token
 * Public — the token itself is the credential. Single use, 24h expiry.
 */
router.get('/verify-email/:token', verifyEmailTokenLimiter, async (req: Request, res: Response): Promise<void> => {
  const { token } = req.params;
  const record = await EmailVerificationToken.findOne({ tokenHash: hashToken(token), expiresAt: { $gt: new Date() } });
  if (!record) {
    res.status(400).json({ error: 'Invalid or expired link' });
    return;
  }

  const user = await User.findById(record.userId);
  if (!user) {
    res.status(400).json({ error: 'Invalid or expired link' });
    return;
  }

  user.emailVerifiedAt = new Date();
  await user.save();
  await EmailVerificationToken.deleteOne({ _id: record._id });

  res.json({ message: 'Email verified.' });
});

const resendVerificationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 3,
  keyFn: (req) => req.user?.sub ?? getClientIp(req),
});

/**
 * POST /auth/resend-verification
 * Re-sends a verification link for the caller's already-attached, still-unverified email. No
 * currentPassword needed — nothing about the account changes, this only resends.
 */
router.post('/resend-verification', requireAuth, resendVerificationLimiter, async (req: Request, res: Response): Promise<void> => {
  const user = await User.findOne({ username: req.user!.sub });
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  if (!user.email) {
    res.status(400).json({ error: 'No email on file to verify' });
    return;
  }
  if (user.emailVerifiedAt) {
    res.status(400).json({ error: 'Email is already verified' });
    return;
  }

  await EmailVerificationToken.deleteMany({ userId: user._id });
  const { raw, hash } = generateToken();
  await EmailVerificationToken.create({
    userId: user._id,
    tokenHash: hash,
    expiresAt: new Date(Date.now() + EMAIL_VERIFICATION_EXPIRY_MS),
  });

  await sendVerificationEmail(user.email, `${FRONTEND_URL}/verify-email?token=${raw}`);
  res.json({ message: 'Verification email sent.' });
});

const PASSWORD_RESET_EXPIRY_MS = 30 * 60 * 1000;

const forgotPasswordIpLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10 });
const forgotPasswordEmailLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  keyFn: (req) => {
    const { email } = req.body as { email?: unknown };
    return typeof email === 'string' ? email.trim().toLowerCase() : 'unknown';
  },
});

/**
 * POST /auth/forgot-password
 * Body: { email: string }
 * Always responds with the same generic message regardless of whether the address is
 * registered or verified, to prevent account enumeration.
 */
router.post(
  '/forgot-password',
  forgotPasswordIpLimiter,
  forgotPasswordEmailLimiter,
  async (req: Request, res: Response): Promise<void> => {
    const { email } = req.body as { email?: unknown };
    const generic = { message: 'If that address is registered, a reset link has been sent.' };

    if (typeof email !== 'string' || !email) {
      res.json(generic);
      return;
    }

    const normalizedEmail = email.trim().toLowerCase();
    const user = await User.findOne({ email: normalizedEmail, emailVerifiedAt: { $ne: null } });
    if (user) {
      await PasswordResetToken.deleteMany({ userId: user._id });
      const { raw, hash } = generateToken();
      await PasswordResetToken.create({
        userId: user._id,
        tokenHash: hash,
        expiresAt: new Date(Date.now() + PASSWORD_RESET_EXPIRY_MS),
        requestedByAdmin: false,
      });
      await sendPasswordResetEmail(user.email!, `${FRONTEND_URL}/reset-password?token=${raw}`);
    }

    res.json(generic);
  },
);

const resetPasswordTokenLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10 });

/**
 * POST /auth/reset-password/:token
 * Body: { newPassword: string }
 * The only way to reset a password now, aside from an admin-triggered email (see
 * POST /admin/users/:username/send-reset-link) — replaces the sync-token route removed
 * earlier on this branch. Bumps tokenVersion (invalidating every existing session) and clears
 * every other outstanding reset token for the user as defense in depth.
 */
router.post('/reset-password/:token', resetPasswordTokenLimiter, async (req: Request, res: Response): Promise<void> => {
  const { token } = req.params;
  const { newPassword } = req.body as { newPassword?: unknown };

  if (typeof newPassword !== 'string' || newPassword.length < 8) {
    res.status(400).json({ error: 'Password must be at least 8 characters' });
    return;
  }

  const record = await PasswordResetToken.findOne({ tokenHash: hashToken(token), expiresAt: { $gt: new Date() } });
  if (!record) {
    res.status(400).json({ error: 'Invalid or expired link' });
    return;
  }

  const user = await User.findById(record.userId);
  if (!user) {
    res.status(400).json({ error: 'Invalid or expired link' });
    return;
  }

  user.passwordHash = await bcrypt.hash(newPassword, 12);
  user.tokenVersion += 1;
  await user.save();
  await PasswordResetToken.deleteMany({ userId: user._id });

  if (user.email && user.emailVerifiedAt) {
    await sendPasswordChangedNotice(user.email);
  }

  const jwtPayload = { sub: user.username, isAdmin: user.isAdmin, communityEligible: user.communityEligible, tv: user.tokenVersion };
  const jwtToken = jwt.sign(jwtPayload, JWT_SECRET, { expiresIn: '7d' });
  res.json({
    message: 'Password reset successfully',
    token: jwtToken,
    username: user.username,
    isAdmin: user.isAdmin,
    communityEligible: user.communityEligible,
  });
});

/**
 * Generates a signed setup link JWT for a given username, then tries to shrink it
 * via the Ardy Host URL shortener (splasher.help/setup?token=... -> link.ardy.host/<user>)
 * so it's actually usable pasted into a RuneLite chatbox. The shortener is a separate,
 * independently-deployed service — if it's unreachable, misconfigured, or simply not
 * set up (SHORTENER_API_URL/SHORTENER_API_KEY unset), this always falls back to the
 * long URL rather than letting a shortener outage block account setup.
 * Called internally by the WebSocket AUTH handler.
 */
export async function generateSetupLink(username: string): Promise<string> {
  const payload: SetupLinkJwtPayload = { purpose: 'account-setup', username };
  const token = jwt.sign(payload, SETUP_LINK_SECRET, { expiresIn: SETUP_LINK_EXPIRY ?? '24h' });
  const longUrl = `${FRONTEND_URL}/setup?token=${token}`;

  if (!SHORTENER_API_URL || !SHORTENER_API_KEY) {
    return longUrl;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SHORTENER_TIMEOUT_MS);
  try {
    const response = await fetch(SHORTENER_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': SHORTENER_API_KEY },
      body: JSON.stringify({ url: longUrl }),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`shortener responded ${response.status}`);
    }

    const data = (await response.json()) as { shortUrl?: string };
    if (!data.shortUrl) {
      throw new Error('shortener response missing shortUrl');
    }
    return data.shortUrl;
  } catch (err) {
    console.error('generateSetupLink: falling back to long URL, shortener call failed:', err);
    return longUrl;
  } finally {
    clearTimeout(timeout);
  }
}

export default router;

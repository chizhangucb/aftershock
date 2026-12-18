/**
 * Sent with every answer. The app is never shown in a frame, a browser never guesses a content type for a stored file, and
 * no address of the app, a signed file URL least of all, leaves in a Referer header.
 */
export const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "frame-ancestors 'none'",
};

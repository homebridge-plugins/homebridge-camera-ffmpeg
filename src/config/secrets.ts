/**
 * Finds the passwords people put in camera addresses, so that whatever shows or logs an address
 * can hide them: the plugin's log, which people share in public issues, and the settings page.
 *
 * Runs in the browser and in Node. Keep it free of Node and Homebridge imports.
 */

// The password in a URL's user info: rtsp://user:password@host. Like FFmpeg, take the
// last @ before the path as the end of the user info, so a password may contain @.
const URL_PASSWORD = /(\b[a-z][\w+.-]*:\/\/[^\s:/?#]*:)[^\s/?#]+@/gi
// Password-like query parameters some cameras use: ?user=admin&pwd=secret
const QUERY_PASSWORD = /([?&;](?:password|passwd|pwd|psw|pass|pw|loginpas|token|access_token|auth|api_?key)=)[^\s&;'"]+/gi

/** The text with each password in an address replaced by `mask`. */
export function hidePasswords(text: string, mask: string): string {
  return text.replace(URL_PASSWORD, `$1${mask}@`).replace(QUERY_PASSWORD, `$1${mask}`)
}

/**
 * What in a camera's settings names the person or the place rather than the camera: the rules the
 * catalogue's builder and the page's Share both follow, so what Share writes reads back into the
 * catalogue with nothing left out.
 */

// Query and path parameters that hold a user name or a password: they become placeholders.
export const USER_KEYS: ReadonlySet<string> = new Set(['user', 'username', 'usr', 'u', 'http-user', 'loginuse', 'account', 'login', 'uid'])
export const PASSWORD_KEYS: ReadonlySet<string> = new Set(['password', 'pwd', 'pass', 'passwd', 'psw', 'pw', 'p', 'http-password', 'loginpas', 'passcode'])
// Parameters that hold a token or a key a placeholder cannot stand for: the address is left out.
export const SECRET_KEYS: ReadonlySet<string> = new Set(['token', 'access_token', 'auth', 'authbasic', 'apikey', 'api_key', 'key', 'sid', 'session', 'sessionid', 'secret', 'signature', 'sig'])
// A value that says how to read the stream, not who reads it: digits, short words, lists.
export const PLAIN_VALUE = /^[\w.,:+[\]-]{0,24}$/
// A path part that looks like an opaque token, such as a recorder's stream id: letters of both
// cases and digits, and long.
export const TOKEN_PART = /^(?=[a-z\d]*\d)(?=[a-z\d]*[a-z])(?=[a-z\d]*[A-Z])[a-z\d]{16,}$/i
// …or one with a device's UUID in it.
export const UUID = /[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/i
// One key=value in an address's path or query. Some cameras write them in the path joined by _,
// as /user=admin_password=secret_channel=1_stream=0.sdp: a value ends where the next key starts.
export const PARAMETER = /([a-z][\w-]*)=([^&;?#/\s]*?)(?=_[a-z][\w-]*=|[&;?#/\s]|$)/gi

export const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/
export const MAC = /\b(?:[\da-f]{2}[:-]){5}[\da-f]{2}\b/i
export const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/

// Device inputs a template can keep: nothing in them names a machine.
export const PLAIN_DEVICE = /^(?:\/dev\/video\d+|\d+(?::\d+)?|default|hw:\d+(?:,\d+)?|:\d+(?:\.\d+)?(?:\+\d+,\d+)?|-|pipe:\d?)$/

/** The words Share writes in place of what names the person, as shared pages most often write them. */
export const SHARE_WORDS = { host: 'CAMERA-IP', username: 'USERNAME', password: 'PASSWORD', stream: 'STREAM-ID' } as const

/** Whether a part of an address's path is an id of the camera or its stream rather than a name of it. */
export function isStreamId(part: string): boolean {
  return part === SHARE_WORDS.stream || UUID.test(part) || /[\da-f]{12,}/i.test(part) || part.split(/[_.-]/).some(piece => TOKEN_PART.test(piece))
}

const COMMON_WORDS = /^(?:admin|administrator|name|user|username|password|passwd|pass|root|guest|camera|cameras|test|demo|default|none|null|true|false|localhost|onvif|homebridge|service|viewer|operator|supervisor)$/i
// Upper-case words such as PASSWORD or CAMERA_IP, addresses written with x, and <bracketed> words.
const UPPER_CASE_WORD = /^[A-Z_][A-Z_.:-]*$/
const WRITTEN_WITH_X = /^(?=.*x)[\dx.:]+$/i

/** Whether a value is a word anyone writes, such as admin or PASSWORD, rather than someone's own. */
export function isGeneric(value: string): boolean {
  return COMMON_WORDS.test(value) || UPPER_CASE_WORD.test(value) || WRITTEN_WITH_X.test(value) || /^(?:[<{[]|\*+$)/.test(value)
}

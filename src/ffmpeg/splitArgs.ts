/**
 * Splits a command line the user wrote, such as `source`, into FFmpeg arguments.
 *
 * In a file of its own, without imports, because the settings page splits sources in the browser
 * the same way the plugin does.
 */
export function splitArgs(commandLine?: string): Array<string> {
  return (commandLine ?? '').split(/\s+/).filter(arg => arg.length > 0)
}

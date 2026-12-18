import { useEffect, useRef } from 'preact/hooks'

/**
 * Whether the component is still on the page. An answer from the page's server that comes after
 * the user has moved on, such as BACK while signing in, is dropped instead of acted on.
 */
export function useMounted(): { readonly current: boolean } {
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  return mounted
}

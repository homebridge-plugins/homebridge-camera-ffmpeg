// Filters that need frames in GPU memory, which software decoding and encoding cannot give them.
const HARDWARE_FILTER = /hwupload|hwmap|hwdownload|_vaapi|_qsv|vpp_|_cuda|_npp|_opencl|_vulkan/

/**
 * The entries of videoFilter as written, without empty or blank ones, which FFmpeg takes for a
 * filter with no name and refuses. Each keeps its own spaces, which FFmpeg ignores around a filter.
 */
export function videoFilterEntries(videoFilter?: string): Array<string> {
  return (videoFilter ?? '').split(',').filter(filter => filter.trim().length > 0)
}

/** Whether an entry of videoFilter is 'none', spaces around it allowed. */
export function isNoneFilter(filter: string): boolean {
  return filter.trim() === 'none'
}

/**
 * The filters the user wrote in videoFilter, without 'none': what HomeKit's newer form leaves out
 * of live view and recordings, which pass the camera's video through. It imports nothing, so the
 * settings page can use it too.
 */
export function writtenVideoFilters(videoFilter?: string): string {
  return videoFilterEntries(videoFilter).filter(filter => !isNoneFilter(filter)).join(',')
}

/**
 * The user's videoFilter for a picture decoded and encoded in software, as for snapshots and
 * recordings: without 'none', and empty when it holds GPU filters, which would fail there.
 */
export function softwareVideoFilters(videoFilter?: string): string {
  const filters = writtenVideoFilters(videoFilter)
  return HARDWARE_FILTER.test(filters) ? '' : filters
}

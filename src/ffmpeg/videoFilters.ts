// Filters that need frames in GPU memory, which software decoding and encoding cannot give them.
const HARDWARE_FILTER = /hwupload|hwmap|hwdownload|_vaapi|_qsv|vpp_|_cuda|_npp|_opencl|_vulkan/

/**
 * The user's videoFilter for a picture decoded and encoded in software, as for snapshots and
 * recordings: without 'none', and empty when it holds GPU filters, which would fail there. It
 * imports nothing, so the settings page can use it too.
 */
export function softwareVideoFilters(videoFilter?: string): string {
  const filters = (videoFilter ?? '').split(',').filter(filter => filter.length > 0 && filter !== 'none').join(',')
  return HARDWARE_FILTER.test(filters) ? '' : filters
}

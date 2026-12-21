/**
 * The libav.js build the Browser decoder loads, from `public/vendor/libav/` (see
 * scripts/build-libav.sh). Only the decoder's Worker imports this, so the page itself carries no
 * trace of the decoder until a preview starts.
 */
export const LIBAV_NAME = 'libav-6.11.9.0.2-camera-ffmpeg'

/** Where the build is, from the Worker's own file in `assets/`. */
export const LIBAV_FOLDER = '../vendor/libav/'

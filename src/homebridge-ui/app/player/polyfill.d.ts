// The types of libavjs-webcodecs-polyfill are its TypeScript sources, which do not compile under
// this project's settings. These are the parts the decoder's Worker uses; tsconfig.json points
// the package's name here, and Vite still bundles the package itself.
export function load(options: { polyfill?: boolean, LibAV?: unknown, libavOptions?: unknown }): Promise<void>
export const VideoDecoder: unknown
export const EncodedVideoChunk: unknown
export const AudioDecoder: unknown
export const EncodedAudioChunk: unknown
export function createImageBitmap(image: unknown, options?: unknown): Promise<ImageBitmap>

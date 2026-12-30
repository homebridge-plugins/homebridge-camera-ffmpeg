/**
 * Configs the settings page must take without throwing and give back unchanged: what people have
 * written by hand over the years, what older and later versions leave behind, and plain mistakes.
 */
export function oddConfigs(): Record<string, unknown> {
  return {
    'no block at all': [],
    'two blocks': [{ platform: 'Camera-ffmpeg', cameras: [] }, { platform: 'Camera-ffmpeg', name: 'Second', cameras: [{ name: 'B' }] }],
    'a block without cameras': [{ platform: 'Camera-ffmpeg', name: 'Camera FFmpeg' }],
    'an empty camera list': [{ cameras: [], platform: 'Camera-ffmpeg' }],
    'unknown keys at every level': [{ zeta: 1, platform: 'Camera-ffmpeg', cameras: [{ beta: [1, { c: null }], name: 'A', videoConfig: { source: '-i x', alpha: { deep: true } }, mqtt: { extra: 'y' } }], alpha: 'z' }],
    'a child bridge': [{ name: 'Camera FFmpeg', cameras: [], _bridge: { username: '0E:11:22:33:44:55', port: 51999, name: '' }, platform: 'Camera-ffmpeg' }],
    'numbers written as text': [{ porthttp: '8080', portmqtt: '1883', cameras: [{ name: 'A', motionTimeout: '5', videoConfig: { source: '-i x', maxWidth: '1280', maxFPS: '15', packetSize: '188' } }] }],
    'switches written as text': [{ localhttp: 'true', cameras: [{ name: 'A', motion: 'true', doorbell: 'false', switches: '', videoConfig: { source: '-i x', audio: 'yes', recording: 1 }, onvif: { address: 'http://camera/onvif/device_service', events: 'true' } }] }],
    'null, false, zero and empty text': [{ mqtt: null, videoProcessor: '', cameras: [{ name: null, motion: null, motionTimeout: 0, videoConfig: { source: '', audio: false, maxBitrate: null, vcodec: '' }, mqtt: null }] }],
    'two cameras with one name': [{ cameras: [{ name: 'A', videoConfig: { source: '-i x' } }, { name: 'A', videoConfig: { source: '-i y' } }] }],
    'a camera without videoConfig': [{ cameras: [{ name: 'A' }, {}] }],
    'keys older versions used': [{ cameras: [{ name: 'A', unbridge: true, uploader: true, videoConfig: { source: '-i x', vflip: true, hflip: false, additionalCommandline: '-tune zerolatency', mapvideo: '0:0' } }] }],
    'keys later versions use': [{ cameras: [{ name: 'A', homekitForm: 'modern', template: 'reolink/rlc-410w', onvif: { address: 'http://camera/onvif/device_service', events: true, motion: { end: 'auto', hold: 30 } }, videoConfig: { source: '-i x' } }] }],
    'a source that is not text': [{ cameras: [{ name: 'A', videoConfig: { source: 554, stillImageSource: ['-i', 'x'], subSource: {} } }] }],
    'a videoConfig that is not a section': [{ cameras: [{ name: 'A', videoConfig: '-i x' }, { name: 'B', videoConfig: null }, { name: 'C', videoConfig: [] }] }],
    'a key named __proto__': JSON.parse('[{"cameras":[{"name":"A","__proto__":{"x":1},"videoConfig":{"__proto__":1,"source":"-i x"}}],"__proto__":null}]'),
    'empty sections': [{ cameras: [{ name: 'A', videoConfig: {}, mqtt: {} }] }],
    'cameras that is not a list': [{ platform: 'Camera-ffmpeg', cameras: { name: 'A' } }],
    'cameras that is text': [{ cameras: 'none' }],
    'a camera that is not a section': [{ cameras: [{ name: 'A' }, 'B', null, 7, ['C']] }],
    'a block that is not a section': ['Camera-ffmpeg'],
    'a block that is null': [null, { cameras: [] }],
    'something other than a list': { platform: 'Camera-ffmpeg', cameras: [] },
    'text': 'config',
    'nothing': undefined,
    'null': null,
  }
}

/** A value that holds itself, which no config file can. */
export function cyclicConfig(): Record<string, unknown> {
  const cyclic: Record<string, unknown> = { name: 'Camera FFmpeg' }
  cyclic.cameras = [cyclic]
  return cyclic
}

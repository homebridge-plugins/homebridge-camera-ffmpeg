<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-header-dark.svg">
    <img src="docs/assets/readme-header.svg" alt="Homebridge Camera FFmpeg" width="539" height="72">
  </picture>
</h1>

[![npm](https://badgen.net/npm/v/@homebridge-plugins/homebridge-camera-ffmpeg) ![npm](https://badgen.net/npm/dt/@homebridge-plugins/homebridge-camera-ffmpeg)](https://www.npmjs.com/package/@homebridge-plugins/homebridge-camera-ffmpeg) [![verified-by-homebridge](https://badgen.net/badge/homebridge/verified/purple)](https://github.com/homebridge/homebridge/wiki/Verified-Plugins)

[Homebridge](https://homebridge.io) Plugin Providing [FFmpeg](https://www.ffmpeg.org)-based Camera Support

## Installation

This plugin is supported under both [Homebridge](https://homebridge.io) and [HOOBS](https://hoobs.org/). It is highly recommended that you use either [Homebridge Config UI X](https://www.npmjs.com/package/homebridge-config-ui-x) or the HOOBS UI to install and configure this plugin.

### Manual Installation

1. Install this plugin using: `sudo npm install -g @homebridge-plugins/homebridge-camera-ffmpeg`. The old, unscoped `homebridge-camera-ffmpeg` package no longer gets updates.
2. Edit `config.json` manually to add your cameras. See below for instructions on that.

## Tested configurations

Other users have been sharing configurations that work for them on our GitHub site. You may want to [check that](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/configs/) to see if anyone else has gotten your model of camera working already, or [share](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/issues/new?assignees=&labels=tested+config&template=tested_config.md) a configuration setup that works for you.

## Troubleshooting

See the [troubleshooting page](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/troubleshooting/) when the Home app cannot add a camera, live view does not start, or HomeKit Secure Video does not record.

## Manual Configuration

### Most Important Parameters

- `platform`: _(Required)_ Must always be set to `Camera-ffmpeg`.
- `name`: _(Required)_ Set the camera name for display in the Home app.
- `source`: _(Required)_ FFmpeg options on where to find and how to decode your camera's video stream. The most basic form is `-i` followed by your camera's URL.
- `stillImageSource`: If your camera also provides a URL for a still image, define it here, in one of two forms. If not set, the plugin will grab one frame from `source`.
  - A plain URL, such as `http://camera.local/snapshot.jpg`: the plugin downloads the image itself, which is faster and lighter than FFmpeg. If the URL contains a user name and password, or `videoFilter` is set, FFmpeg fetches it instead. A plain `https://` URL needs a certificate the system trusts.
  - The same syntax as `source`, such as `-i http://camera.local/snapshot.jpg`: FFmpeg fetches the image.

#### Config Example

```json
{
  "platform": "Camera-ffmpeg",
  "cameras": [
    {
      "name": "Camera Name",
      "videoConfig": {
        "source": "-i rtsp://username:password@example.com:554",
        "stillImageSource": "http://example.com/snapshot.jpg",
        "maxStreams": 2,
        "maxWidth": 1280,
        "maxHeight": 720,
        "maxFPS": 30
      }
    }
  ]
}
```

### Adding Cameras to the Home App

Each camera is published as its own accessory instead of through the Homebridge bridge, so add every camera to the Home app separately, with the setup code that Homebridge shows in its log. Version 4 no longer reads the `unbridge` option; a camera that an older version put on the bridge stays bridged until its cached accessory is removed.

### Optional Parameters

- `motion`: Exposes the motion sensor for this camera. This can be triggered with [dummy switches](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/automation/switch.html), [MQTT messages](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/automation/mqtt.html), or [via HTTP](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/automation/http.html), depending on what features are enabled in the config. (Default: `false`)
- `doorbell`: Exposes the doorbell device for this camera. This can be triggered with [dummy switches](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/automation/switch.html), [MQTT messages](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/automation/mqtt.html), or [via HTTP](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/automation/http.html), depending on what features are enabled in the config. (Default: `false`)
- `switches`: Enables dummy switches to trigger motion and/or doorbell, if either of those are enabled. When enabled there will be an additional switch that triggers the motion or doorbell event. See the project site for [more detailed instructions](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/automation/switch.html). (Default: `false`)
- `motionTimeout`: The number of seconds after triggering to reset the motion sensor. Set to 0 to disable resetting of motion trigger for MQTT or HTTP. (Default: `1`)
- `motionDoorbell`: Rings the doorbell when motion is activated. This allows for motion alerts to appear on Apple TVs. (Default: `false`)
- `ffmpegMotionDetection`: Detects motion by analyzing the camera's video with FFmpeg. Requires `motion` to be enabled and `subSource` to be configured in `videoConfig`. Prefer the camera's own motion events when it has them; see [FFmpeg motion detection](#ffmpeg-motion-detection). (Default: `false`)
- `ffmpegMotionSensitivity`: Sensitivity threshold for FFmpeg motion detection. Lower values are more sensitive (range: 0.01-0.1). (Default: `0.03`)
- `manufacturer`: Set the manufacturer name for display in the Home app. (Default: `Homebridge`)
- `model`: Set the model for display in the Home app. (Default: `Camera FFmpeg`)
- `serialNumber`: Set the serial number for display in the Home app. (Default: `SerialNumber`)
- `firmwareRevision`: Set the firmware revision for display in the Home app. (Default: current plugin version)

#### Config Example with Manufacturer and Model Set

```json
{
  "platform": "Camera-ffmpeg",
  "cameras": [
    {
      "name": "Camera Name",
      "manufacturer": "ACME, Inc.",
      "model": "ABC-123",
      "serialNumber": "1234567890",
      "firmwareRevision": "1.0",
      "videoConfig": {
        "source": "-i rtsp://username:password@example.com:554",
        "stillImageSource": "-i http://example.com/still_image.jpg",
        "maxStreams": 2,
        "maxWidth": 1280,
        "maxHeight": 720,
        "maxFPS": 30
      }
    }
  ]
}
```

### Optional videoConfig Parameters

- `subSource`: FFmpeg options for the camera's lower resolution stream, with the same syntax as `source` (for example `-rtsp_transport tcp -i rtsp://camera.local:554/stream1`). Used only by [FFmpeg motion detection](#ffmpeg-motion-detection).
- `returnAudioTarget`: _(EXPERIMENTAL - WIP)_ The FFmpeg output command for directing audio back to a two-way capable camera. This feature is still in development and a configuration that works today may not work in the future.
- `maxStreams`: The maximum number of streams that will be allowed at once to this camera. (Default: `2`)
- `maxWidth`: The maximum width used for video streamed to HomeKit. If set to 0, the resolution of the source is used. If not set, will use any size HomeKit requests.
- `maxHeight`: The maximum height used for video streamed to HomeKit. If set to 0, the resolution of the source is used. If not set, will use any size HomeKit requests.
- `maxFPS`: The maximum frame rate used for video streamed to HomeKit. If set to 0, the framerate of the source is used. If not set, will use any frame rate HomeKit requests.
- `maxBitrate`: The maximum bitrate used for video streamed to HomeKit, in kbit/s. If not set, will use any bitrate HomeKit requests.
- `forceMax`: If set, the settings requested by HomeKit will be overridden with any 'maximum' values defined in this config. (Default: `false`)
- `vcodec`: Set the codec used for encoding video sent to HomeKit, must be H.264-based. You can change to a hardware accelerated video codec with this option, if one is available. For Intel GPUs, see [hardware encoding with VAAPI or QSV](#hardware-encoding-with-vaapi-or-qsv). (Default: `libx264`)
- `audio`: Enables audio streaming from camera. (Default: `false`)
- `acodec`: The codec for live audio: `libfdk_aac` for AAC-ELD, or `libopus` for Opus. The FFmpeg that comes with the plugin has both. An FFmpeg from a Linux distribution usually has no `libfdk_aac` and fails with `Unknown encoder 'libfdk_aac'`; choose `libopus` with it. Two-way audio uses the same codec. (Default: `libfdk_aac`)
- `packetSize`: If audio or video is choppy try a smaller value, should be set to a multiple of 188. (Default: `1316`)
- `mapvideo`: Selects the stream used for video. (Default: FFmpeg [automatically selects](https://ffmpeg.org/ffmpeg.html#Automatic-stream-selection) a video stream)
- `mapaudio`: Selects the stream used for audio. (Default: FFmpeg [automatically selects](https://ffmpeg.org/ffmpeg.html#Automatic-stream-selection) an audio stream)
- `videoFilter`: Comma-delimited list of additional video filters for FFmpeg to run on the video, such as `hflip,vflip` to turn the picture upside down. They apply to live view, snapshots and HomeKit Secure Video recordings; snapshots and recordings leave out filters that need the GPU. If 'none' is included, the default video filters are disabled for live view and snapshots.
- `encoderOptions`: Options to be passed to the video encoder. (Default: `-preset ultrafast -tune zerolatency` if using libx264, `-bf 0` if using `h264_vaapi` or `h264_qsv`)
- `debug`: Includes debugging output from the main FFmpeg process in the Homebridge log. Without it, the log still shows FFmpeg's first error messages when a live view fails. (Default: `false`)
- `recording`: Enables HomeKit Secure Video recording for this camera. HomeKit records when the camera's motion sensor or doorbell is triggered, so also enable `motion` or `doorbell` and a way to trigger it (switches, MQTT or HTTP). Requires a home hub and an iCloud+ plan. (Default: `false`)
- `prebuffer`: Keeps reading the camera stream in the background, so recordings start a few seconds before the motion or doorbell event. This runs one extra FFmpeg process per camera while recording is on in the Home app. Only used with `recording`. (Default: `false`)
- `debugReturn`: Includes debugging output from the FFmpeg used for return audio in the Homebridge log. (Default: `false`)

#### More Complicated Example

```json
{
  "platform": "Camera-ffmpeg",
  "cameras": [
    {
      "name": "Camera Name",
      "videoConfig": {
        "source": "-i rtsp://myfancy_rtsp_stream",
        "stillImageSource": "-i http://faster_still_image_grab_url/this_is_optional.jpg",
        "maxStreams": 2,
        "maxWidth": 1280,
        "maxHeight": 720,
        "maxFPS": 30,
        "maxBitrate": 200,
        "vcodec": "libx264",
        "audio": false,
        "packetSize": 188,
        "videoFilter": "hflip",
        "encoderOptions": "-preset ultrafast -tune zerolatency -x264-params intra-refresh=1:bframes=0",
        "debug": true
      }
    }
  ]
}
```

### Hardware Encoding with VAAPI or QSV

Intel GPUs can encode the live view with `h264_vaapi` (Linux) or `h264_qsv` (Windows, or Linux with an FFmpeg that has QSV). Set `vcodec` to one of them, and the plugin:

- Leaves out the software pixel format (`-pix_fmt yuv420p`), which would move the frames back out of GPU memory.
- Adds `format=nv12|vaapi,hwupload` (QSV: `format=nv12|qsv,hwupload=extra_hw_frames=64`) after your own `videoFilter`, then scales on the GPU with `scale_vaapi` (QSV: `scale_qsv`), keeping the aspect ratio.
- Turns off B-frames (`-bf 0`) unless `encoderOptions` is set, as libx264 does with its default options.
- Takes snapshots without the filters that need the GPU.

FFmpeg also needs to know which GPU to use. Add it to `source`, before `-i`:

- VAAPI: `-vaapi_device /dev/dri/renderD128 -i rtsp://camera.local/stream`
- QSV: `-init_hw_device qsv=hw -filter_hw_device hw -i rtsp://camera.local/stream`

The included FFmpeg has QSV on Windows only, and no VAAPI. On Linux, set `videoProcessor` to an FFmpeg built with VAAPI or QSV, such as [Jellyfin's](https://repo.jellyfin.org/?path=/ffmpeg). In Docker, pass `/dev/dri` into the container.

To decode on the GPU as well, add `-hwaccel vaapi -hwaccel_output_format vaapi` (QSV: `-hwaccel qsv -hwaccel_output_format qsv`) before `-i`. Snapshots and HomeKit Secure Video recordings cannot use frames left in GPU memory, so then also set `stillImageSource`, to the same stream without these options or to the camera's snapshot URL, and turn on `prebuffer` if the camera records: recordings then read the prebuffer instead of `source`.

For full control, start `videoFilter` with `none`. The plugin then adds no filters, and yours must upload the frames themselves, for example `none,format=nv12|vaapi,hwupload,scale_vaapi=w=1280:h=720`.

HomeKit Secure Video recordings are still encoded with libx264.

```json
{
  "platform": "Camera-ffmpeg",
  "videoProcessor": "/usr/lib/jellyfin-ffmpeg/ffmpeg",
  "cameras": [
    {
      "name": "Camera Name",
      "videoConfig": {
        "source": "-vaapi_device /dev/dri/renderD128 -rtsp_transport tcp -i rtsp://username:password@camera.local:554/stream",
        "stillImageSource": "http://camera.local/snapshot.jpg",
        "vcodec": "h264_vaapi",
        "maxWidth": 1280,
        "maxHeight": 720
      }
    }
  ]
}
```

### Audio from a USB Microphone or Webcam

The included FFmpeg cannot read ALSA or PulseAudio devices, and fails with `Unknown input format: 'alsa'`. Install the FFmpeg of your Linux distribution, set `videoProcessor` to it (usually `/usr/bin/ffmpeg`), and set `acodec` to `libopus`, since that FFmpeg usually has no `libfdk_aac`. In the Homebridge Docker image, install it from `/homebridge/startup.sh` with `apt-get install -y ffmpeg`, and pass `/dev/snd` into the container. A source with both a webcam and its microphone looks like `-f alsa -i plughw:1,0 -f video4linux2 -i /dev/video0`; check the card number with `arecord -l`.

### Camera MQTT Parameters

- `motionTopic`: The MQTT topic to watch for motion alerts.
- `motionMessage`: The message to watch for to trigger motion alerts. Will use the name of the camera if blank.
- `motionMessageRegExp`: A regular expression to look for in the message instead of `motionMessage`, for devices that send JSON or changing text. See [matching parts of a message](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/automation/mqtt.html#matching-parts-of-a-message).
- `motionResetTopic`: The MQTT topic to watch for motion resets.
- `motionResetMessage`: The message to watch for to trigger motion resets. Will use the name of the camera if blank.
- `motionResetMessageRegExp`: A regular expression to look for instead of `motionResetMessage`.
- `doorbellTopic`: The MQTT topic to watch for doorbell alerts.
- `doorbellMessage`: The message to watch for to trigger doorbell alerts. Will use the name of the camera if blank.
- `doorbellMessageRegExp`: A regular expression to look for instead of `doorbellMessage`.
- `streamTopic`: The MQTT topic the plugin publishes `ON` to while the camera sends video to HomeKit, for live view or a recording, and `OFF` when it stops. The message is retained.

#### Camera MQTT Example

```json
{
  "platform": "Camera-ffmpeg",
  "cameras": [
    {
      "name": "Camera Name",
      "videoConfig": {
        "source": "-i rtsp://myfancy_rtsp_stream"
      },
      "mqtt": {
        "motionTopic": "home/camera",
        "motionMessage": "ON",
        "motionResetTopic": "home/camera",
        "motionResetMessage": "OFF",
        "doorbellTopic": "home/doobell",
        "doorbellMessage": "ON"
      }
    }
  ]
}
```

### FFmpeg Motion Detection

For a camera that cannot send motion events of its own, the plugin can detect motion by analyzing the video with FFmpeg's scene change detection filter.

> **This is the least efficient way to get motion events.** FFmpeg receives and decodes the camera's video inside Homebridge for as long as Homebridge runs, which costs CPU and network all the time, and more for each camera. Most cameras detect motion themselves and can report it far more cheaply, and often more accurately, through [MQTT](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/automation/mqtt.html) or [HTTP](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/automation/http.html). Use FFmpeg motion detection only when the camera offers neither.

#### How It Works

- Uses FFmpeg's `scene` filter to detect significant changes in the video
- Analyzes the lower-resolution stream (`subSource`), and decodes only its keyframes, to keep the CPU load down. Motion is therefore noticed up to one keyframe interval late: often 1 to 4 seconds, but longer on cameras with a long or adaptive ("smart") keyframe interval. Setting a short, fixed keyframe interval for the sub stream in the camera makes detection faster.
- Triggers the HomeKit motion sensor when motion is detected
- Waits `motionTimeout` seconds (15 when not set) before reporting the next motion

#### Requirements

- `motion` must be enabled (creates the motion sensor)
- `videoConfig.subSource` must be configured with your camera's sub stream
- Your camera must provide a lower-resolution stream (typically called "sub stream" or "stream1")

#### Configuration Options

- `ffmpegMotionDetection`: Enable automatic motion detection (Default: `false`)
- `ffmpegMotionSensitivity`: Detection threshold, lower = more sensitive (0.01-0.1, Default: `0.03`)
- `motionTimeout`: Seconds before resetting the motion sensor (Default: `1`). FFmpeg motion detection also waits this long between two motion events (15 seconds when not set).
- `videoConfig.subSource`: FFmpeg arguments for the sub stream (same syntax as `source`)

#### FFmpeg Motion Detection Example

```json
{
  "platform": "Camera-ffmpeg",
  "cameras": [
    {
      "name": "Front Camera",
      "motion": true,
      "ffmpegMotionDetection": true,
      "ffmpegMotionSensitivity": 0.04,
      "motionTimeout": 15,
      "videoConfig": {
        "source": "-rtsp_transport tcp -i rtsp://camera.local:554/stream0",
        "subSource": "-rtsp_transport tcp -i rtsp://camera.local:554/stream1",
        "stillImageSource": "http://camera.local/snapshot.jpg"
      }
    }
  ]
}
```

**Important Notes:**
- Stream 0 is typically the main/high-resolution stream
- Stream 1 is typically the sub/low-resolution stream
- Using the sub stream reduces CPU usage during motion analysis
- Motion detection runs continuously and independently from HomeKit streaming
- If FFmpeg stops, it is restarted after 10 seconds; while it keeps failing, the wait doubles up to 5 minutes

### Automation Parameters

- `mqtt`: Defines the hostname or IP of the MQTT broker to connect to for MQTT-based automation. If not set, MQTT support is not started. See the project site for [more information on using MQTT](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/automation/mqtt.html).
- `portmqtt`: The port of the MQTT broker. (Default: `1883`)
- `tlsmqtt`: Use TLS to connect to the MQTT broker. (Default: `false`)
- `usermqtt`: The username used to connect to your MQTT broker. If not set, no authentication is used.
- `passmqtt`: The password used to connect to your MQTT broker. If not set, no authentication is used.
- `porthttp`: The port to listen on for HTTP-based automation. If not set, HTTP support is not started. See the project site for [more information on using HTTP](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/automation/http.html).
- `localhttp`: Only allow HTTP calls from localhost. Useful if using helper plugins that translate to HTTP. (Default: `false`)

#### Automation Example

```json
{
  "platform": "Camera-ffmpeg",
  "mqtt": "127.0.0.1",
  "porthttp": "8080",
  "cameras": []
}
```

### Rarely Needed Parameters

- `videoProcessor`: Defines which video processor is used to decode and encode videos, must take the same parameters as FFmpeg. Common uses would be `avconv` or the path to a custom-compiled version of FFmpeg. If not set, will use the included version of FFmpeg, or the version of FFmpeg installed on the system if no included version is available.

#### Rare Option Example

```json
{
  "platform": "Camera-ffmpeg",
  "videoProcessor": "/usr/bin/ffmpeg",
  "cameras": []
}
```

## Credit

Homebridge Camera FFmpeg is based on code originally written by [Khaos Tian](https://twitter.com/khaost).

The logo is derived from the FFmpeg logo. This plugin is not affiliated with or endorsed by the FFmpeg project; FFmpeg is a trademark of Fabrice Bellard.

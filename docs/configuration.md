---
layout: page
title: Config Reference
permalink: /configuration/
---
The plugin's [settings page]({{ site.baseurl }}/settings/) writes these keys for you. This page lists every key, for the JSON config editor and for anyone who wants to know what the settings page writes.

### Most Important Parameters

- `platform`: _(Required)_ Must always be set to `Camera-ffmpeg`.
- `cameras`: The list of cameras, one object for each. The keys below, other than the plugin-wide ones under [Automation Parameters](#automation-parameters) and [Rarely Needed Parameters](#rarely-needed-parameters), go in a camera's object, and the video keys in its `videoConfig`.
- `name`: _(Required)_ Set the camera name for display in the Home app.
- `source`: _(Required)_ FFmpeg options on where to find and how to decode your camera's video stream. The most basic form is `-i` followed by your camera's URL.
- `stillImageSource`: If your camera also provides a URL for a still image, define it here, in one of two forms. If not set, a camera [linked to ONVIF](#onvif-parameters) takes its snapshots from the picture address it gives there, and any camera takes them from the video: the [prebuffer's](#optional-videoconfig-parameters) newest keyframe, or one frame of `source`.
  - A plain URL, such as `http://camera.local/snapshot.jpg`: the camera's own snapshot, asked before anything else. The plugin downloads it itself, without FFmpeg, which is faster and lighter. With a user name and password in the URL, such as `http://user:password@camera.local/snapshot.jpg`, it signs in as the camera asks, with Digest (SHA-256 or MD5) or Basic, and never sends them on a redirect to another host. It does not follow a redirect to the computer Homebridge runs on, unless the URL is on it. Once a URL has asked for Digest, a later request there for Basic, which would carry the password in clear, is refused until Homebridge restarts. A URL without them on the host of the camera's `onvif` address signs in with the ONVIF user name and password, with Digest, or with Basic over `https://` only: an `http://` URL that asks for Basic gets its snapshots from the video, and the log says so. The picture goes to HomeKit as the camera gives it, and HomeKit scales it; with `videoFilter`, one FFmpeg applies the filters to the downloaded picture. A snapshot that fails comes from the video instead. One that takes longer than 3 seconds gives way to a picture from the prebuffer or the [snapshot feed](#watching-in-the-homebridge-ui), if one is at hand; otherwise the plugin waits for it, and after 8 seconds asks the video as well. After 3 in a row that failed or gave way, the URL is left alone for a minute, then tried again, waiting up to 10 minutes. A URL that gave no picture since Homebridge started and answers with something other than a whole JPEG, whatever the content type it gives, such as a login page, an MJPEG stream or a picture cut off before its end, or an `https://` URL whose certificate Node.js does not trust, is fetched by FFmpeg from then on, as with the form below, and the log says so; for one that gave a picture, such an answer is a failure like any other, and the log warns when it is the certificate that changed. FFmpeg gets the ONVIF user name and password in an `https://` URL when the plugin would have signed in with them, except for an untrusted certificate: snapshots then come from the video, as the password is not sent to a host whose certificate could not be checked. FFmpeg answers Basic as readily as Digest, so it gets them in no `http://` URL: one that asked the plugin for them gives its snapshots from the video too.
  - The same syntax as `source`, such as `-i http://camera.local/snapshot.jpg` or `-i rtsp://camera.local/stream2`: FFmpeg opens it for every snapshot. When its only input is one `http://` or `https://` URL, and its other options only say how FFmpeg reads one picture (`-f mjpeg` or `-f image2`, `-analyzeduration`, `-probesize`, `-vframes 1` or `-frames:v 1`, `-r`, `-re`), the plugin first downloads the URL itself, as a plain URL, signing in with the user name and password in it only. When the URL gave no picture since Homebridge started, and the camera answers but gives the plugin none, such as with an MJPEG stream, an HTTP error or a refused user name and password, FFmpeg fetches it as written from then on, until Homebridge restarts, and the log says so once.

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

- `motion`: Exposes the motion sensor for this camera. This can be triggered by the [camera's own detection through ONVIF]({{ site.baseurl }}/onvif/), [dummy switches]({{ site.baseurl }}/automation/switch.html), [MQTT messages]({{ site.baseurl }}/automation/mqtt.html), [HTTP]({{ site.baseurl }}/automation/http.html), or [FFmpeg motion detection](#ffmpeg-motion-detection), depending on what features are enabled in the config. (Default: `false`)
- `doorbell`: Exposes the doorbell device for this camera. This can be triggered by the [camera's own doorbell button through ONVIF]({{ site.baseurl }}/onvif/), [dummy switches]({{ site.baseurl }}/automation/switch.html), [MQTT messages]({{ site.baseurl }}/automation/mqtt.html), or [HTTP]({{ site.baseurl }}/automation/http.html), depending on what features are enabled in the config. (Default: `false`)
- `switches`: Enables dummy switches to trigger motion and/or doorbell, if either of those are enabled. When enabled there will be an additional switch that triggers the motion or doorbell event. See the [switch guide]({{ site.baseurl }}/automation/switch.html). (Default: `false`)
- `motionTimeout`: The number of seconds after triggering to reset the motion sensor. Set to 0 to disable resetting of motion trigger for MQTT or HTTP. It applies to MQTT, HTTP, switches and FFmpeg motion detection, which also waits this long between two motion events (15 seconds when not set); with 0, switches and FFmpeg motion detection still reset it after 1 second. Motion from the camera's own detection ends as `onvif.motion.end` sets. (Default: `1`)
- `motionDoorbell`: Rings the doorbell when motion is activated. This allows for motion alerts to appear on Apple TVs. (Default: `false`)
- `ffmpegMotionDetection`: Detects motion by analyzing the camera's video with FFmpeg. Requires `motion` to be enabled and `subSource` to be configured in `videoConfig`. Prefer the camera's own motion events when it has them; see [FFmpeg motion detection](#ffmpeg-motion-detection). (Default: `false`)
- `ffmpegMotionSensitivity`: Sensitivity threshold for FFmpeg motion detection. Lower values are more sensitive (range: 0.01-0.1). (Default: `0.03`)
- `manufacturer`: Set the manufacturer name for display in the Home app. (Default: what a camera [linked to ONVIF]({{ site.baseurl }}/onvif/#the-cameras-details-in-the-home-app) reports, else `Homebridge`)
- `model`: Set the model for display in the Home app. (Default: what a camera linked to ONVIF reports, else `Camera FFmpeg`)
- `serialNumber`: Set the serial number for display in the Home app. (Default: what a camera linked to ONVIF reports, else `SerialNumber`)
- `firmwareRevision`: Set the firmware revision for display in the Home app. (Default: what a camera linked to ONVIF reports, else the current plugin version)
- `onvif`: The camera's link to ONVIF, and its own motion and doorbell events. See [ONVIF Parameters](#onvif-parameters).
- `template`: The camera model the settings page set this camera up from, such as `reolink/rlc-410w`. The settings page writes it and shows it on the Camera tab as "Set up from"; the plugin does not read it.
- `homekitForm`: The form the camera takes in HomeKit: `legacy`, the standard one, which works with every Apple device, or `modern`, HomeKit's newer camera form for iOS 27, which needs `tiers` in `videoConfig`. See [HomeKit's Newer Camera Form](#homekits-newer-camera-form-ios-27). (Default: `legacy`)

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

- `subSource`: FFmpeg options for the camera's lower resolution stream, with the same syntax as `source` (for example `-rtsp_transport tcp -i rtsp://camera.local:554/stream1`). The plugin uses it for [FFmpeg motion detection](#ffmpeg-motion-detection), and for the snapshots of [the Homebridge UI's camera tiles](#watching-in-the-homebridge-ui). The settings page calls it the small stream, and fills it in from the camera's small ONVIF profile.
- `returnAudioTarget`: The FFmpeg output options that send sound from the Home app to the camera's speaker, for two-way audio. They differ by brand, and the feature is marked Experimental on the settings page, whose Sound & Microphone tab has templates for RTP with G.711 and can play a test tone through them. When `talkback` is also set, the plugin uses `returnAudioTarget`.
- `talkback`: Talks through the speaker of an ONVIF, TP-Link or Hikvision camera without FFmpeg output options: the plugin talks to the camera itself. See [Talking Back Through the Camera](#talking-back-through-the-camera).
- `maxStreams`: The maximum number of streams that will be allowed at once to this camera. (Default: `2`)
- `maxWidth`: The maximum width used for video streamed to HomeKit. If set to 0, the resolution of the source is used. If not set, will use any size HomeKit requests.
- `maxHeight`: The maximum height used for video streamed to HomeKit. If set to 0, the resolution of the source is used. If not set, will use any size HomeKit requests.
- `maxFPS`: The maximum frame rate used for video streamed to HomeKit. If set to 0, the framerate of the source is used. If not set, will use any frame rate HomeKit requests.
- `maxBitrate`: The maximum bitrate used for video streamed to HomeKit, in kbit/s. If not set, will use any bitrate HomeKit requests.
- `forceMax`: If set, the settings requested by HomeKit will be overridden with any 'maximum' values defined in this config. (Default: `false`)
- `vcodec`: Set the codec used for encoding video sent to HomeKit, must be H.264-based. You can change to a hardware accelerated video codec with this option, if one is available. For Intel GPUs, see [hardware encoding with VAAPI or QSV](#hardware-encoding-with-vaapi-or-qsv). `copy` passes the camera's video through unchanged, which works only when the camera sends H.264. (Default: `libx264`)
- `audio`: Enables audio streaming from camera. (Default: `false`)
- `acodec`: The codec for live audio: `libfdk_aac` for AAC-ELD, or `libopus` for Opus. The FFmpeg that comes with the plugin has both. An FFmpeg from a Linux distribution usually has no `libfdk_aac` and fails with `Unknown encoder 'libfdk_aac'`; choose `libopus` with it. Two-way audio uses the same codec. (Default: `libfdk_aac`)
- `packetSize`: If audio or video is choppy try a smaller value, should be set to a multiple of 188. Live video never uses a larger packet than the viewer asks for, such as 1200 bytes for the Homebridge UI's live view. (Default: `1316`)
- `mapvideo`: Selects the stream used for video. (Default: FFmpeg [automatically selects](https://ffmpeg.org/ffmpeg.html#Automatic-stream-selection) a video stream)
- `mapaudio`: Selects the stream used for audio. (Default: FFmpeg [automatically selects](https://ffmpeg.org/ffmpeg.html#Automatic-stream-selection) an audio stream)
- `videoFilter`: Comma-delimited list of additional video filters for FFmpeg to run on the video, such as `hflip,vflip` to turn the picture upside down. They apply to live view, snapshots and HomeKit Secure Video recordings; snapshots and recordings leave out filters that need the GPU. If 'none' is included, the default video filters are disabled for live view and snapshots.
- `encoderOptions`: Options to be passed to the video encoder. Without them, the live view also gets a keyframe every 2 seconds (`-g` at twice the frame rate), so that after a lost packet the picture recovers within 2 seconds; with them, the keyframe interval is yours to set. (Default: `-preset ultrafast -tune zerolatency` if using libx264, `-bf 0` if using `h264_vaapi` or `h264_qsv`)
- `debug`: Includes debugging output from the main FFmpeg process in the Homebridge log. Without it, the log still shows FFmpeg's first error messages when a live view fails. (Default: `false`)
- `recording`: Enables HomeKit Secure Video recording for this camera. HomeKit records when the camera's motion sensor or doorbell is triggered, so also enable `motion` or `doorbell` and a way to trigger it (the camera's own detection through ONVIF, switches, MQTT, HTTP or FFmpeg motion detection). Requires a home hub and an iCloud+ plan. (Default: `false`)
- `prebuffer`: Keeps reading the camera stream in the background, so recordings start a few seconds before the motion or doorbell event. This runs one extra FFmpeg process per camera while recording is on in the Home app. Snapshots can come from its newest keyframe: the Home app's periodic snapshots and the Homebridge UI's take it when it is at most 10 seconds old, an event's snapshot when it is at most 3 seconds old; otherwise a snapshot is fetched. Only used with `recording`. (Default: `false`)
- `recordingCopy`: Records the camera's own H.264 as it is, instead of converting it, which takes most of the CPU a recording needs; its sound is still converted. The camera's video has to fit what HomeKit asks for: H.264 in Baseline, Main or High profile, no larger than the size the home hub selects, up to 1920x1080, and a keyframe at least every 4 seconds (I-frame interval or GOP in the camera's settings; each fragment of the recording lasts from one to the next). Recordings of a camera whose video does not fit are converted, until Homebridge restarts, and the log says why. They are converted too for a camera with a `videoFilter` other than filters for a graphics chip, so that a crop or a mask is never left out. The picture has the camera's size and bitrate, so clips can be larger. Only used with `recording`, in the standard camera form; the [newer form](#homekits-newer-camera-form-ios-27) always sends the camera's own video. (Default: `false`)
- `debugReturn`: Includes debugging output from the FFmpeg used for return audio in the Homebridge log, and with `talkback`, each step of talking to the camera. (Default: `false`)
- `tiers`: The camera's H.265 streams it offers HomeKit in its newer form, when `homekitForm` is `modern`. The settings page writes them. See [HomeKit's Newer Camera Form](#homekits-newer-camera-form-ios-27).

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

HomeKit Secure Video recordings are still encoded with libx264, or not converted at all with `recordingCopy`.

On the settings page, Convert with the graphics chip on the Video tab offers the encoders the FFmpeg in use has, and Add the graphics chip to the stream address adds the device options above.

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

### Talking Back Through the Camera

With a `talkback` block, the Home app's microphone plays through the camera's speaker with no FFmpeg output options and no script. When a live view starts, the plugin opens the camera's speaker itself, without holding up the video, and FFmpeg turns the sound into the G.711 the speaker takes; when the live view ends, the plugin lets the speaker go. On the settings page, this is **Camera speaker** under **Talk back through the camera's speaker** on the Sound & Microphone tab, still marked Experimental.

- `type`: _(Required)_ How the plugin reaches the speaker:
  - `onvif`: the camera's ONVIF audio backchannel, over the RTSP stream address in `source`. It needs a camera whose RTSP server offers the backchannel in G.711. Not yet tested on a camera; please report how it works with yours.
  - `tplink`: TP-Link cameras, on the RTSP port. Tested on cameras.
  - `tplink-streamd`: TP-Link cameras with older firmware, on port 8800. Tested on cameras.
  - `hikvision`: Hikvision's two-way audio, on the camera's web port. Tested on cameras.
- `host`: The speaker's host, when it is not the one in `source`, as for a stream that comes through a recorder or a relay.
- `port`: The speaker's port. (Default: for `onvif` and `tplink`, the port in `source` when `source` is an RTSP address on the same host, else `554`; `8800` for `tplink-streamd`; `80` for `hikvision`, or `443` with `https`)
- `username`: The user name for the speaker, when it is not the one in `source`.
- `password`: The password for the speaker, when it is not the one in `source`.
- `channel`: For `hikvision`, the two-way audio channel. (Default: `1`)
- `https`: For `hikvision`, talks over HTTPS. The camera's own certificate is accepted. (Default: `false`)

Without `username` and `password`, the plugin signs in with the user name and password in `source`, or, for a camera linked to ONVIF whose `source` has none, with the ONVIF ones; so nothing new is stored. Each of `username` and `password` replaces only its own part.

One viewer talks at a time: while a live view has the camera's speaker, another one at the same time has no microphone. A camera in [HomeKit's newer form](#homekits-newer-camera-form-ios-27) hands the speaker to whoever talks first instead. A live view to the machine that runs Homebridge, such as the [Homebridge UI's](#watching-in-the-homebridge-ui), never takes the speaker, so it does not keep the Home app from talking; this also means that the Home app on the Mac that runs Homebridge cannot talk through the camera. When talking back fails, at the start or later, the log says so in one line with the kind of failure, and the video goes on. A TP-Link camera that drops the connection is connected again. Turn on `debugReturn` to see each step.

When both `returnAudioTarget` and `talkback` are set, the plugin uses `returnAudioTarget` and says once at start-up that `talkback` is ignored. The settings page writes only one of the two. Saving in the classic form may add `"talkback": { "https": false }` to a camera; a block without a `type` is off.

#### Talking Back Examples

An ONVIF camera, signed in as its stream address is:

```json
{
  "name": "Front Door",
  "videoConfig": {
    "source": "-rtsp_transport tcp -i rtsp://username:password@192.168.1.21:554/Streaming/Channels/101",
    "audio": true,
    "talkback": { "type": "onvif" }
  }
}
```

A TP-Link camera:

```json
{
  "name": "Garden",
  "videoConfig": {
    "source": "-rtsp_transport tcp -i rtsp://username:password@192.168.1.22:554/stream1",
    "audio": true,
    "talkback": { "type": "tplink" }
  }
}
```

A TP-Link camera with older firmware:

```json
{
  "name": "Garage",
  "videoConfig": {
    "source": "-rtsp_transport tcp -i rtsp://username:password@192.168.1.23:554/stream1",
    "audio": true,
    "talkback": { "type": "tplink-streamd" }
  }
}
```

A Hikvision camera whose stream comes through a relay, with the camera's own address and sign-in for talking back:

```json
{
  "name": "Porch",
  "videoConfig": {
    "source": "-rtsp_transport tcp -i rtsp://viewer:password@192.168.1.5:8554/porch",
    "audio": true,
    "talkback": {
      "type": "hikvision",
      "host": "192.168.1.24",
      "username": "talker",
      "password": "password",
      "channel": 1
    }
  }
}
```

### Watching in the Homebridge UI

The Homebridge UI 5.31 and later shows each camera on its Accessories page and in the status page's accessories widget: a tile with a snapshot, and a live view when the tile is opened. It needs:

- Homebridge UI 5.31 or later;
- Homebridge in insecure mode (Homebridge Settings, or `-I`), through which the UI talks to accessories as a HomeKit app does. Any device that can reach Homebridge on the network can then read and control its accessories without the setup code, so turn it on only on a network you trust;
- "Camera snapshots and live view" on in the UI's settings, as it is by default.

What it costs Homebridge:

- **Tiles.** The UI asks each camera on screen for a 640x360 snapshot about every 15 seconds. When those keep coming, the plugin starts a snapshot feed for the camera: one FFmpeg that stays connected to it, from `subSource` when it is set, decodes only its keyframes, and keeps the newest picture to answer from at once while it is at most 10 seconds old. A camera whose snapshots take longer than the 5 seconds the UI waits still shows a picture that way, also when they come from its own snapshot address. The feed stops 45 seconds after the UI stops asking, when no tile of the camera is on screen. It writes one picture for each keyframe with `-fps_mode`, or with `-vsync passthrough` for an FFmpeg older than 5.1, which the log names once at start-up. While the [HomeKit Secure Video prebuffer](#optional-videoconfig-parameters) runs, the tiles get its newest keyframe instead, and no feed runs. The camera's own snapshot, from a plain `stillImageSource` URL or the picture address a camera linked to ONVIF gives, answers before either, and no feed runs while it answers within 4.5 seconds. A `stillImageSource` that FFmpeg fetches as an image is fetched for each snapshot, as for the Home app.
- **Live view.** Each live view in the UI is one more FFmpeg in the plugin and one more connection to the camera, as a viewer in the Home app is, and takes one of the camera's `maxStreams` (default `2`). With `maxStreams: 1`, the UI and the Home app cannot watch the camera at the same time. Count the camera's own limit on connections too: each viewer, the prebuffer, the snapshot feed and motion detection have one each.
- **`vcodec: copy`** is the cheap way: the UI's live view then gets the camera's own H.264 as it is, and nothing is encoded. The UI asks for 1280x720 at 30 frames a second, which the plugin otherwise encodes. As for the Home app, this works only when the camera sends H.264; the browser then plays it at the camera's own size.

What else to know:

- **No talking back.** The UI's live view sends no sound to the camera. Since the UI watches from the machine that runs Homebridge, a live view to that machine never takes the camera's speaker, so the Home app can still talk through the camera while the UI watches. The Home app on the Mac that runs Homebridge watches from that machine too, and cannot talk through the camera.
- **A tab in the background keeps streaming.** The UI ends a live view when it is stopped or its window or tab is closed, not when the tab is only hidden; FFmpeg keeps running until then.
- **`streamTopic`** counts the UI's live views as viewers, as the Home app's.

### HomeKit's Newer Camera Form (iOS 27)

iOS 27 brings a newer form of HomeKit camera, which HAP-NodeJS 2.4 and Homebridge 2.6 support. A camera in it offers HomeKit its video in tiers, each a stream of H.265 at one size, and HomeKit does the rest: every viewer at home and from away shares the tier's one FFmpeg, views from away go over WebRTC, and HomeKit Secure Video records and uploads from the tiers, with no recording FFmpeg of the plugin's. A camera takes it only when you ask for it with `"homekitForm": "modern"`; without that, it stays in the standard form, as before.

**Every Apple device and home hub in the home must be on iOS, iPadOS, tvOS or HomePod software 27 or later.** HomeKit does not fall back to the standard form for an older device, and Homebridge cannot see which versions your devices run: a device on an older version cannot use the camera.

What a camera needs:

- Homebridge 2.6 or later, with HAP-NodeJS 2.4. With an older Homebridge, the camera stays in the standard form, and the log says so.
- H.265 from the camera, which is passed through as it is. The plugin converts no video for this form, which would load the computer for as long as a tier runs: a camera that sends only H.264 stays in the standard form, and the log says so.
- A motion sensor (`motion`) or a doorbell (`doorbell`): HomeKit starts its recordings at their events. Recording services are always published in this form, because without them HomeKit offers no view from away; with `recording` off, the camera declines each recording.
- `tiers` in `videoConfig`, which the settings page writes from what its preview finds in the camera's streams: choose Modern under [HomeKit Camera Type]({{ site.baseurl }}/settings/#homekit-camera-type) on the Recording tab.

Each entry of `tiers`:

- `stream`: `source` or `subSource`, the stream the tier comes from. Each stream gives one tier.
- `codec`: what the camera sends on it: `hevc` (H.265). A tier of `h264` is left out, with why in the log.
- `width`, `height`, `fps`: the stream's own size and frame rate, as the camera sends it. The tier is the stream passed through: the plugin changes neither its size nor its rate, and does not check them against the camera, so write what the camera sends.
- `bitrate`: the average bitrate HomeKit is told, in kbit/s: the stream's own, as the settings page's preview measures it. Apple's highest are 5000 for 4K, 3000 for 2K, 1800 for 1080p, 800 for 720p and 190 for 640x360; a stream well above what its tier states can start rough. An Apple Watch viewing from away plays only a camera whose lowest tier states 225 or less.
- `peakBitrate`: the highest bitrate HomeKit is told, in kbit/s; Apple's highest for the size without it.
- `use`: `view` for live view, `record` for HomeKit Secure Video, or `both`. Without it a tier is for live view; when no tier records, the best one records as well, since this form always records from one.
- `keepRunning`: keeps the tier's FFmpeg running while nobody watches, so a live view opens at once. Leave it off at first: it is a connection to the camera that never ends.

```json
{
  "name": "Porch",
  "motion": true,
  "homekitForm": "modern",
  "videoConfig": {
    "source": "-rtsp_transport tcp -i rtsp://user:password@192.168.1.21/stream1",
    "subSource": "-rtsp_transport tcp -i rtsp://user:password@192.168.1.21/stream2",
    "audio": true,
    "recording": true,
    "prebuffer": true,
    "tiers": [
      { "stream": "source", "codec": "hevc", "width": 1920, "height": 1080, "fps": 20, "bitrate": 1800, "use": "both" },
      { "stream": "subSource", "codec": "hevc", "width": 640, "height": 360, "fps": 15, "bitrate": 180, "use": "view" }
    ]
  }
}
```

Set the camera itself to a keyframe every second or two, with its "smart" codec (H.265+, Smart Codec and the like) off, and its bitrates within Apple's: a copied stream is sent as the camera makes it.

What else to know:

- **Talking back** goes through `returnAudioTarget` or `talkback`, as in the standard form, and the camera has a speaker in HomeKit only with one of them. The Home app at home and from away, and a web page that shows the camera with Homebridge in insecure mode, talk through it one viewer at a time: the first who talks has the speaker until that viewer leaves, or has sent nothing for 2 seconds while another talks. A viewer who only watches never takes it; a web page that has talked keeps sending while its view is open, so it keeps the speaker until it closes. The voice reaches `returnAudioTarget` as Opus at 48 kHz, one channel, where the standard form gives 16 or 24 kHz: give the output its own rate with `-ar`, as a camera's speaker usually needs (`-ar 8000` or `-ar 16000`). The camera's speaker of `talkback` is opened at the first word, not when a live view starts, so the first moment of it may be lost while the speaker opens. The plugin hands the voice to FFmpeg on 127.0.0.1 only, encrypted as SRTP with a key drawn for each viewer who talks, so that FFmpeg plays nothing another program on the computer sends it; that needs `-localaddr` for SDP input: FFmpeg 5.0 or later, as the one that comes with the plugin is. With an older FFmpeg of your own (`videoProcessor`), such as 4.4, the camera has no speaker in HomeKit, and the log says so at start-up.
- **The log at start-up** says that the camera is in this form, how it talks back, and, for each tier, its stream, size, use, frame rate and bitrate. A tier left out, and a camera that stays in the standard form, each get a line with why.
- **Settings of the standard form's live view**, such as `vcodec`, `maxWidth`, `maxFPS`, `maxBitrate`, `encoderOptions` and `maxStreams`, do not apply: the tiers say what HomeKit gets. `videoFilter` applies to snapshots only: a filter that crops or masks part of the picture hides nothing in live view or in recordings. The settings page says so before switching, and the log warns at start-up.
- **Snapshots** come from the camera's own snapshot first, as in the standard form, then from the newest keyframe of a running tier, decoded at the size asked, when it is at most 10 seconds old for the Home app's periodic snapshots and the Homebridge UI, and 3 seconds for an event's, as in the standard form; otherwise as in the standard form. With a `videoFilter`, whose crop or mask is written for `source`'s picture, only a tier of `source` gives that keyframe. A snapshot fetched from the video comes from `subSource` when one of its tiers is at least the size asked, which costs the camera and the computer less than `source`, unless the camera has a `videoFilter`. A snapshot from the camera that takes longer than 4.5 seconds is answered with the last one sent at that size, if it is at most 30 seconds old and the size is among the four asked most recently, since a hub waits about 5 seconds.
- **In the Homebridge UI** 5.31 and later, the camera has a tile and a live view as in [Watching in the Homebridge UI](#watching-in-the-homebridge-ui). A browser that plays H.265 over WebRTC, such as Chrome on a Mac, gets the camera's video straight from Homebridge, with nothing converted. For another browser, the UI converts it to H.264 with an FFmpeg of its own for as long as the view is open, where the computer is fast enough for it.
- **Changing form** keeps the accessory, its motion sensor and doorbell, and the automations that use them. Clips recorded in one form are hidden while the camera is in the other.
- **Going back to a Homebridge older than 2.6**: set `homekitForm` back to `legacy` and restart first. An older Homebridge lists the newer form's services of a cached camera with nothing behind them until it is updated again.

### Audio from a USB Microphone or Webcam

The included FFmpeg cannot read ALSA or PulseAudio devices, and fails with `Unknown input format: 'alsa'`. Install the FFmpeg of your Linux distribution, set `videoProcessor` to it (usually `/usr/bin/ffmpeg`), and set `acodec` to `libopus`, since that FFmpeg usually has no `libfdk_aac`. In the Homebridge Docker image, install it from `/homebridge/startup.sh` with `apt-get install -y ffmpeg`, and pass `/dev/snd` into the container. A source with both a webcam and its microphone looks like `-f alsa -i plughw:1,0 -f video4linux2 -i /dev/video0`; check the card number with `arecord -l`.

### Camera MQTT Parameters

- `motionTopic`: The MQTT topic to watch for motion alerts.
- `motionMessage`: The message to watch for to trigger motion alerts. Will use the name of the camera if blank.
- `motionMessageRegExp`: A regular expression to look for in the message instead of `motionMessage`, for devices that send JSON or changing text. See [matching parts of a message]({{ site.baseurl }}/automation/mqtt.html#matching-parts-of-a-message).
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

### ONVIF Parameters

The `onvif` block of a camera links it to the camera's ONVIF service. The settings page writes it when you add a camera through ONVIF, or select Link to ONVIF… on the Camera tab. The plugin still streams from `source`; it uses the block for the camera's own motion and doorbell events, and, without `stillImageSource`, for the picture address the camera gives. See [ONVIF]({{ site.baseurl }}/onvif/) for how to set it up.

- `address`: The camera's ONVIF device service, such as `http://192.168.1.21/onvif/device_service`.
- `username`: The ONVIF user name.
- `password`: The ONVIF password.
- `deviceId`: The ID the camera gives in a network search. The settings page uses it to see that a camera it finds is already added.
- `profile`: The ONVIF profile of the stream in `source`, for Refresh from Camera.
- `subProfile`: The ONVIF profile of the stream in `subSource`.
- `ignoreSnapshot`: Leaves out the picture address the camera gives through ONVIF. Without `stillImageSource`, the plugin asks the camera for the picture address of `profile` (or of its main stream) at start-up, in the background, and takes snapshots from it, as from a plain `stillImageSource` URL, once a JPEG came from it, signed in with `username` and `password`; until then, and when the camera gives none, snapshots come from the video. Turn this on for a camera whose picture there is wrong, such as old or too small. (Default: `false`)
- `events`: Triggers the motion sensor and the doorbell from the camera's ONVIF events. Needs `motion` or `doorbell`. (Default: `false`)
- `motion.topics`: The events that mean motion, as a list of rules. Leave it out to use the camera's usual motion events; an empty list takes none.
- `motion.end`: When motion ends: `auto`, `camera` or `timer`. See [when motion ends]({{ site.baseurl }}/onvif/#when-motion-ends). (Default: `auto`)
- `motion.hold`: The seconds motion stays on after the last motion event, when that sets the end. (Default: `30`)
- `motion.join`: The seconds motion stays on after the camera's stop event, when that ends motion, so that motions close together are one recording. `0` ends motion at once. (Default: `10`)
- `doorbell.topics`: The events that mean the doorbell was pressed, as a list of rules. Leave it out to use the camera's usual doorbell events; an empty list takes none.

Each rule in `motion.topics` and `doorbell.topics` has:

- `topic`: _(Required)_ The event topic, without prefixes such as `tns1:`, for example `RuleEngine/CellMotionDetector/Motion`.
- `item`: The name of the value in the event that says on or off, such as `IsMotion`. Leave it out for the camera's usual one.
- `source`: For a recorder with several cameras: the video source token the event must come from.
- `match`: `exact` to match the whole topic, or `contains` for any topic that contains it. (Default: `exact`)

Choose Events… on the Motion & Doorbell tab writes these rules for you.

#### ONVIF Example

```json
{
  "platform": "Camera-ffmpeg",
  "cameras": [
    {
      "name": "Front Door",
      "motion": true,
      "doorbell": true,
      "videoConfig": {
        "source": "-rtsp_transport tcp -i rtsp://username:password@192.168.1.21:554/Streaming/Channels/101",
        "subSource": "-rtsp_transport tcp -i rtsp://username:password@192.168.1.21:554/Streaming/Channels/102"
      },
      "onvif": {
        "address": "http://192.168.1.21/onvif/device_service",
        "username": "username",
        "password": "password",
        "profile": "Profile_1",
        "subProfile": "Profile_2",
        "events": true,
        "motion": {
          "topics": [{ "topic": "RuleEngine/CellMotionDetector/Motion", "item": "IsMotion" }],
          "end": "timer",
          "hold": 20
        }
      }
    }
  ]
}
```

### FFmpeg Motion Detection

For a camera that cannot send motion events of its own, the plugin can detect motion by analyzing the video with FFmpeg's scene change detection filter.

> **This is the least efficient way to get motion events.** FFmpeg receives and decodes the camera's video inside Homebridge for as long as Homebridge runs, which costs CPU and network all the time, and more for each camera. Most cameras detect motion themselves and can report it far more cheaply, and often more accurately, through [ONVIF]({{ site.baseurl }}/onvif/), [MQTT]({{ site.baseurl }}/automation/mqtt.html) or [HTTP]({{ site.baseurl }}/automation/http.html). Use FFmpeg motion detection only when the camera offers none of them.

#### How It Works

- Uses FFmpeg's `scene` filter to detect significant changes in the video
- Analyzes the lower-resolution stream (`subSource`), and decodes only its keyframes, to keep the CPU load down. Motion is therefore noticed up to one keyframe interval late: often 1 to 4 seconds, but longer on cameras with a long or adaptive ("smart") keyframe interval. Setting a short, fixed keyframe interval for the sub stream in the camera makes detection faster.
- Triggers the HomeKit motion sensor when motion is detected
- Waits `motionTimeout` seconds (15 when not set) before reporting the next motion
- Connects again when the stream ends, or when it gives no picture for 30 seconds; the log says so. For a camera whose keyframes are further apart than that, each time doubles the wait, up to 5 minutes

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

- `mqtt`: Defines the hostname or IP of the MQTT broker to connect to for MQTT-based automation. If not set, MQTT support is not started. See [more information on using MQTT]({{ site.baseurl }}/automation/mqtt.html).
- `portmqtt`: The port of the MQTT broker. (Default: `1883`)
- `tlsmqtt`: Use TLS to connect to the MQTT broker. (Default: `false`)
- `usermqtt`: The username used to connect to your MQTT broker. If not set, no authentication is used.
- `passmqtt`: The password used to connect to your MQTT broker. If not set, no authentication is used.
- `porthttp`: The port to listen on for HTTP-based automation, as a number. If not set, HTTP support is not started. See [more information on using HTTP]({{ site.baseurl }}/automation/http.html).
- `localhttp`: Only allow HTTP calls from localhost. Useful if using helper plugins that translate to HTTP. (Default: `false`)
- `tokenhttp`: If set, every HTTP request must carry this token: add `&token=YOUR_TOKEN` to the end of the URL, or send the header `Authorization: Bearer YOUR_TOKEN`. Recommended unless `localhttp` is on.

#### Automation Example

```json
{
  "platform": "Camera-ffmpeg",
  "mqtt": "127.0.0.1",
  "porthttp": 8080,
  "tokenhttp": "a-long-random-token",
  "cameras": []
}
```

### Rarely Needed Parameters

- `name`: The plugin's name in the Homebridge log. (Default: `Camera FFmpeg`)
- `videoProcessor`: Defines which video processor is used to decode and encode videos, must take the same parameters as FFmpeg. Common uses would be `avconv` or the path to a custom-compiled version of FFmpeg. If not set, will use the included version of FFmpeg, or the version of FFmpeg installed on the system if no included version is available.

#### Rare Option Example

```json
{
  "platform": "Camera-ffmpeg",
  "videoProcessor": "/usr/bin/ffmpeg",
  "cameras": []
}
```

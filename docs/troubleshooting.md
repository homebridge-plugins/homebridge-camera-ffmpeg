---
layout: page
title: Troubleshooting
permalink: /troubleshooting/
---
### The Home app cannot add the camera, or says it is not reachable

Each camera is its own accessory, with its own network port, and the Home app finds it through mDNS (Bonjour).

- Add each camera separately, with the setup code that Homebridge shows in its log for that camera.
- In Docker, run the container with host networking (`network_mode: host`). With a bridge network, as on a QNAP or Synology NAS by default, the Home app cannot find or reach the camera.
- With a firewall, give Homebridge a fixed range of ports in its settings (`"ports": { "start": 52100, "end": 52150 }` at the top level of `config.json`, next to `bridge`), and allow that range.
- If cameras still do not appear, try another mDNS advertiser in the Homebridge settings.

### Live view does not start, or stops at once

Since 4.3.0, when a live view fails, the log shows FFmpeg's first error messages and quotes the last one; turn on `debug` for the camera to see everything FFmpeg says. Common messages:

- `401 Unauthorized`: the user name or password in `source` is wrong. Characters such as `@`, `:` or `#` in the password must be URL-encoded, for example `%40` for `@`.
- `Connection refused` or `Connection timed out`: wrong address or port, or the camera does not allow that many connections at once.
- `Unknown encoder 'libfdk_aac'`: the FFmpeg in use has no AAC-ELD encoder. Use the FFmpeg that comes with the plugin, or set `acodec` to `libopus`.
- `Unknown input format: 'alsa'`: see [audio from a USB microphone](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg#audio-from-a-usb-microphone-or-webcam).

To test a source outside Homebridge, run FFmpeg with it, for example `ffmpeg -rtsp_transport tcp -i rtsp://user:password@camera/stream -t 10 -f null -`.

### Live view works on the iPhone but not on an Apple TV, iPad or Mac, or stays black

- `vcodec: copy` sends the camera's video as it is. HomeKit plays only H.264, and some devices refuse the camera's profile, level or frame structure. Use `libx264`, the default, or a hardware encoder.
- `mapvideo` and `mapaudio` must point at streams that exist in the source.
- A slow computer, such as an older Raspberry Pi, may not encode in time. Lower `maxWidth`, `maxHeight` and `maxFPS`, or use the camera's smaller substream as `source`.

### HomeKit Secure Video does not record

- Recording needs a home hub (an Apple TV or HomePod) and an iCloud+ plan, and must be turned on for the camera in the Home app.
- HomeKit records only when the camera's motion sensor or doorbell is triggered: turn on `motion` or `doorbell`, and a way to trigger it, such as [MQTT, HTTP or FFmpeg motion detection]({{ site.baseurl }}/automation/).
- A camera that an older version of the plugin put on the bridge stays bridged until its cached accessory is removed in the Homebridge settings.

### Snapshots are slow or old

Set `stillImageSource` to the camera's snapshot URL, such as `http://camera/snapshot.jpg`. The plugin downloads such an image directly, which is faster than taking a frame from the video stream.

### Security notes

- FFmpeg receives the camera's address, with its password, on its command line. While FFmpeg runs, other users of the same computer can see it in the process list. Run Homebridge on a computer that only you use, and give the camera a user that can only view video.
- The plugin reads every message on the MQTT topics it watches. Set a maximum message size on your broker, for example `max_packet_size` in Mosquitto.
- Protect the HTTP server with `tokenhttp`, or with `localhttp` if only this computer sends requests. See [HTTP-based Automation]({{ site.baseurl }}/automation/http.html).

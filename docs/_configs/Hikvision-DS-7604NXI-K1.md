---
title: Hikvision NVR DS-7604NXI-K1
comment: low-resolution substream for a Raspberry Pi Zero 2 W
author: grmelacz
date: 2022-12-27
---
**Homebridge Config**

```json
{
	"name": "Camera 1",
	"videoConfig": {
		"source": "-i rtsp://USERNAME:PASSWORD@NVR-IP/Streaming/Channels/102/",
		"stillImageSource": "-i rtsp://USERNAME:PASSWORD@NVR-IP/Streaming/Channels/102/ -vframes 1 -r 1 -ss 00:00:01",
		"maxStreams": 2,
		"maxWidth": 640,
		"maxHeight": 360,
		"maxFPS": 25,
		"maxBitrate": 2048,
		"audio": false
	}
}
```

**Additional Information**

NVR firmware V4.71.100 build 220526.

This uses the low-resolution substream (`102`), which suits low-powered hardware such as a Raspberry Pi Zero 2 W: 640x360 at 25 fps takes a few megabytes of memory and about 25% CPU there. With 4K streams, memory runs out before CPU does, and FFmpeg crashes.

The main stream works too, on hardware that can handle it: replace `102` with `101` for the first camera, and keep the slash after the channel number.

The `-ss 00:00:01` in `stillImageSource` is needed: without it, the snapshot was nearly always a corrupted grey image.

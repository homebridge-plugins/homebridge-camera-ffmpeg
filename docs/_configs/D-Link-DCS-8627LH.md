---
title: D-Link DCS-8627LH
author: gartmagic
date: 2022-12-31
---
**Homebridge Config**

```json
{
	"name": "Camera",
	"manufacturer": "D-Link",
	"model": "DCS-8627LH",
	"videoConfig": {
		"source": "-i rtsp://USERNAME:PASSWORD@CAMERA-IP:554/live/profile.0",
		"audio": true,
		"debug": false
	}
}
```

**Additional Information**

The system's own FFmpeg failed on this stream; the [ffmpeg-for-homebridge](https://github.com/homebridge/ffmpeg-for-homebridge) build worked. The plugin uses that build unless `videoProcessor` is set. The debug output helps to find out why a stream fails.

---
title: MOBOTIX p26
comment: ONVIF or RTP, on a Synology NAS
author: alfgut
date: 2022-09-10
---
**Homebridge Config**

```json
{
	"platform": "Camera-ffmpeg",
	"name": "Camera FFmpeg",
	"videoProcessor": "/var/packages/ffmpeg/target/bin/ffmpeg",
	"cameras": [
		{
			"name": "MOBOTIX p26",
			"manufacturer": "MOBOTIX",
			"model": "p26B-AU-6D",
			"firmwareRevision": "MX-V5.4.6.3 (2021-09-21)",
			"videoConfig": {
				"source": "-i rtsp://USERNAME:PASSWORD@CAMERA-IP:554/onvif/mobotix.h264",
				"stillImageSource": "-i http://USERNAME:PASSWORD@CAMERA-IP/record/current.jpg",
				"maxStreams": 3,
				"maxWidth": 0,
				"maxHeight": 0,
				"maxFPS": 0,
				"forceMax": true,
				"vcodec": "copy",
				"audio": false
			}
		}
	]
}
```

**Additional Information**

This uses the camera's ONVIF stream. Turn on ONVIF in the camera under Admin Menu → Integration Protocols.

To use RTP instead, turn on RTP in the same place and use this source:

```
-i rtsp://USERNAME:PASSWORD@CAMERA-IP:554/stream/profile0
```

Homebridge runs on a Synology NAS here, with FFmpeg from the [SynoCommunity package](https://synocommunity.com/package/ffmpeg), set as `videoProcessor`. Without `videoProcessor`, the plugin uses the FFmpeg build it ships with.

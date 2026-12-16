---
title: Ubiquiti UVC G3 Flex
author: JirkaKunc
date: 2023-09-16
---
**Homebridge Config**

```json
{
	"name": "Camera",
	"manufacturer": "Ubiquiti",
	"model": "UVC G3 Flex",
	"videoConfig": {
		"source": "-i rtsp://USERNAME:PASSWORD@CAMERA-IP/s0",
		"maxStreams": 2,
		"maxWidth": 0,
		"maxHeight": 0,
		"maxFPS": 0,
		"maxBitrate": 3000,
		"vcodec": "copy",
		"packetSize": 376,
		"videoFilter": "none",
		"mapvideo": "0:1",
		"mapaudio": "0:0",
		"audio": true
	}
}
```
